/** Local Responses protocol fixture. This verifies the REAL Codex adapter, never provider/model intelligence. */
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CodexRuntime } from '../src/main/runtime/codex-runtime';
import { CODEX_RUNTIME_VERSION } from '../src/shared/client-identity';
import type { RuntimeEvent } from '../src/main/runtime/agent-runtime';
async function main() {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace contract 中文 '));
  let requests = 0;
  let tools: string[] = [];
  const bodies: any[] = [];
  let slow = false;
  let nextTool: { name: string; arguments: string } | undefined;
  const server = createServer(async (req, res) => {
    if (!req.url?.includes('/responses')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    bodies.push(body);
    requests++;
    tools = (body.tools ?? []).map((t: any) => t.name ?? t.type);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const rid = `resp_fixture_${requests}`;
    const mid = `msg_fixture_${requests}`;
    const response = {
      id: rid,
      object: 'response',
      created_at: Math.floor(Date.now() / 1000),
      model: body.model,
      status: 'in_progress',
      output: [],
    };
    const emit = (type: string, data: any) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit('response.created', { response });
    emit('response.in_progress', { response });
    if (nextTool) {
      const tool = nextTool;
      nextTool = undefined;
      const item = {
        id: `fc_${requests}`,
        type: 'function_call',
        call_id: `call_${requests}`,
        name: tool.name,
        arguments: tool.arguments,
        status: 'completed',
      };
      emit('response.output_item.added', {
        output_index: 0,
        item: { ...item, arguments: '', status: 'in_progress' },
      });
      emit('response.function_call_arguments.delta', {
        item_id: item.id,
        output_index: 0,
        delta: tool.arguments,
      });
      emit('response.function_call_arguments.done', {
        item_id: item.id,
        output_index: 0,
        arguments: tool.arguments,
      });
      emit('response.output_item.done', { output_index: 0, item });
      emit('response.completed', {
        response: {
          ...response,
          status: 'completed',
          output: [item],
          usage: { input_tokens: 10, output_tokens: 12, total_tokens: 22 },
        },
      });
      res.end();
      return;
    }
    const item = { id: mid, type: 'message', role: 'assistant', status: 'in_progress', content: [] };
    emit('response.output_item.added', { output_index: 0, item });
    emit('response.content_part.added', {
      item_id: mid,
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] },
    });
    const text = `LOCAL FIXTURE ${requests} — not a real model response.`;
    for (const part of text.split(' ')) {
      if (res.destroyed) return;
      emit('response.output_text.delta', {
        item_id: mid,
        output_index: 0,
        content_index: 0,
        delta: `${part} `,
      });
      await new Promise((r) => setTimeout(r, slow ? 400 : 15));
    }
    const content = { type: 'output_text', text, annotations: [] };
    const completed = { ...item, status: 'completed', content: [content] };
    emit('response.output_text.done', { item_id: mid, output_index: 0, content_index: 0, text });
    emit('response.content_part.done', { item_id: mid, output_index: 0, content_index: 0, part: content });
    emit('response.output_item.done', { output_index: 0, item: completed });
    emit('response.completed', {
      response: {
        ...response,
        status: 'completed',
        output: [completed],
        usage: {
          input_tokens: 10,
          output_tokens: 12,
          total_tokens: 22,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      },
    });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address() as { port: number };
  const options = {
    executable: resolve('node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'),
    home: join(root, '状态'),
    cwd: join(root, '工作目录'),
    model: 'local-fixture-model',
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKey: 'fixture-only',
    instructions: 'Protocol fixture, answer directly.',
  };
  let runtime: CodexRuntime | undefined;
  const events: RuntimeEvent[] = [];
  const waitFor = async (predicate: () => boolean, timeout = 30000) => {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeout) throw new Error('Timed out waiting for runtime events');
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const attach = (r: CodexRuntime) => {
    r.onEvent = (e) => {
      events.push(e);
      if (e.type === 'done' || e.type === 'error') console.log(e);
      if (e.type === 'interaction') {
        console.log('interaction', e.method);
        if (e.method === 'item/tool/call')
          r.respond(e.requestId, {
            contentItems: [{ type: 'inputText', text: 'fixture response confirmed' }],
            success: true,
          });
        else if (e.method === 'item/commandExecution/requestApproval')
          r.respond(e.requestId, { decision: 'accept' });
        else r.respond(e.requestId, { decision: 'decline' });
      }
    };
    return r;
  };
  try {
    runtime = attach(new CodexRuntime(options));
    const first = await runtime.start({ text: 'fixture first', images: [], clientId: 'first' });
    await waitFor(() => events.some((e) => e.type === 'done'));
    if (!events.some((e) => e.type === 'text')) throw new Error('No actual text deltas received');
    await runtime.close();
    runtime = attach(new CodexRuntime({ ...options, threadId: first.threadId }));
    const before = events.length;
    await runtime.start({ text: 'fixture second', images: [], clientId: 'second' });
    await waitFor(() => events.slice(before).some((e) => e.type === 'done'));
    await runtime.close();
    slow = true;
    runtime = attach(new CodexRuntime({ ...options, threadId: first.threadId }));
    const third = events.length;
    await runtime.start({ text: 'fixture long', images: [], clientId: 'third' });
    await waitFor(() => events.slice(third).some((e) => e.type === 'text'));
    await runtime.steer({ text: 'fixture supplementary input', images: [], clientId: 'supplement' });
    await waitFor(() => events.slice(third).some((e) => e.type === 'done'));
    const steerObserved = bodies.some((b) => JSON.stringify(b.input).includes('fixture supplementary input'));
    if (!steerObserved) throw new Error('Accepted steer did not reach a later model boundary');
    await runtime.close();
    runtime = attach(new CodexRuntime({ ...options, threadId: first.threadId }));
    const cancelStart = events.length;
    await runtime.start({ text: 'fixture cancel', images: [], clientId: 'cancel' });
    await waitFor(() => events.slice(cancelStart).some((e) => e.type === 'text'));
    await runtime.cancel();
    await waitFor(() => events.slice(cancelStart).some((e) => e.type === 'done'));
    const last = events.filter((e) => e.type === 'done').at(-1);
    if (last?.type !== 'done' || last.status !== 'interrupted')
      throw new Error('Cancellation did not produce actual interrupted state');
    await runtime.close();
    slow = false;
    nextTool = {
      name: 'exec_command',
      arguments: JSON.stringify({
        cmd: "Set-Content -LiteralPath 'contract-output.txt' -Value 'fixture written'",
        workdir: options.cwd,
        shell: 'powershell',
        max_output_tokens: 1000,
      }),
    };
    runtime = attach(new CodexRuntime({ ...options, threadId: first.threadId }));
    const commandStart = events.length;
    await runtime.start({ text: 'fixture controlled file operation', images: [], clientId: 'command' });
    await waitFor(() => events.slice(commandStart).some((e) => e.type === 'done'));
    const fileOperation =
      existsSync(join(options.cwd, 'contract-output.txt')) &&
      readFileSync(join(options.cwd, 'contract-output.txt'), 'utf8').includes('fixture written');
    if (!fileOperation) {
      writeFileSync(join(root, 'debug-command.json'), JSON.stringify(events.slice(commandStart), null, 2));
      throw new Error(`Controlled file operation failed; diagnostics: ${root}`);
    }
    await runtime.close();
    nextTool = {
      name: 'exec_command',
      arguments: JSON.stringify({
        cmd: "Get-Content -LiteralPath 'contract-output.txt'",
        workdir: options.cwd,
        shell: 'powershell',
        max_output_tokens: 1000,
      }),
    };
    runtime = attach(new CodexRuntime({ ...options, threadId: first.threadId }));
    const approvalStart = events.length;
    await runtime.start({ text: 'fixture full-access file read', images: [], clientId: 'full-access' });
    await waitFor(() => events.slice(approvalStart).some((e) => e.type === 'done'));
    const permissionInteraction = events
      .slice(approvalStart)
      .some((e) => e.type === 'interaction' && e.method === 'item/commandExecution/requestApproval');
    await runtime.close();
    nextTool = {
      name: 'yibot_action',
      arguments: JSON.stringify({ action: 'ask_user', text: 'fixture question' }),
    };
    runtime = attach(new CodexRuntime({ ...options, threadId: first.threadId }));
    const dynamicStart = events.length;
    await runtime.start({
      text: 'fixture dynamic action and image',
      images: [resolve('assets/icon.png')],
      clientId: 'dynamic',
    });
    await waitFor(() => events.slice(dynamicStart).some((e) => e.type === 'done'));
    const dynamicInteraction = events
      .slice(dynamicStart)
      .some((e) => e.type === 'interaction' && e.method === 'item/tool/call');
    const imageSerialized = bodies.some((b) => JSON.stringify(b.input).includes('data:image/'));
    const report = {
      at: new Date().toISOString(),
      fixture: true,
      realProviderVerified: false,
      runtimeVersion: CODEX_RUNTIME_VERSION,
      requests,
      basePath: bodies.length > 0,
      streaming: events.some((e) => e.type === 'text'),
      resume: bodies.length >= 2,
      steerAcknowledged: true,
      steerObservedAtModelBoundary: steerObserved,
      cancelConfirmed: true,
      fileOperation,
      noPermissionInteraction: !permissionInteraction,
      dynamicInteraction,
      imageSerialized,
      toolsExposed: tools,
      events: events.map((e) => e.type),
    };
    mkdirSync('docs/verification', { recursive: true });
    writeFileSync('docs/verification/runtime-contract.json', JSON.stringify(report, null, 2));
    console.log(report);
  } finally {
    await runtime?.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
