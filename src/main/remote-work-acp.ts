import type { ContentBlock, PromptResponse, SessionUpdate } from '@agentclientprotocol/sdk';
import { z } from 'zod';
import { clientRequestHeaders } from '../shared/client-identity';
import { executeLocalTool, LOCAL_TOOL_DEFINITIONS } from './remote-work-tools.mjs';

const toolCall = z.object({
  id: z.string().min(1).max(160),
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()),
});
const model = z.object({ id: z.string(), name: z.string().optional() });
const modelState = z.object({ models: z.array(model).default([]), currentModelId: z.string().nullish() });
const sessionInfo = modelState.extend({
  sessionId: z.string().uuid(),
  historyStorage: z.literal('client'),
  images: z.boolean().default(false),
});
class RemoteRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export function remoteEndpoint(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('请填写完整的远程会话请求地址');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname === '/'
  )
    throw new Error('请输入包含会话路径的 HTTP(S) 地址，例如 http://127.0.0.1:8787/api/sessions');
  return url.href.replace(/\/+$/, '');
}

async function* readEvents(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader(),
    decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      let match;
      while ((match = /\r?\n\r?\n/.exec(pending))) {
        const lines = pending.slice(0, match.index).split(/\r?\n/);
        pending = pending.slice(match.index + match[0].length);
        const event =
          lines
            .find((s) => s.startsWith('event:'))
            ?.slice(6)
            .trim() ?? 'message';
        const data = lines
          .filter((s) => s.startsWith('data:'))
          .map((s) => s.slice(5).trimStart())
          .join('\n');
        if (data) yield { event, data: JSON.parse(data) };
      }
      if (pending.length > 8_000_000) throw new Error('远程 ACP 事件过大');
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class RemoteWorkAcp {
  private id?: string;
  private active?: AbortController;
  private needsContext = true;
  constructor(
    private endpoint: string,
    private apiKey: string,
    private workspace: string,
    private runtime: string,
  ) {}
  private async request(path: string, body?: unknown, signal = AbortSignal.timeout(45000), method = 'POST') {
    const res = await fetch(this.endpoint + path, {
      method,
      redirect: 'error',
      headers: clientRequestHeaders({
        Authorization: 'Bearer ' + this.apiKey,
        'Content-Type': 'application/json',
      }),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new RemoteRequestError(
        res.status,
        res.status === 401
          ? 'API Key 无效，请检查此远程服务的密钥'
          : String(error?.error ?? '远程 ACP 请求失败') + ' (HTTP ' + res.status + ')',
      );
    }
    return res;
  }
  async open() {
    const res = await this.request('', {
      clientEnv: { os: process.platform, shell: 'powershell', cwd: this.workspace },
      tools: LOCAL_TOOL_DEFINITIONS,
    });
    const data = await res.json();
    if (data.historyStorage !== 'client') throw new Error('请将远程 ACP 服务端更新到支持本地聊天记录的版本。');
    const info = sessionInfo.parse(data);
    this.id = info.sessionId;
    this.needsContext = true;
    return info;
  }
  async configure(modelId: string) {
    return modelState.parse(
      await (await this.sessionRequest('model', { modelId }, AbortSignal.timeout(45000))).json(),
    );
  }
  private async sessionRequest(action: string, body: object, signal: AbortSignal, context?: () => {role:string;text:string}[]) {
    const send = () => this.request('/' + this.id + '/' + action,
      context && this.needsContext ? {...body,context:context()} : body,signal);
    try {
      return await send();
    } catch (error) {
      // Only a definite missing session is safe to retry. A broken stream may already have executed work.
      if (!(error instanceof RemoteRequestError) || error.status !== 404 || !this.id || signal.aborted)
        throw error;
      if ('toolResults' in body) throw new Error('工具已在本机执行，远程会话已中断。本轮已停止，可在下一条消息中继续。');
      await this.open();
      signal.throwIfAborted();
      return send();
    }
  }
  async cancel() {
    const active = this.active;
    if (!active) return;
    active.abort();
    await this.request('/' + this.id + '/cancel', {}, AbortSignal.timeout(5000)).then((r) =>
      r.body?.cancel(),
    );
  }
  async close() {
    if (this.id)
      await this.request('/' + this.id, undefined, AbortSignal.timeout(3000), 'DELETE')
        .then((r) => r.body?.cancel())
        .catch(() => {});
    this.id = undefined;
  }
  async prompt(blocks: ContentBlock[], update: (event: SessionUpdate) => void, context = (): {role:string;text:string}[] => []): Promise<PromptResponse> {
    const turn = new AbortController();
    this.active = turn;
    const images = blocks.filter((b) => b.type === 'image').map(({ mimeType, data }) => ({ mimeType, data }));
    let body: object = {
      text: blocks
        .map((b) => (b.type === 'text' ? b.text : b.type === 'resource_link' ? b.name : ''))
        .filter(Boolean)
        .join('\n'),
      images,
      includeWire: false,
    };
    const seen = new Set<string>();
    try {
      for (let round = 0; round < 40; round++) {
        const response = await this.sessionRequest('turn', body, turn.signal, round === 0 ? context : undefined);
        this.needsContext = false;
        if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream'))
          throw new Error('远程 ACP 未返回事件流');
        const calls = new Map<string, z.infer<typeof toolCall>>();
        let stop: PromptResponse['stopReason'] | undefined;
        for await (const { event, data } of readEvents(response.body)) {
          if (event === 'message' || event === 'thought')
            update({
              sessionUpdate: event === 'thought' ? 'agent_thought_chunk' : 'agent_message_chunk',
              content: { type: 'text', text: z.string().parse(data.text) },
            });
          if (event === 'usage' && Number.isFinite(data.used) && Number.isFinite(data.size))
            update({ sessionUpdate: 'usage_update', used: data.used, size: data.size });
          if (event === 'error') throw new Error(String(data.message));
          if (event === 'tool_call') {
            const call = toolCall.parse(data);
            calls.set(call.id, call);
          }
          if (event === 'done') {
            for (const call of z.array(toolCall).parse(data.toolCalls ?? [])) calls.set(call.id, call);
            stop = z
              .enum(['end_turn', 'cancelled', 'refusal', 'max_tokens', 'max_turn_requests'])
              .parse(data.stopReason);
            break;
          }
        }
        if (!stop) throw new Error('远程连接中断，本轮未完成');
        if (stop !== 'end_turn' || !calls.size) return { stopReason: stop };
        const results = [];
        for (const call of calls.values()) {
          turn.signal.throwIfAborted();
          if (seen.has(call.id)) throw new Error('收到重复的工具调用，已停止本轮执行');
          seen.add(call.id);
          update({
            sessionUpdate: 'tool_call',
            toolCallId: call.id,
            title: call.name + ' · ' + String(call.arguments.path ?? call.arguments.command ?? '.'),
            status: 'in_progress',
          });
          const result = await executeLocalTool(this.workspace, call, turn.signal, this.runtime);
          update({
            sessionUpdate: 'tool_call_update',
            toolCallId: call.id,
            status: result.isError ? 'failed' : 'completed',
            rawOutput: result.output,
          });
          results.push({ id: call.id, name: call.name, ...result });
        }
        body = { toolResults: results, includeWire: false };
      }
      return { stopReason: 'max_turn_requests' };
    } catch (error) {
      if (turn.signal.aborted) return { stopReason: 'cancelled' };
      throw error;
    } finally {
      this.active = undefined;
    }
  }
}
