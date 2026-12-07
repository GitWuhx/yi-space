import { applicationCall } from '../tool-approval';
import { clientRequestHeaders } from '../../shared/client-identity';
import { createServer, type Server } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { MAX_REQUEST_RETRIES } from '../../shared/provider';

const upstreamIdleMs = 600_000;
const permanentCodes = new Set([
  'insufficient_quota',
  'credit_balance_exhausted',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'invalid_api_key',
  'invalid_prompt',
  'invalid_request_error',
  'context_length_exceeded',
  'model_not_found',
  'usage_not_included',
  'cyber_policy',
  'bio_policy',
  'misalignment_policy_violation',
]);
class Disconnected extends Error {}

type ToolItem = {
  id: string;
  type: string;
  name?: string;
  arguments?: string;
  input?: string;
  call_id?: string;
  [key: string]: unknown;
};
type Event = {
  type: string;
  item?: ToolItem;
  response?: { output?: ToolItem[]; [key: string]: unknown };
  [key: string]: unknown;
};

/** Streams tool previews; releases executable items after a complete response. */
export class ToolGate {
  private server?: Server;
  private controllers = new Set<AbortController>();
  private waiters = new Map<string, (allow: boolean) => void>();
  readonly token = randomBytes(32).toString('hex');
  private finishing = false;
  private failures = 0;
  // Codex owns the retry budget and resumes its own Responses step, including after
  // partial output. Its response.failed decoder reads Retry-After from error.headers.
  private retryEvent(message: string, code = 'upstream_disconnected'): Event {
    this.failures = Math.min(this.failures + 1, MAX_REQUEST_RETRIES);
    const seconds = 2 ** Math.max(0, this.failures - 5);
    return {
      type: 'response.failed',
      response: {
        status: 'failed',
        error: {
          code,
          message,
          headers: { 'retry-after': String(seconds) },
        },
      },
    };
  }
  finishTurn() {
    this.finishing = true;
  }
  constructor(
    private baseUrl: string,
    private apiKey: string,
    private approve: (id: string, payload: Record<string, unknown>) => void,
    private full: boolean,
  ) {}
  respond(id: string | number, result: unknown): boolean {
    const waiter = this.waiters.get(String(id));
    if (!waiter) return false;
    this.waiters.delete(String(id));
    waiter((result as { decision?: string })?.decision === 'accept');
    return true;
  }
  private async decide(item: ToolItem): Promise<ToolItem> {
    if (!['function_call', 'custom_tool_call'].includes(item.type)) return item;
    if (item.name === 'yibot_denied') return item;
    let args: unknown;
    try {
      args = item.type === 'custom_tool_call' ? { input: item.input } : JSON.parse(item.arguments || '{}');
    } catch {
      throw new Error('工具参数无效，未交给运行时执行');
    }
    const app = applicationCall(String(item.name), args);
    if (app) {
      const { input, namespace, ...call } = item;
      item = { ...call, type: 'function_call', name: 'yibot_action', arguments: JSON.stringify(app.args) };
      args = app.args;
    }
    if (this.full) return item;
    const id = `gate:${randomUUID()}`;
    const allow = await new Promise<boolean>((resolve) => {
      this.waiters.set(id, resolve);
      this.approve(id, {
        tool: item.name,
        arguments: args,
        command:
          typeof args === 'object' && args ? String((args as any).cmd ?? (args as any).command ?? '') : '',
        reason: `工具调用：${item.name}`,
      });
    });
    if (allow) return item;
    return {
      id: item.id,
      call_id: item.call_id,
      type: 'function_call',
      name: 'yibot_denied',
      arguments: JSON.stringify({
        tool: item.name,
        reason: '用户未批准此工具调用；请调整方案，不能绕过拒绝。',
      }),
      status: 'completed',
    };
  }
  private async decideBatch(items: ToolItem[]) {
    const result = new Map<string, ToolItem>();
    let terminal = false;
    for (const item of items) {
      if (!['function_call', 'custom_tool_call'].includes(item.type)) continue;
      if (terminal || this.finishing) {
        result.set(item.id, {
          id: item.id,
          call_id: item.call_id,
          type: 'function_call',
          name: 'yibot_denied',
          arguments: JSON.stringify({
            tool: item.name,
            reason: '委派或结果提交已结束本轮，后续并行调用未执行。',
          }),
          status: 'completed',
        });
        continue;
      }
      const approved = await this.decide(item);
      result.set(item.id, approved);
      if (approved.name === 'yibot_action') {
        try {
          terminal = ['handoff', 'report_result'].includes(JSON.parse(approved.arguments || '{}').action);
        } catch {
          /* validated by application */
        }
      }
    }
    return result;
  }
  async start(): Promise<string> {
    this.server = createServer(async (req, res) => {
      const controller = new AbortController();
      this.controllers.add(controller);
      res.on('close', () => controller.abort());
      let heartbeat: NodeJS.Timeout | undefined;
      let idle: NodeJS.Timeout | undefined;
      let streaming = false;
      const endEvent = (event: Event) => {
        if (!res.headersSent)
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.end(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      };
      try {
        if (
          req.headers.authorization !== `Bearer ${this.token}` ||
          req.method !== 'POST' ||
          !req.url?.split('?')[0].endsWith('/responses')
        ) {
          res.writeHead(403);
          res.end();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 32 * 1024 * 1024) throw new Error('请求过大');
          chunks.push(chunk);
        }
        const body = JSON.parse(Buffer.concat(chunks).toString());
        streaming = body.stream === true;
        // A committed handoff/result already completes the application turn. Let
        // Codex close its tool loop locally instead of buying a redundant summary.
        if (this.finishing) {
          const response = {
            id: `local-${randomUUID()}`,
            object: 'response',
            model: body.model,
            status: 'completed',
            output: [],
            usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
          };
          if (body.stream) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            for (const type of ['response.created', 'response.completed'])
              res.write(`event: ${type}\ndata: ${JSON.stringify({ type, response })}\n\n`);
          } else {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.write(JSON.stringify(response));
          }
          res.end();
          return;
        }
        // Hosted tools execute at the provider, outside this local approval boundary.
        if (Array.isArray(body.tools))
          body.tools = body.tools.filter((t: any) => ['function', 'custom'].includes(t.type));
        idle = setTimeout(
          () => controller.abort(new Disconnected('模型响应空闲超过 10 分钟')),
          upstreamIdleMs,
        );
        const upstream = await fetch(`${this.baseUrl.replace(/\/$/, '')}/responses`, {
          method: 'POST',
          headers: clientRequestHeaders({
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
          }),
          body: JSON.stringify(body),
          signal: controller.signal,
        }).catch(() => {
          throw new Disconnected('模型服务连接中断');
        });
        if (!upstream.ok || !upstream.body) {
          const errorBody = await upstream.text();
          if (streaming && ([408, 425, 429].includes(upstream.status) || upstream.status >= 500)) {
            let detail: { code?: string; message?: string } = {};
            try {
              detail = JSON.parse(errorBody)?.error ?? {};
            } catch {
              /* May be an HTML gateway error. */
            }
            if (!permanentCodes.has(detail.code ?? '')) {
              endEvent(this.retryEvent(detail.message || `模型服务暂时不可用（HTTP ${upstream.status}）`));
              return;
            }
            endEvent({ type: 'response.failed', response: { error: detail } });
            return;
          }
          res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
          res.end(errorBody);
          return;
        }
        if (!upstream.headers.get('content-type')?.includes('text/event-stream')) {
          const json = (await upstream.json()) as { output?: ToolItem[] };
          const replacements = await this.decideBatch(json.output ?? []);
          json.output = json.output?.map((item) => replacements.get(item.id) ?? item);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(json));
          this.failures = 0;
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        if (!this.full) heartbeat = setInterval(() => res.write(': waiting for user\n\n'), 10000);
        const buffered: Event[] = [];
        const items = new Map<string, ToolItem>();
        const announced = new Set<string>();
        let terminal: Event | undefined;
        let holding = false,
          pending = '',
          bufferedBytes = 0;
        const decoder = new TextDecoder();
        const emit = (event: Event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        const consume = (block: string) => {
          const data = block
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n');
          if (!data || data === '[DONE]') return;
          const event = JSON.parse(data) as Event;
          idle?.refresh();
          if (event.item && /(?:_call|tool)/.test(event.item.type)) holding = true;
          if (event.response?.output?.some((item) => /(?:_call|tool)/.test(item.type))) holding = true;
          if (event.item && event.type === 'response.output_item.done') items.set(event.item.id, event.item);
          if (event.response?.output) for (const item of event.response.output) items.set(item.id, item);
          const toolEvent =
            !!(event.item && /(?:_call|tool)/.test(event.item.type)) ||
            /^response\.(function_call_arguments|custom_tool_call_input)\./.test(event.type);
          if (
            ['response.completed', 'response.failed', 'response.incomplete', 'error'].includes(event.type)
          ) {
            terminal = event;
            return;
          }
          // Added items and argument deltas are previews, not execution. Forward real
          // upstream activity so Codex's SSE idle timer does not mistake it for silence.
          // Keep output_item.done until completion for rewriting and terminal actions.
          if (this.full && toolEvent && event.type !== 'response.output_item.done') {
            if (event.item && event.type === 'response.output_item.added') announced.add(event.item.id);
            emit(event);
          } else if (holding && toolEvent) {
            bufferedBytes += block.length;
            if (bufferedBytes > 16 * 1024 * 1024) throw new Error('工具输出过大');
            buffered.push(event);
          } else emit(event);
        };
        const reader = upstream.body.getReader();
        try {
          while (!terminal) {
            const { value: chunk, done } = await reader.read().catch(() => {
              throw new Disconnected('模型响应流中断');
            });
            if (done) break;
            pending = (pending + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
            let index: number;
            while (!terminal && (index = pending.indexOf('\n\n')) >= 0) {
              consume(pending.slice(0, index));
              pending = pending.slice(index + 2);
            }
            if (!terminal && pending.length > 16 * 1024 * 1024) throw new Error('工具输出过大');
          }
          if (!terminal) {
            pending += decoder.decode();
            if (pending.trim()) consume(pending);
          }
        } finally {
          // The protocol's terminal event ends the response, even if HTTP stays open.
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        if (!terminal) throw new Disconnected('模型响应流在完成前断开');
        clearTimeout(idle);
        if (terminal.type !== 'response.completed') {
          const failure = (terminal.response?.error ?? terminal.error ?? terminal) as {
            code?: string;
            message?: string;
          };
          if (
            (terminal.type === 'response.failed' || terminal.type === 'error') &&
            [
              'server_error',
              'internal_server_error',
              'server_is_overloaded',
              'service_unavailable',
              'rate_limit_exceeded',
              'slow_down',
              'timeout',
            ].includes(failure.code ?? '')
          ) {
            endEvent(this.retryEvent(failure.message || '模型服务暂时不可用', failure.code));
            return;
          }
          // Preserve provider failures, without releasing any executable partial tools.
          emit(
            terminal.response?.output
              ? {
                  ...terminal,
                  response: {
                    ...terminal.response,
                    output: terminal.response.output.filter((item) => !/(?:_call|tool)/.test(item.type)),
                  },
                }
              : terminal,
          );
        } else if (holding) {
          const replacements = await this.decideBatch([...items.values()]);
          const toolIds = new Set(replacements.keys());
          const emitted = new Set<string>();
          for (const event of [...buffered, terminal]) {
            if (event.item && toolIds.has(event.item.id)) {
              if (event.type !== 'response.output_item.done') continue;
              const item = replacements.get(event.item.id)!;
              emitted.add(item.id);
              if (!announced.has(item.id)) {
                emit({
                  type: 'response.output_item.added',
                  output_index: event.output_index,
                  item: { ...item, status: 'in_progress' },
                });
                announced.add(item.id);
              }
              emit({ ...event, item });
            } else if (/^response\.(function_call_arguments|custom_tool_call_input)\./.test(event.type))
              continue;
            else if (event.response?.output) {
              for (const [output_index, original] of event.response.output.entries()) {
                const item = replacements.get(original.id);
                if (item && !emitted.has(item.id)) {
                  if (!announced.has(item.id)) {
                    emit({
                      type: 'response.output_item.added',
                      output_index,
                      item: { ...item, status: 'in_progress' },
                    });
                    announced.add(item.id);
                  }
                  emit({ type: 'response.output_item.done', output_index, item });
                  emitted.add(item.id);
                }
              }
              emit({
                ...event,
                response: {
                  ...event.response,
                  output: event.response.output.map((i) => replacements.get(i.id) ?? i),
                },
              });
            } else if (event.item && /(?:_call|tool)/.test(event.item.type))
              throw new Error('不支持的工具类型，已阻止执行');
            else emit(event);
          }
        } else emit(terminal);
        if (terminal.type === 'response.completed') this.failures = 0;
        res.end();
      } catch (error) {
        if (!res.destroyed) {
          if (
            streaming &&
            (error instanceof Disconnected || controller.signal.reason instanceof Disconnected)
          ) {
            const reason =
              controller.signal.reason instanceof Disconnected ? controller.signal.reason : error;
            endEvent(this.retryEvent(reason instanceof Error ? reason.message : '模型响应中断'));
            return;
          }
          const message = '工具响应通道中断，请检查连接后继续。';
          if (!res.headersSent) {
            res.writeHead(502, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message } }));
          } else {
            res.end(
              `event: error\ndata: ${JSON.stringify({ type: 'error', code: 'yispace_stream_error', message })}\n\n`,
            );
          }
        }
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        clearTimeout(idle);
        this.controllers.delete(controller);
      }
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', resolve);
    });
    return `http://127.0.0.1:${(this.server.address() as { port: number }).port}/v1`;
  }
  close() {
    for (const controller of this.controllers) controller.abort();
    for (const waiter of this.waiters.values()) waiter(false);
    this.waiters.clear();
    this.server?.closeAllConnections();
    this.server?.close();
  }
}
