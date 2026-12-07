/** Synthetic local Responses fixtures with the real Codex runtime; no provider calls. */
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CodexRuntime } from '../src/main/runtime/codex-runtime';
import { CODEX_RUNTIME_VERSION } from '../src/shared/client-identity';

const idleTimeoutMs = 1500;
const root = mkdtempSync(join(tmpdir(), 'YiSpace stream contract '));
const executable = resolve(
  'node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
);
const results: any[] = [];
type Mode =
  | 'function-stream'
  | 'custom-stream'
  | 'completed-open'
  | 'wrapped-terminal'
  | 'truncated'
  | 'idle'
  | 'upstream-error';
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function probe(mode: Mode) {
  const cwd = join(root, mode, 'workspace');
  mkdirSync(cwd, { recursive: true });
  const command = {
    cmd: "Add-Content -LiteralPath 'ran.txt' -Value 'executed'",
    shell: 'powershell',
    login: false,
    workdir: cwd,
    max_output_tokens: 500,
  };
  let requests = 0,
    startedAt = 0,
    completedAt = 0,
    deltas = 0,
    interactions = 0;
  let done: any;
  const errors: string[] = [];
  const timers = new Set<ReturnType<typeof setInterval>>();
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* consume fixture request */
    }
    if (!req.url?.endsWith('/responses')) {
      res.writeHead(404).end();
      return;
    }
    requests++;
    startedAt ||= Date.now();
    const response = {
      id: `response-${mode}-${requests}`,
      object: 'response',
      model: 'gpt-6.1-sol',
      created_at: Math.floor(Date.now() / 1000),
      status: 'in_progress',
      output: [],
    };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, fields: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    emit('response.created', { response });
    emit('response.in_progress', { response });
    if (requests > 1) {
      const item = {
        id: 'message',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'Fixture complete.', annotations: [] }],
      };
      emit('response.output_item.added', { output_index: 0, item });
      emit('response.output_item.done', { output_index: 0, item });
      emit('response.completed', { response: { ...response, status: 'completed', output: [item] } });
      res.end();
      return;
    }
    if (mode === 'idle') return;
    if (mode === 'upstream-error') {
      emit('response.failed', {
        response: {
          ...response,
          status: 'failed',
          error: { code: 'server_error', message: 'fixture upstream unavailable' },
        },
      });
      return; // Must finish from the terminal event without EOF.
    }
    const custom = ['custom-stream', 'wrapped-terminal', 'truncated'].includes(mode);
    const input =
      mode === 'wrapped-terminal'
        ? 'await tools.yibot_action({action:"report_result",text:"fixture completed"});'
        : `text(await tools.exec_command(${JSON.stringify(command)}));`;
    const item = custom
      ? {
          id: 'tool',
          call_id: 'call',
          type: 'custom_tool_call',
          name: 'exec',
          namespace: 'functions',
          input,
          status: 'completed',
        }
      : {
          id: 'tool',
          call_id: 'call',
          type: 'function_call',
          name: 'exec_command',
          arguments: JSON.stringify(command),
          status: 'completed',
        };
    emit('response.output_item.added', {
      output_index: 0,
      item: { ...item, input: '', arguments: '', status: 'in_progress' },
    });
    const finish = () => {
      emit('response.output_item.done', { output_index: 0, item });
      const output: object[] = [item];
      if (mode === 'wrapped-terminal') {
        const late = {
          id: 'late',
          call_id: 'late-call',
          type: 'function_call',
          name: 'exec_command',
          arguments: JSON.stringify(command),
          status: 'completed',
        };
        emit('response.output_item.added', {
          output_index: 1,
          item: { ...late, arguments: '', status: 'in_progress' },
        });
        emit('response.output_item.done', { output_index: 1, item: late });
        output.push(late);
      }
      if (mode === 'truncated') {
        res.end();
        return;
      }
      completedAt = Date.now();
      emit('response.completed', {
        response: {
          ...response,
          status: 'completed',
          output,
          usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
        },
      });
      // Deliberately leave HTTP open for every completed tool response.
    };
    if (mode === 'completed-open') {
      finish();
      return;
    }
    const text = custom ? input : JSON.stringify(command);
    const partSize = Math.ceil(text.length / 30);
    let offset = 0;
    const timer = setInterval(() => {
      if (res.destroyed) {
        clearInterval(timer);
        timers.delete(timer);
        return;
      }
      const delta = text.slice(offset, offset + partSize);
      offset += partSize;
      deltas++;
      emit(custom ? 'response.custom_tool_call_input.delta' : 'response.function_call_arguments.delta', {
        item_id: item.id,
        output_index: 0,
        delta,
      });
      if (offset >= text.length) {
        clearInterval(timer);
        timers.delete(timer);
        finish();
      }
    }, 120);
    timers.add(timer);
    res.on('close', () => {
      clearInterval(timer);
      timers.delete(timer);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const runtime = new CodexRuntime({
    executable,
    cwd,
    home: join(root, mode, 'state'),
    model: 'gpt-6.1-sol',
    baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
    apiKey: 'local-fixture-only',
    requestRetries: 0,
    instructions: 'Local protocol fixture. No external actions.',
  });
  // Thread-level override makes the regression fast and stricter than production.
  // The idle fixture below proves this override is actually honored by Codex.
  const request = runtime.request.bind(runtime);
  runtime.request = <T = any>(method: string, params: unknown): Promise<T> =>
    request<T>(
      method,
      method === 'thread/start'
        ? { ...(params as object), config: { 'model_providers.yibot.stream_idle_timeout_ms': idleTimeoutMs } }
        : params,
    );
  runtime.onEvent = (event) => {
    if (event.type === 'error') errors.push(event.message);
    if (event.type === 'done') done = { ...event, elapsedMs: Date.now() - startedAt };
    if (event.type === 'interaction' && event.method === 'item/tool/call') {
      interactions++;
      runtime.respond(
        event.requestId,
        { contentItems: [{ type: 'inputText', text: 'fixture committed' }], success: true },
        { finish: mode === 'wrapped-terminal' },
      );
    }
  };
  try {
    await runtime.start({ text: 'Synthetic stream regression', images: [], clientId: mode });
    const waitStart = Date.now();
    while (!done && Date.now() - waitStart < 30000) await delay(30);
    const marker = join(cwd, 'ran.txt');
    const executions = existsSync(marker) ? readFileSync(marker, 'utf8').trim().split(/\r?\n/).length : 0;
    const shouldExecute = ['function-stream', 'custom-stream', 'completed-open'].includes(mode);
    const shouldFail = ['idle', 'truncated', 'upstream-error'].includes(mode);
    let passed =
      done?.status === (shouldFail ? 'failed' : 'completed') && executions === (shouldExecute ? 1 : 0);
    if (mode === 'idle')
      passed &&= done?.error?.includes('idle timeout waiting for SSE') && done.elapsedMs < 5000;
    if (mode.endsWith('-stream')) passed &&= completedAt - startedAt > idleTimeoutMs * 2;
    if (mode === 'wrapped-terminal') passed &&= interactions === 1 && requests === 1;
    if (mode === 'upstream-error') passed &&= done?.error?.includes('fixture upstream unavailable');
    const result = {
      mode,
      passed: !!passed,
      requests,
      deltas,
      executions,
      interactions,
      upstreamCompletionMs: completedAt ? completedAt - startedAt : null,
      done,
      errors,
    };
    results.push(result);
    console.log(JSON.stringify(result));
  } catch (error) {
    results.push({ mode, passed: false, harnessError: String(error) });
  } finally {
    await runtime.close();
    for (const timer of timers) clearInterval(timer);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function main() {
  await Promise.all(
    (
      [
        'function-stream',
        'custom-stream',
        'completed-open',
        'wrapped-terminal',
        'truncated',
        'idle',
        'upstream-error',
      ] as Mode[]
    ).map(probe),
  );
  mkdirSync('docs/verification', { recursive: true });
  writeFileSync(
    'docs/verification/runtime-stream-contract.json',
    JSON.stringify(
      {
        at: new Date().toISOString(),
        fixture: true,
        realProviderVerified: false,
        runtimeVersion: CODEX_RUNTIME_VERSION,
        testIdleTimeoutMs: idleTimeoutMs,
        root,
        results,
      },
      null,
      2,
    ),
  );
  if (results.some((result) => !result.passed))
    throw new Error('Stream contract failed; see docs/verification/runtime-stream-contract.json');
  console.log('All 7 real-runtime stream scenarios passed.');
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
