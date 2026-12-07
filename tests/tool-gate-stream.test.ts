import { afterEach, expect, it } from 'vitest';
import { createServer, type ServerResponse } from 'node:http';
import { ToolGate } from '../src/main/runtime/tool-gate';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
});

async function fixture() {
  let source!: ServerResponse;
  let sourceClosed = false;
  const response = { id: 'fixture', object: 'response', status: 'in_progress', output: [] };
  const send = (type: string, fields: object = {}) =>
    source.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* consume request */
    }
    source = res;
    res.on('close', () => {
      sourceClosed = true;
    });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    send('response.created', { response });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const gate = new ToolGate(
    `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
    'fixture',
    () => {
      throw new Error('Full access must not ask for approval');
    },
    true,
  );
  const url = await gate.start();
  cleanups.push(() => {
    gate.close();
    server.closeAllConnections();
    server.close();
  });
  const result = await fetch(`${url}/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${gate.token}` },
    body: JSON.stringify({ stream: true }),
  });
  const reader = result.body!.getReader();
  const events: any[] = [];
  let ended = false;
  const read = (async () => {
    const decoder = new TextDecoder();
    let pending = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true });
      let index: number;
      while ((index = pending.indexOf('\n\n')) >= 0) {
        const data = pending
          .slice(0, index)
          .split('\n')
          .find((line) => line.startsWith('data:'));
        if (data) events.push(JSON.parse(data.slice(5)));
        pending = pending.slice(index + 2);
      }
    }
    ended = true;
  })();
  return {
    send,
    response,
    events,
    read,
    source: () => source,
    ended: () => ended,
    sourceClosed: () => sourceClosed,
  };
}

it.each(['function_call', 'custom_tool_call'])(
  'streams %s previews immediately and completes without upstream HTTP EOF',
  async (type) => {
    const f = await fixture();
    const custom = type === 'custom_tool_call';
    const deltaType = custom
      ? 'response.custom_tool_call_input.delta'
      : 'response.function_call_arguments.delta';
    const item = {
      id: 'tool',
      call_id: 'call',
      type,
      name: custom ? 'apply_patch' : 'exec_command',
      ...(custom ? { input: '' } : { arguments: '' }),
      status: 'in_progress',
    };
    f.send('response.output_item.added', { output_index: 0, item });
    const parts = custom ? ['*** Begin Patch\n', '*** End Patch'] : ['{"cmd":', '"echo fixture"}'];
    for (const [index, delta] of parts.entries()) {
      f.send(deltaType, { item_id: item.id, output_index: 0, delta });
      await expect.poll(() => f.events.filter((event) => event.type === deltaType).length).toBe(index + 1);
    }
    const completed = {
      ...item,
      status: 'completed',
      ...(custom ? { input: parts.join('') } : { arguments: parts.join('') }),
    };
    f.send('response.output_item.done', { output_index: 0, item: completed });
    f.send('response.output_text.delta', { item_id: 'message', delta: 'barrier' });
    await expect.poll(() => f.events.some((event) => event.delta === 'barrier')).toBe(true);
    expect(f.events.some((event) => event.type === 'response.output_item.done')).toBe(false);
    expect(f.ended()).toBe(false);
    f.send('response.completed', { response: { ...f.response, status: 'completed', output: [completed] } });
    await expect.poll(f.ended).toBe(true);
    await f.read;
    expect(f.events.filter((event) => event.type === 'response.output_item.added')).toHaveLength(1);
    expect(f.events.filter((event) => event.type === 'response.output_item.done')).toEqual([
      { type: 'response.output_item.done', output_index: 0, item: completed },
    ]);
    expect(f.events.at(-1)?.type).toBe('response.completed');
    expect(f.source().writableEnded).toBe(false);
    await expect.poll(f.sourceClosed).toBe(true);
  },
);

it.each(['handoff', 'report_result'])(
  'rewrites streamed exec %s and prevents subsequent execution',
  async (action) => {
    const f = await fixture();
    const first = {
      id: 'first',
      call_id: 'a',
      type: 'custom_tool_call',
      name: 'exec',
      namespace: 'functions',
      input: `await tools.yibot_action({action:"${action}",text:"fixture"});`,
      status: 'completed',
    };
    const next = {
      id: 'next',
      call_id: 'b',
      type: 'function_call',
      name: 'exec_command',
      arguments: '{"cmd":"echo must-not-run"}',
      status: 'completed',
    };
    for (const [output_index, item] of [first, next].entries()) {
      f.send('response.output_item.added', {
        output_index,
        item: { ...item, input: '', arguments: '', status: 'in_progress' },
      });
      f.send('response.output_item.done', { output_index, item });
    }
    f.send('response.completed', { response: { ...f.response, status: 'completed', output: [first, next] } });
    await expect.poll(f.ended).toBe(true);
    await f.read;
    const tools = f.events
      .filter((event) => event.type === 'response.output_item.done')
      .map((event) => event.item);
    expect(tools.map((item) => item.name)).toEqual(['yibot_action', 'yibot_denied']);
    expect(tools[0]).not.toHaveProperty('namespace');
    expect(tools[0]).not.toHaveProperty('input');
    expect(f.events.filter((event) => event.type === 'response.output_item.added')).toHaveLength(2);
  },
);

it.each(['response.failed', 'response.incomplete', 'error'])(
  'preserves %s and discards pending executable items',
  async (type) => {
    const f = await fixture();
    const item = {
      id: 'tool',
      call_id: 'call',
      type: 'function_call',
      name: 'exec_command',
      arguments: '{"cmd":"echo must-not-run"}',
    };
    f.send('response.output_item.added', { output_index: 0, item: { ...item, arguments: '' } });
    f.send('response.output_item.done', { output_index: 0, item });
    const error = { code: 'fixture_failure', message: 'upstream failure preserved' };
    f.send(
      type,
      type === 'error'
        ? error
        : { response: { ...f.response, status: type.split('.')[1], output: [item], error } },
    );
    await expect.poll(f.ended).toBe(true);
    await f.read;
    expect(f.events.some((event) => event.type === 'response.output_item.done')).toBe(false);
    expect(f.events.at(-1)?.type).toBe(type);
    expect(JSON.stringify(f.events.at(-1))).toContain(error.message);
    if (type !== 'error') expect(f.events.at(-1)?.response.output).toEqual([]);
  },
);

it('reports truncated tools as an SSE error without releasing execution', async () => {
  const f = await fixture();
  const item = {
    id: 'tool',
    call_id: 'call',
    type: 'function_call',
    name: 'exec_command',
    arguments: '{"cmd":"echo must-not-run"}',
  };
  f.send('response.output_item.added', { output_index: 0, item: { ...item, arguments: '' } });
  f.send('response.output_item.done', { output_index: 0, item });
  f.source().end();
  await f.read;
  expect(f.events.some((event) => event.type === 'response.output_item.done')).toBe(false);
  expect(f.events.at(-1)).toMatchObject({
    type: 'response.failed',
    response: { error: { code: 'upstream_disconnected', headers: { 'retry-after': '1' } } },
  });
});

it('accepts tools supplied only in the completed response and ignores trailing bytes', async () => {
  const f = await fixture();
  const item = {
    id: 'tool',
    call_id: 'call',
    type: 'function_call',
    name: 'exec_command',
    arguments: '{"cmd":"echo fixture"}',
  };
  f.send('response.completed', { response: { ...f.response, status: 'completed', output: [item] } });
  f.source().write('event: garbage\ndata: invalid JSON\n\n');
  await expect.poll(f.ended).toBe(true);
  await f.read;
  expect(f.events.filter((event) => event.type === 'response.output_item.done')).toHaveLength(1);
  expect(f.events.at(-1)?.type).toBe('response.completed');
});
