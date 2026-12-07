import { it, expect } from 'vitest';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { CodexRuntime } from '../src/main/runtime/codex-runtime';
import { codexExecutable, waitUntil } from './fixtures/codex-session';
import { DocsTools } from '../src/main/plugins/tencent-docs';

it('exposes a selected Tencent Docs MCP tool to the real Codex runtime and routes its call', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-plugin-mcp-'));
  let rounds = 0,
    calls = 0;
  const advertised: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (req.url === '/mcp') {
      if (req.headers.authorization !== 'local-test') {
        res.writeHead(401).end();
        return;
      }
      if (data.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      let result: object = {};
      if (data.method === 'initialize')
        result = {
          protocolVersion: data.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'fixture', version: '1' },
        };
      if (data.method === 'tools/list')
        result = {
          tools: [
            {
              name: 'doc.GetMe',
              description: 'Read the fixture identity',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        };
      if (data.method === 'tools/call') {
        expect(data.params.name).toBe('doc.GetMe');
        calls++;
        result = { content: [{ type: 'text', text: 'test-user' }] };
      }
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id: data.id, result }));
      return;
    }
    rounds++;
    const tools = data.tools ?? [];
    advertised.push(...tools.map((t: any) => JSON.stringify(t)));
    const tool = tools.find(
      (t: any) => t.name === (rounds === 1 ? 'tencent_docs_find_tools' : 'tencent_docs_call_tool'),
    );
    const item =
      rounds <= 2 && tool
        ? {
            type: 'function_call',
            name: tool.name,
            arguments: JSON.stringify(
              rounds === 1 ? { query: 'GetMe' } : { tool: 'doc.GetMe', arguments: {} },
            ),
            id: 'fc_mock' + rounds,
            call_id: 'c_mock' + rounds,
          }
        : {
            type: 'message',
            role: 'assistant',
            id: 'm_mock',
            content: [{ type: 'output_text', text: 'done', annotations: [] }],
          };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, props: object) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...props }) + '\n\n');
    const response = {
      id: 'r' + rounds,
      object: 'response',
      model: 'fixture',
      status: 'in_progress',
      output: [],
    };
    emit('response.created', { response });
    emit('response.output_item.added', { output_index: 0, item });
    emit('response.output_item.done', { output_index: 0, item: { ...item, status: 'completed' } });
    emit('response.completed', { response: { ...response, status: 'completed', output: [item] } });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const runtime = new CodexRuntime({
    home: join(root, 'home'),
    cwd: root,
    executable: codexExecutable,
    model: 'fixture',
    instructions: 'Use the test tool',
    baseUrl: base + '/v1',
    apiKey: 'fixture',
    pluginTools: [new DocsTools(() => 'local-test', base + '/mcp')],
  });
  let done = false;
  runtime.onEvent = (e) => {
    if (e.type === 'done') done = true;
  };
  try {
    await runtime.start({ text: 'test', clientId: 'fixture', images: [] });
    await waitUntil(() => done);
    expect(advertised.join('\n')).toContain('tencent_docs_find_tools');
    expect(calls).toBe(1);
  } finally {
    await runtime.close();
    server.closeAllConnections();
    server.close();
  }
}, 45000);
