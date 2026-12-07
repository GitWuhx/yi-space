import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { CodexRuntime } from '../../src/main/runtime/codex-runtime';

export const codexExecutable = resolve(
  'node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
);
export async function waitUntil(predicate: () => boolean, timeout = 30000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('Fixture timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}
/** Real Codex persistence; the model endpoint is local synthetic data, never a real provider. */
export async function codexSessionFixture(turnCount = 2) {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace Codex import '));
  const home = join(root, 'codex'),
    workspace = join(root, '示例工作区');
  mkdirSync(workspace, { recursive: true });
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    if (!req.url?.includes('/responses')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"data":[]}');
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, data: any) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const first = requests.length === 1;
    const item = first
      ? {
          type: 'function_call',
          id: 'fc_fixture',
          call_id: 'call_fixture',
          name: 'exec_command',
          arguments: JSON.stringify({
            cmd: 'Write-Output YISPACE_SYNTHETIC_TOOL',
            shell: 'powershell',
            login: false,
            workdir: workspace,
          }),
          status: 'completed',
        }
      : {
          type: 'message',
          id: `msg_${requests.length}`,
          role: 'assistant',
          status: 'completed',
          content: [
            { type: 'output_text', text: `示例回复 ${requests.length}：已记住测试内容。`, annotations: [] },
          ],
        };
    const response = {
      id: `response_${requests.length}`,
      object: 'response',
      status: 'in_progress',
      output: [],
    };
    emit('response.created', { response });
    emit('response.output_item.added', {
      output_index: 0,
      item: { ...item, status: 'in_progress', ...(first ? { arguments: '' } : { content: [] }) },
    });
    if (first) {
      emit('response.function_call_arguments.delta', {
        item_id: item.id,
        output_index: 0,
        delta: item.arguments,
      });
      emit('response.function_call_arguments.done', {
        item_id: item.id,
        output_index: 0,
        arguments: item.arguments,
      });
    }
    emit('response.output_item.done', { output_index: 0, item });
    emit('response.completed', {
      response: {
        ...response,
        status: 'completed',
        output: [item],
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      },
    });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  const runtime = new CodexRuntime({
    executable: codexExecutable,
    home,
    cwd: workspace,
    baseUrl,
    model: 'fixture',
    apiKey: 'fixture-only',
    instructions: 'Synthetic session fixture',
  });
  try {
    await runtime.initialize();
    const parent = await runtime.request('thread/start', {
      cwd: workspace,
      model: 'fixture',
      modelProvider: 'yibot',
      dynamicTools: [
        {
          type: 'function',
          name: 'old_host_tool',
          description: 'Old host only',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    });
    const turn = async (threadId: string, text: string) => {
      let done = false;
      runtime.onEvent = (e) => {
        if (e.type === 'done') done = true;
      };
      await runtime.request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] });
      await waitUntil(() => done);
    };
    for (let i = 0; i < turnCount; i++)
      await turn(parent.thread.id, i === 0 ? '记住最早的测试口令 ORANGE-421' : `示例消息 ${i + 1}`);
    const fork = await runtime.request('thread/fork', { threadId: parent.thread.id, excludeTurns: true });
    await turn(fork.thread.id, '这是分支的测试消息');
    const legacy = await runtime.request('thread/start', {
      cwd: workspace,
      model: 'fixture',
      modelProvider: 'yibot',
      historyMode: 'legacy',
    });
    await turn(legacy.thread.id, '旧版会话示例 LEGACY-123');
    const parentRead = await runtime.request('thread/read', {
      threadId: parent.thread.id,
      includeTurns: false,
    });
    const forkRead = await runtime.request('thread/read', { threadId: fork.thread.id, includeTurns: false });
    const legacyRead = await runtime.request('thread/read', {
      threadId: legacy.thread.id,
      includeTurns: false,
    });
    await runtime.close();
    writeFileSync(
      join(home, 'session_index.jsonl'),
      [
        { id: parent.thread.id, thread_name: '示例项目讨论' },
        { id: fork.thread.id, thread_name: '导入测试 · 分支会话' },
        { id: legacy.thread.id, thread_name: '旧版历史会话' },
      ]
        .map((x) => JSON.stringify(x))
        .join('\n') + '\n',
    );
    return {
      root,
      home,
      workspace,
      baseUrl,
      requests,
      parent: parentRead.thread,
      fork: forkRead.thread,
      legacy: legacyRead.thread,
      close: async () => {
        await runtime.close();
        server.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
      },
    };
  } catch (error) {
    await runtime.close();
    server.closeAllConnections();
    server.close();
    throw error;
  }
}
