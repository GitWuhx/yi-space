import { expect, it } from 'vitest';
import { CodexRuntime } from '../src/main/runtime/codex-runtime';
import type { RuntimeEvent } from '../src/main/runtime/agent-runtime';
import { displayCommand, toolLabel } from '../src/shared/tool-info';

it('enriches native approvals with exact item content and keeps separate streamed summary sections', () => {
  const runtime = new CodexRuntime({
    executable: 'unused',
    home: 'unused',
    cwd: 'workspace',
    model: 'fixture',
    baseUrl: 'http://127.0.0.1',
    apiKey: '',
    instructions: '',
  });
  const events: RuntimeEvent[] = [];
  runtime.onEvent = (e) => events.push(e);
  const send = (method: string, params: unknown, id?: number) =>
    (runtime as any).receive({ method, params, ...(id === undefined ? {} : { id }) });
  const changes = [{ path: 'a.txt', kind: { type: 'add' }, diff: '+new content' }];
  send('item/started', { item: { type: 'fileChange', id: 'patch', changes, status: 'inProgress' } });
  expect(events.at(-1)).toMatchObject({
    type: 'tool',
    toolInfo: { kind: 'files', files: [{ path: 'a.txt', operation: 'add', added: 1, removed: 0 }] },
    detail: '新增 a.txt\n+new content',
  });
  send('item/fileChange/requestApproval', { itemId: 'patch', reason: 'write access' }, 1);
  expect(events.at(-1)).toMatchObject({ type: 'interaction', payload: { changes } });
  send('item/started', {
    item: { type: 'commandExecution', id: 'cmd', command: 'Get-Date', cwd: 'workspace' },
  });
  send('item/commandExecution/requestApproval', { itemId: 'cmd', command: null }, 2);
  expect(events.at(-1)).toMatchObject({
    type: 'interaction',
    payload: { command: 'Get-Date', cwd: 'workspace' },
  });
  send('item/commandExecution/requestApproval', { itemId: 'cmd', kind: 'stdin', command: null }, 3);
  expect(events.at(-1)).toMatchObject({ type: 'interaction', payload: { command: null, kind: 'stdin' } });
  send('item/reasoning/summaryTextDelta', { itemId: 'r', summaryIndex: 0, delta: 'first' });
  send('item/reasoning/summaryTextDelta', { itemId: 'r', summaryIndex: 1, delta: 'second' });
  send('item/completed', {
    item: { type: 'reasoning', id: 'r', summary: ['first', 'second'], content: ['not a public summary'] },
  });
  expect(events.filter((e) => e.type === 'thinking')).toEqual([
    { type: 'thinking', itemId: 'r:summary:0', detail: 'first', append: true, status: 'started' },
    { type: 'thinking', itemId: 'r:summary:1', detail: 'second', append: true, status: 'started' },
    { type: 'thinking', itemId: 'r:summary:0', detail: 'first', status: 'completed' },
    { type: 'thinking', itemId: 'r:summary:1', detail: 'second', status: 'completed' },
  ]);
  expect(JSON.stringify(events)).not.toContain('not a public summary');
  send('turn/started', { turn: { id: 'next' } });
  send('item/fileChange/requestApproval', { itemId: 'patch' }, 4);
  expect(events.at(-1)).toMatchObject({ type: 'interaction', payload: { itemId: 'patch' } });
  expect((events.at(-1) as any).payload.changes).toBeUndefined();
});

it('retains real file edits and failed command exit status as structured tool summaries', () => {
  expect(displayCommand('"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -Command "npm run typecheck"')).toBe('npm run typecheck');
  expect(displayCommand('node script.js')).toBe('node script.js');
  const runtime = new CodexRuntime({
    executable: 'unused',
    home: 'unused',
    cwd: 'workspace',
    model: 'fixture',
    baseUrl: 'http://127.0.0.1',
    apiKey: '',
    instructions: '',
  });
  const events: RuntimeEvent[] = [];
  runtime.onEvent = (e) => events.push(e);
  (runtime as any).receive({
    method: 'item/completed',
    params: {
      item: {
        type: 'fileChange',
        id: 'f',
        status: 'completed',
        changes: [
          {
            path: 'a.ts',
            kind: { type: 'update' },
            diff: '--- a.ts\n+++ a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+second',
          },
          { path: 'b.ts', kind: { type: 'add' }, diff: 'one\ntwo\n' },
        ],
      },
    },
  });
  let event = events.at(-1)!;
  expect(event.type).toBe('tool');
  if (event.type === 'tool') expect(toolLabel(event.toolInfo, event.status)).toBe('已编辑 2 个文件 (+4 -1)');
  (runtime as any).receive({
    method: 'item/completed',
    params: {
      item: {
        type: 'commandExecution',
        id: 'c',
        command: 'npm run typecheck',
        cwd: 'workspace',
        aggregatedOutput: 'type error',
        exitCode: 1,
        status: 'completed',
      },
    },
  });
  event = events.at(-1)!;
  expect(event).toMatchObject({
    type: 'tool',
    status: 'failed',
    toolInfo: { kind: 'command', command: 'npm run typecheck', exitCode: 1 },
  });
  if (event.type === 'tool')
    expect(toolLabel(event.toolInfo, event.status)).toBe('退出（状态 1） npm run typecheck');
});
