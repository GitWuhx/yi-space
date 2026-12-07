import { afterEach, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { ToolGate } from '../src/main/runtime/tool-gate';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
});
async function fixture(item: any, incomplete = false, followingEvents: any[] = []) {
  let upstreamRequests = 0;
  const server = createServer(async (req, res) => {
    upstreamRequests++;
    for await (const _chunk of req) {
      /* consume */
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const events = [
      { type: 'response.created', response: { id: 'r', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '', input: '' } },
      { type: 'response.output_item.done', output_index: 0, item },
      ...followingEvents,
      ...(incomplete
        ? []
        : [{ type: 'response.completed', response: { id: 'r', status: 'completed', output: [item] } }]),
    ];
    for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const prompts: { id: string; payload: Record<string, unknown> }[] = [];
  const gate = new ToolGate(
    `http://127.0.0.1:${(server.address() as any).port}/v1`,
    'secret',
    (id, payload) => prompts.push({ id, payload }),
    false,
  );
  const url = await gate.start();
  cleanups.push(() => {
    gate.close();
    server.closeAllConnections();
    server.close();
  });
  return { gate, prompts, url, upstreamRequests: () => upstreamRequests };
}
it('finishes committed application turns locally for streaming and JSON without supplier requests', async () => {
  const f = await fixture({});
  f.gate.finishTurn();
  for (const stream of [false, true]) {
    const response = await fetch(`${f.url}/responses`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${f.gate.token}` },
      body: JSON.stringify({ model: 'fixture', stream }),
    });
    const text = await response.text();
    expect(text).toContain('"output":[]');
    expect(text).toContain('"status":"completed"');
    if (stream) expect(text).toContain('response.completed');
  }
  expect(f.upstreamRequests()).toBe(0);
  expect(f.prompts).toHaveLength(0);
});
it.each(['handoff', 'report_result'])(
  'does not release tools following %s in the same response',
  async (action) => {
    const terminal = {
      id: 'terminal',
      call_id: 'a',
      type: 'function_call',
      name: 'yibot_action',
      arguments: JSON.stringify({ action }),
    };
    const following = {
      id: 'late',
      call_id: 'b',
      type: 'function_call',
      name: 'exec_command',
      arguments: '{"cmd":"write"}',
    };
    const f = await fixture(terminal, false, [
      { type: 'response.output_item.done', output_index: 1, item: following },
    ]);
    const response = await fetch(`${f.url}/responses`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${f.gate.token}` },
      body: '{}',
    });
    const pending = response.text();
    await expect.poll(() => f.prompts.length).toBe(1);
    f.gate.respond(f.prompts[0].id, { decision: 'accept' });
    const text = await pending;
    expect(text).toContain('yibot_denied');
    expect(text).not.toContain('"name":"exec_command"');
    expect(f.prompts).toHaveLength(1);
  },
);
it('holds custom tool patches until approval and substitutes a harmless result on denial', async () => {
  const { gate, prompts, url } = await fixture({
    id: 'patch',
    call_id: 'c',
    type: 'custom_tool_call',
    name: 'apply_patch',
    input: '*** Begin Patch\n*** Add File: danger.txt\n+must not execute\n*** End Patch',
  });
  const response = await fetch(`${url}/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${gate.token}` },
    body: '{}',
  });
  let settled = false;
  const output = response.text().then((text) => {
    settled = true;
    return text;
  });
  await expect.poll(() => prompts.length).toBe(1);
  expect(settled).toBe(false);
  expect(prompts[0].payload.tool).toBe('apply_patch');
  gate.respond(prompts[0].id, { decision: 'decline' });
  const text = await output;
  expect(text).toContain('yibot_denied');
  expect(text).not.toContain('danger.txt');
  expect(text).not.toContain('custom_tool_call');
});
it('does not execute truncated tool output or accept unauthenticated requests', async () => {
  const { gate, prompts, url } = await fixture(
    { id: 'cmd', call_id: 'c', type: 'function_call', name: 'exec_command', arguments: '{"cmd":"write"}' },
    true,
  );
  expect((await fetch(`${url}/responses`, { method: 'POST', body: '{}' })).status).toBe(403);
  const r = await fetch(`${url}/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${gate.token}` },
    body: '{}',
  });
  const text = await r.text();
  expect(text).not.toContain('exec_command');
  expect(prompts).toHaveLength(0);
});
it('closing while awaiting approval never releases the original tool', async () => {
  const { gate, prompts, url } = await fixture({
    id: 'cmd',
    call_id: 'c',
    type: 'function_call',
    name: 'exec_command',
    arguments: '{"cmd":"danger"}',
  });
  const r = await fetch(`${url}/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${gate.token}` },
    body: '{}',
  });
  const text = r.text().catch(() => 'connection closed');
  await expect.poll(() => prompts.length).toBe(1);
  gate.close();
  expect(await text).not.toContain('"cmd":"danger"');
});
it('streams text and reasoning after a pending tool while keeping execution behind approval', async () => {
  const { gate, prompts, url } = await fixture(
    {
      id: 'tool',
      call_id: 'call',
      type: 'function_call',
      name: 'exec_command',
      arguments: '{"cmd":"write"}',
    },
    false,
    [
      { type: 'response.reasoning_summary_text.delta', item_id: 'reason', delta: '整理资料' },
      { type: 'response.output_text.delta', item_id: 'message', delta: '正在准备' },
    ],
  );
  const response = await fetch(`${url}/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${gate.token}` },
    body: '{}',
  });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const read = (async () => {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      text += decoder.decode(part.value);
    }
  })();
  await expect.poll(() => text).toContain('正在准备');
  expect(text).toContain('整理资料');
  expect(text).not.toContain('exec_command');
  expect(text).not.toContain('response.completed');
  await expect.poll(() => prompts.length).toBe(1);
  gate.respond(prompts[0].id, { decision: 'accept' });
  await read;
  expect(text).toContain('exec_command');
  expect(text).toContain('response.completed');
});

it('unwraps a pure exec application call before approval and strips the outer namespace', async () => {
  const f = await fixture({
    id: 'wrapped',
    call_id: 'call',
    type: 'custom_tool_call',
    namespace: 'functions',
    name: 'exec',
    input: 'await tools.yibot_action({action:"report_result",text:"updated result"});',
  });
  const response = await fetch(`${f.url}/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${f.gate.token}` },
    body: '{}',
  });
  const pending = response.text();
  await expect.poll(() => f.prompts.length).toBe(1);
  expect(f.prompts[0].payload).toMatchObject({
    tool: 'yibot_action',
    arguments: { action: 'report_result', text: 'updated result' },
  });
  f.gate.respond(f.prompts[0].id, { decision: 'accept' });
  const text = await pending;
  expect(text).toContain('"name":"yibot_action"');
  expect(text).not.toContain('"name":"exec"');
  expect(text).not.toContain('"namespace":"functions"');
});
