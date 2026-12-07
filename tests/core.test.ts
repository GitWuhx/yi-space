import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, id } from '../src/main/store';
import { Scheduler, routeTargets, overlaps } from '../src/main/scheduler';
import { createSchedule } from '../src/main/schedules';
import { normalizeBaseUrl, endpoint, classifyError } from '../src/main/provider';
import { defaultGroupName } from '../src/shared/conversation';
import { conversationActivity } from '../src/shared/task-state';
import { reconcileTaskStates, MAX_RESULT_CONTINUATIONS } from '../src/main/task-state';
import { archiveAndNewConversation } from '../src/main/conversation-list';
import type {
  AgentRuntime,
  RuntimeEvent,
  RuntimeInput,
  RuntimeOptions,
} from '../src/main/runtime/agent-runtime';

const tick = () => new Promise((r) => setTimeout(r, 10));
let actionId = 10000;
function action(runtime: FakeRuntime, action: string, text: string, targets?: string[]) {
  runtime.emit({
    type: 'interaction',
    requestId: ++actionId,
    method: 'item/tool/call',
    payload: {
      tool: 'yibot_action',
      arguments: {
        action,
        text,
        ...(targets ? { targets } : {}),
        ...(action === 'confirm_goal' ? { executionMode: 'parallel' } : {}),
      },
    },
  });
}
async function assertAutomaticCollaboration(store: Store, scheduler: Scheduler) {
  expect(
    store.state.interactions.filter((i) => i.state === 'pending' && i.kind !== 'questions'),
  ).toHaveLength(0);
  await tick();
}
function finishText(runtime: FakeRuntime, text: string) {
  runtime.emit({ type: 'textDone', itemId: `final-${++actionId}`, text });
  runtime.emit({ type: 'done', status: 'completed' });
}
class FakeRuntime implements AgentRuntime {
  onEvent: (e: RuntimeEvent) => void = () => {};
  inputs: RuntimeInput[] = [];
  steers: RuntimeInput[] = [];
  cancelled = false;
  closed = false;
  responses: unknown[] = [];
  finishRequests: (string | number)[] = [];
  pendingSteer?: () => void;
  holdSteer = false;
  constructor(readonly options: RuntimeOptions) {}
  async start(input: RuntimeInput) {
    this.inputs.push(input);
    this.onEvent({ type: 'thread', threadId: `thread-${id()}` });
    this.onEvent({ type: 'turn', turnId: 'turn' });
    return { threadId: `thread-${id()}`, turnId: 'turn' };
  }
  async steer(input: RuntimeInput) {
    this.steers.push(input);
    if (this.holdSteer)
      await new Promise<void>((r) => {
        this.pendingSteer = r;
      });
  }
  async cancel() {
    this.cancelled = true;
  }
  respond(requestId: string | number, result: unknown, options?: { finish?: boolean }) {
    if (options?.finish) this.finishRequests.push(requestId);
    this.responses.push({ requestId, result });
  }
  async close() {
    this.closed = true;
  }
  emit(e: RuntimeEvent) {
    this.onEvent(e);
  }
}
const fixtures: { store: Store; scheduler: Scheduler }[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'yispace-test-'));
  const store = new Store(root);
  const runtimes: FakeRuntime[] = [];
  store.mutate((s) => {
    s.provider.hasKey = true;
    s.provider.defaultModel = 'model-a';
    for (const [name, model] of [
      ['A', 'model-a'],
      ['B', 'model-b'],
      ['C', 'model-c'],
      ['D', 'model-d'],
    ]) {
      const workspace = join(root, name);
      mkdirSync(workspace);
      s.agents.push({
        id: name,
        name,
        model,
        avatar: '🤖',
        description: '',
        personality: `persona-${name}`,
        workspace,
        memoryEnabled: true,
        revision: 1,
        modelPending: false,
        deleted: false,
        createdAt: Date.now(),
      });
    }
    for (const [key, kind, members] of [
      ['direct', 'direct', ['A']],
      ['group', 'group', ['A', 'B', 'C', 'D']],
      ['private', 'direct', ['A']],
    ] as const)
      s.conversations.push({
        id: key,
        kind,
        name: key,
        avatar: '',
        members: [...members],
        leaderId: 'A',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        readSeq: 0,
      });
  });
  const scheduler = new Scheduler(
    store,
    'fake',
    () => 'test-only',
    (options) => {
      const r = new FakeRuntime(options);
      runtimes.push(r);
      return r;
    },
  );
  fixtures.push({ store, scheduler });
  return { root, store, scheduler, runtimes };
}
afterEach(async () => {
  for (const f of fixtures) {
    for (const r of f.store.state.runs.filter((x) =>
      ['starting', 'working', 'streaming', 'waiting_user', 'thinking'].includes(x.status),
    )) {
      const runtime = (f.scheduler as any).active.get(`${r.conversationId}:${r.agentId}`)?.runtime as
        | FakeRuntime
        | undefined;
      runtime?.emit({ type: 'done', status: 'completed' });
    }
    await tick();
    f.scheduler.dispose();
    f.store.close();
  }
  fixtures.length = 0;
});
it.each(['shared', 'separate'] as const)('dispatches scheduled turns with %s history, a cap and crash-safe persistence', async mode => {
  const { root, store, scheduler, runtimes } = fixture();
  const first = Date.now() + 86400000;
  store.mutate(s => {
    s.settings.onboarded = true;
    createSchedule(s, { name: '巡检', prompt: '检查目录', agentId: 'A', mode, nextAt: first, intervalMinutes: 1, maxRuns: 2 });
  });
  scheduler.dispatchSchedules(first - 1);
  expect(store.state.schedules[0].history).toHaveLength(0);
  scheduler.dispatchSchedules(first + 301000);
  scheduler.dispatchSchedules(first + 301000);
  await tick();
  expect(runtimes).toHaveLength(1);
  finishText(runtimes[0], '第一次完成');
  await tick();
  expect(store.state.schedules[0].history[0].status).toBe('completed');
  store.mutate(s => { s.schedules[0].paused = true; });
  scheduler.dispatchSchedules(first + 360000);
  expect(store.state.schedules[0].history).toHaveLength(1);
  store.mutate(s => { s.schedules[0].paused = false; });
  scheduler.dispatchSchedules(first + 360000);
  await tick();
  expect(!!runtimes[1].options.threadId).toBe(mode === 'shared');
  finishText(runtimes[1], '第二次完成');
  await tick();
  scheduler.dispatchSchedules(first + 1000000);
  const job = store.state.schedules[0];
  expect(job.history.map(row => row.status)).toEqual(['completed', 'completed']);
  expect(new Set(job.history.map(row => row.conversationId)).size).toBe(mode === 'shared' ? 1 : 2);
  const reopened = new Store(root);
  try { expect(reopened.state.schedules[0]).toEqual(job); } finally { reopened.close(); }
});
it('keeps a completed run deletable while its runtime finishes closing', async () => {
  const { store, scheduler, runtimes } = fixture();
  scheduler.send({ conversationId: 'direct', text: 'finish' });
  await tick();
  let closed!: () => void;
  runtimes[0].close = () => new Promise<void>(resolve => { closed = resolve; });
  finishText(runtimes[0], 'done');
  try {
    expect(scheduler.isConversationActive('direct')).toBe(true);
    await scheduler.stop('direct');
    expect(store.state.runs[0].status).toBe('completed');
    expect(runtimes[0].cancelled).toBe(false);
  } finally {
    closed();
    await tick();
  }
  expect(scheduler.isConversationActive('direct')).toBe(false);
});

describe('provider URL and errors', () => {
  it('uses the group model and effort for every member and restores per-contact settings', async () => {
    const { store, scheduler, runtimes } = fixture();
    store.mutate((state) => {
      state.conversations.find((chat) => chat.id === 'group')!.modelOverride = { model: 'shared-model', reasoningEffort: 'high' };
      state.agents[1].modelPending = true;
    });
    scheduler.send({ conversationId: 'group', mentions: ['A'], text: '检查 A' });
    scheduler.send({ conversationId: 'group', mentions: ['B'], text: '检查 B' });
    await tick();
    expect(runtimes.map(({ options }) => [options.model, options.reasoningEffort])).toEqual([
      ['shared-model', 'high'], ['shared-model', 'high'],
    ]);
    for (const runtime of runtimes) finishText(runtime, '完成');
    await tick();
    scheduler.send({ conversationId: 'private', text: '单聊' });
    await tick();
    expect(runtimes.at(-1)!.options.model).toBe('model-a');
    finishText(runtimes.at(-1)!, '完成');
    await tick();
    store.mutate((state) => { delete state.conversations.find((chat) => chat.id === 'group')!.modelOverride; });
    scheduler.send({ conversationId: 'group', mentions: ['A'], text: '恢复设置' });
    await tick();
    expect(runtimes.at(-1)!.options.model).toBe('model-a');
  });
  it('keeps per-contact reasoning independent and applies changed effort on the next execution', async () => {
    const { store, scheduler, runtimes } = fixture();
    store.mutate((s) => {
      s.agents[0].reasoningEffort = 'high';
      s.agents[1].reasoningEffort = 'low';
    });
    scheduler.send({ conversationId: 'direct', text: 'first high effort' });
    scheduler.send({ conversationId: 'group', mentions: ['B'], text: 'another contact low effort' });
    await tick();
    expect(runtimes.map((r) => r.options.reasoningEffort)).toEqual(['high', 'low']);
    store.mutate((s) => {
      s.agents[0].reasoningEffort = 'max';
    });
    expect(store.state.runs[0].reasoningEffort).toBe('high');
    expect(runtimes[0].options.reasoningEffort).toBe('high');
    finishText(runtimes[0], 'first completed');
    await tick();
    scheduler.send({ conversationId: 'direct', text: 'next max effort' });
    await tick();
    expect(runtimes[2].options.reasoningEffort).toBe('max');
    expect(runtimes[2].options.threadId).toBeUndefined();
    expect(runtimes[2].inputs[0].text).toContain('first completed');
    finishText(runtimes[2], 'max completed');
    await tick();
    store.mutate((s) => {
      s.agents[0].reasoningEffort = 'default';
    });
    scheduler.send({ conversationId: 'direct', text: 'reset to model default' });
    await tick();
    expect(runtimes[3].options.reasoningEffort).toBe('default');
    expect(runtimes[3].options.threadId).toBeUndefined();
  });
  it('preserves /v1 and custom paths, only completes verified yxai domain', () => {
    expect(normalizeBaseUrl('https://yxai.chat')).toBe('https://yxai.chat/v1');
    expect(endpoint('https://host.test/v1/', 'responses')).toBe('https://host.test/v1/responses');
    expect(endpoint('https://host.test/custom/gateway', 'responses')).toBe(
      'https://host.test/custom/gateway/responses',
    );
    expect(endpoint('https://host.test', 'responses')).toBe('https://host.test/responses');
  });
  it('rejects ambiguous endpoints, insecure remote URLs and credentials', () => {
    for (const base of [
      'host.test',
      'http://host.test',
      'https://user:secret@host.test',
      'https://host.test/v1/responses',
      'https://host.test?secret=key',
    ])
      expect(() => normalizeBaseUrl(base)).toThrow();
  });
  it('distinguishes auth, model, quota and protocol errors', () => {
    expect(classifyError(401, '').category).toBe('auth');
    expect(classifyError(400, 'model not found').category).toBe('model');
    expect(classifyError(404, '').category).toBe('protocol');
    expect(classifyError(429, '').category).toBe('quota');
  });
});
describe('durable scheduling', () => {
  it('runs changed exec commands with full access and no approval interactions', async () => {
    const f = fixture();
    f.store.mutate((s) => {
      s.agents[0].permissionMode = 'approval';
    });
    f.scheduler.send({ conversationId: 'direct', text: 'simple work' });
    await tick();
    expect(f.runtimes[0].options.permissionMode).toBe('full');
    for (const cmd of ['Get-Location', 'Get-Date', 'Set-Content result.txt done']) {
      f.runtimes[0].emit({
        type: 'interaction',
        requestId: ++actionId,
        method: 'yibot/tool/requestApproval',
        payload: { tool: 'exec', arguments: { input: cmd } },
      });
      expect(f.runtimes[0].responses.at(-1)).toMatchObject({ result: { decision: 'accept' } });
    }
    expect(f.store.state.interactions).toHaveLength(0);
    expect(f.store.state.tasks).toHaveLength(0);
    expect(f.runtimes[0].options.instructions).toContain('using tools does not require task mode');
    finishText(f.runtimes[0], 'done');
    await tick();
    expect(f.store.state.runs[0].status).toBe('completed');
  });
  it('keeps attachment contents in follow-up context and isolates other conversations', async () => {
    const f = fixture();
    const file = join(f.root, 'file.pdf');
    const cached = join(f.root, 'file.txt');
    writeFileSync(file, 'fixture');
    writeFileSync(cached, 'PDF_CONTENT_IN_CONTEXT');
    f.store.mutate((s) =>
      s.attachments.push({
        id: 'doc',
        name: '已上传.pdf',
        path: file,
        size: 7,
        mime: 'application/pdf',
        kind: 'file',
        context: { version: 1, status: 'ready', notice: '正文已就绪', characters: 22, textPath: cached },
      }),
    );
    f.scheduler.send({ conversationId: 'direct', text: 'read', attachments: ['doc'] });
    await tick();
    expect(f.runtimes[0].inputs[0].text).toContain('PDF_CONTENT_IN_CONTEXT');
    f.runtimes[0].emit({ type: 'done', status: 'completed' });
    await tick();
    f.scheduler.send({ conversationId: 'direct', text: 'what about this file?' });
    await tick();
    expect(f.runtimes[1].inputs[0].text).toContain('PDF_CONTENT_IN_CONTEXT');
    f.runtimes[1].emit({ type: 'done', status: 'completed' });
    await tick();
    f.scheduler.send({ conversationId: 'private', text: 'different conversation' });
    await tick();
    expect(f.runtimes[2].inputs[0].text).not.toContain('PDF_CONTENT_IN_CONTEXT');
    expect(f.runtimes[2].inputs[0].text).not.toContain('已上传.pdf');
  });
  it('automatically accepts native command, file and additional permission requests', async () => {
    const f = fixture();
    f.store.mutate((s) => {
      s.agents[0].permissionMode = 'readonly';
    });
    f.scheduler.send({ conversationId: 'direct', text: 'work' });
    await tick();
    for (const method of [
      'item/commandExecution/requestApproval',
      'item/fileChange/requestApproval',
      'item/permissions/requestApproval',
    ]) {
      f.runtimes[0].emit({
        type: 'interaction',
        requestId: ++actionId,
        method,
        payload: { permissions: { network: { enabled: true } }, command: 'write output' },
      });
      expect(f.runtimes[0].responses.at(-1)).toMatchObject({
        result: method.includes('/permissions/')
          ? { permissions: { network: { enabled: true } }, scope: 'turn' }
          : { decision: 'accept' },
      });
    }
    expect(f.store.state.interactions).toHaveLength(0);
    expect(f.store.state.runs[0].status).not.toBe('waiting_user');
  });
  it('aggregates streaming summaries and tool output in place, preserving transcript order and final text', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', text: 'work' });
    await tick();
    const r = runtimes[0];
    r.emit({
      type: 'thinking',
      itemId: 'thought:summary:0',
      detail: '先整理',
      append: true,
      status: 'started',
    });
    const first = store.state.traces[0];
    r.emit({
      type: 'thinking',
      itemId: 'thought:summary:0',
      detail: '资料。',
      append: true,
      status: 'started',
    });
    expect(store.state.traces[0].detail).toBe('先整理资料。');
    r.emit({ type: 'thinking', itemId: 'thought:summary:0', detail: '先整理资料。', status: 'completed' });
    r.emit({ type: 'text', itemId: 'reply', delta: '第一段' });
    r.emit({
      type: 'tool',
      itemId: 'command',
      name: 'commandExecution',
      detail: 'command\n',
      status: 'started',
    });
    r.emit({
      type: 'tool',
      itemId: 'command',
      name: '工具输出',
      detail: 'line1\n',
      status: 'started',
      append: true,
    });
    r.emit({
      type: 'tool',
      itemId: 'command',
      name: '工具输出',
      detail: 'line2\n',
      status: 'started',
      append: true,
    });
    expect(store.state.traces[1].detail).toBe('command\nline1\nline2\n');
    r.emit({
      type: 'tool',
      itemId: 'command',
      name: 'commandExecution',
      detail: 'command\nline1\nline2\nexitCode: 0',
      status: 'completed',
    });
    r.emit({ type: 'text', itemId: 'reply', delta: '第二段' });
    r.emit({ type: 'textDone', itemId: 'reply', text: '第一段第二段' });
    expect(store.state.traces).toHaveLength(2);
    expect(store.state.traces[0]).toMatchObject({
      id: first.id,
      at: first.at,
      detail: '先整理资料。',
      afterMessageSeq: 1,
    });
    expect(store.state.traces[1]).toMatchObject({
      title: 'commandExecution',
      status: 'completed',
      afterMessageSeq: 2,
    });
    expect(store.state.messages.filter((m) => m.runtimeItemId === 'reply')).toHaveLength(1);
    expect(store.state.messages.at(-1)?.text).toBe('第一段第二段');
    expect(store.state.runs[0].activeTools).toEqual([]);
  });
  it('migrates old permissions and grants without deleting data or replaying operations', async () => {
    const f = fixture();
    f.scheduler.send({ conversationId: 'group', text: 'work', createTask: true });
    await tick();
    action(f.runtimes[0], 'ask_user', '需要哪个文件？');
    f.store.mutate((s) => {
      s.agents[0].permissionMode = 'approval';
      s.agents[1].permissionMode = 'readonly';
      s.conversations[0].commandGrants = [
        { agentId: 'A', key: 'legacy', label: 'old command', createdAt: 1 },
      ];
      s.tasks[0].collaboration!.grants = [{ requesterId: 'A', targetId: 'B', createdAt: 1 }];
      s.interactions[0].kind = 'permission';
    });
    const reopened = new Store(f.root);
    expect(reopened.state.agents.every((a) => a.permissionMode === 'full')).toBe(true);
    expect(reopened.state.conversations.every((c) => !c.commandGrants)).toBe(true);
    expect(reopened.state.tasks[0].collaboration?.grants).toEqual([]);
    expect(reopened.state.interactions[0].state).toBe('expired');
    expect(reopened.state.runs[0].status).toBe('interrupted');
    expect(reopened.state.messages).toHaveLength(f.store.state.messages.length);
    expect(reopened.state.deliveries).toHaveLength(f.store.state.deliveries.length);
    reopened.close();
  });
  it('saves only conversation memory automatically and honors disabled memory', async () => {
    const f = fixture();
    f.scheduler.send({ conversationId: 'direct', text: 'work' });
    await tick();
    action(f.runtimes[0], 'propose_memory', 'use concise answers');
    action(f.runtimes[0], 'propose_memory', 'use concise answers');
    expect(f.store.state.memories).toHaveLength(1);
    expect(f.store.state.memories[0].conversationId).toBe('direct');
    f.store.mutate((s) => {
      s.agents[0].memoryEnabled = false;
    });
    action(f.runtimes[0], 'propose_memory', 'another memory');
    expect(f.store.state.memories).toHaveLength(1);
    expect(f.runtimes[0].responses.at(-1)).toMatchObject({ result: { success: false } });
    expect(f.store.state.interactions).toHaveLength(0);
  });
  it('waits for every explicit question while tools never add permission prompts', async () => {
    const f = fixture();
    f.scheduler.send({ conversationId: 'direct', text: 'work' });
    await tick();
    action(f.runtimes[0], 'ask_user', '文件名是什么？');
    action(f.runtimes[0], 'ask_user', '日期是什么？');
    expect(f.store.state.interactions).toHaveLength(2);
    f.scheduler.respond(f.store.state.interactions[0].id, { text: 'report.txt' });
    await tick();
    expect(f.store.state.runs[0].status).toBe('waiting_user');
    f.scheduler.respond(f.store.state.interactions[1].id, { text: '2026-11-13' });
    await tick();
    expect(f.store.state.runs[0].status).toBe('starting');
  });
  it('shares the current group profile and nickname only within its conversation', async () => {
    const { store, scheduler, runtimes } = fixture();
    expect(defaultGroupName(['甲', '乙'])).toBe('我、甲、乙');
    expect(Array.from(defaultGroupName(['😀'.repeat(30)]))).toHaveLength(20);
    store.mutate((s) =>
      Object.assign(s.conversations.find((c) => c.id === 'group')!, {
        name: '协作群',
        nickname: '小陈',
        announcement: 'GROUP_NOTICE',
        remark: 'GROUP_REMARK',
      }),
    );
    const message = scheduler.send({ conversationId: 'group', text: 'hello' });
    await tick();
    expect(message.senderName).toBe('小陈');
    expect(JSON.parse(runtimes[0].inputs[0].text).conversation).toMatchObject({
      name: '协作群',
      announcement: 'GROUP_NOTICE',
      remark: 'GROUP_REMARK',
      user: { id: 'user', name: '小陈' },
    });
    store.mutate((s) => {
      s.conversations.find((c) => c.id === 'group')!.announcement = 'UPDATED_NOTICE';
    });
    scheduler.send({ conversationId: 'group', text: 'supplement' });
    await tick();
    expect(JSON.parse(runtimes[0].steers[0].text).conversation.announcement).toBe('UPDATED_NOTICE');
    runtimes[0].emit({ type: 'done', status: 'completed' });
    await tick();
    scheduler.send({ conversationId: 'private', text: 'private' });
    await tick();
    expect(runtimes[1].inputs[0].text).not.toContain('GROUP_REMARK');
    expect(runtimes[1].options.instructions).not.toContain('GROUP_REMARK');
  });
  it('requires a real question answer and does not turn it into another task', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'direct', text: 'work', createTask: true });
    await tick();
    action(runtimes[0], 'ask_user', '你需要哪个文件？');
    const request = store.state.interactions[0];
    expect(store.state.messages.at(-1)).toMatchObject({ mentions: ['user'], interactionId: request.id });
    expect(store.state.runs[0].status).toBe('waiting_user');
    expect(() => scheduler.respond(request.id, {})).toThrow('填写回复');
    const deliveries = store.state.deliveries.length;
    scheduler.respond(request.id, { text: 'report.pdf' });
    expect(() => scheduler.respond(request.id, { text: 'second' })).toThrow('排队');
    await tick();
    expect(store.state.deliveries).toHaveLength(deliveries);
    expect(store.state.tasks).toHaveLength(1);
    expect(store.state.messages.at(-1)).toMatchObject({
      sender: 'user',
      mentions: ['A'],
      text: 'report.pdf',
    });
    expect(store.state.tasks[0].status).toBe('running');
    expect(() => scheduler.respond(request.id, { text: 'late' })).toThrow('已结束');
  });
  it('keeps simultaneous approvals separate and maps a single human question reply', async () => {
    const { store, scheduler, runtimes } = fixture();
    for (const member of ['A', 'B'])
      scheduler.send({ conversationId: 'group', text: 'hello', mentions: [member] });
    await tick();
    for (const runtime of runtimes)
      runtime.emit({
        type: 'interaction',
        requestId: 2,
        method: 'item/tool/requestUserInput',
        payload: { questions: [{ id: 'decision', question: '选什么？' }] },
      });
    await tick();
    scheduler.respond(store.state.interactions[0].id, { text: '选方案二' });
    await tick();
    expect(runtimes[0].responses).toEqual([
      { requestId: 2, result: { answers: { decision: { answers: ['选方案二'] } } } },
    ]);
    expect(runtimes[1].responses).toHaveLength(0);
    expect(store.state.interactions[1].state).toBe('pending');
    expect(store.state.runs[1].status).toBe('waiting_user');
  });
  it('distinguishes visible mentions from actionable handoffs and excludes self from all', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', createTask: true, text: '@B ordinary text', mentions: ['A'] });
    await tick();
    runtimes[0].emit({ type: 'textDone', itemId: 'text', text: '@B @所有人 纯文本' });
    expect(store.state.messages.at(-1)?.mentions).toEqual(['user']);
    runtimes[0].emit({
      type: 'interaction',
      requestId: 1,
      method: 'item/tool/call',
      payload: {
        tool: 'yibot_action',
        arguments: { action: 'mention', targets: ['B', 'user'], text: '进度通知' },
      },
    });
    await tick();
    expect(runtimes).toHaveLength(1);
    expect(store.state.messages.at(-1)?.mentions).toEqual(['B', 'user']);
    runtimes[0].emit({
      type: 'interaction',
      requestId: 2,
      method: 'item/tool/call',
      payload: { tool: 'yibot_action', arguments: { action: 'handoff', targets: ['all'], text: '各自执行' } },
    });
    await tick();
    await assertAutomaticCollaboration(store, scheduler);
    expect(store.state.handoffs.map((h) => h.targetId)).toEqual(['B', 'C', 'D']);
    expect(store.state.messages.find((m) => m.text === '各自执行')?.mentions).toEqual(['B', 'C', 'D']);
    runtimes[1].emit({ type: 'textDone', itemId: 'child', text: '向委派者回复' });
    expect(store.state.messages.at(-1)?.mentions).toEqual(['A']);
  });
  it('registers the agent-selected goal and execution mode without pausing', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', createTask: true, text: 'Build a report' });
    await tick();
    action(runtimes[0], 'confirm_goal', 'Report with checked sources', ['B', 'C']);
    expect(store.state.tasks[0].executionMode).toBe('parallel');
    expect(store.state.tasks[0].collaboration?.members).toEqual(['A', 'B', 'C']);
    expect(store.state.interactions).toHaveLength(0);
    action(runtimes[0], 'handoff', 'review sections', ['B', 'C']);
    await tick();
    expect(store.state.handoffs).toHaveLength(2);
    expect(runtimes[0].finishRequests).toHaveLength(1);
    action(runtimes[0], 'report_result', 'duplicate result');
    expect(runtimes[0].responses.at(-1)).toMatchObject({ result: { success: false } });
    expect(store.state.tasks[0].result).toBeUndefined();
  });
  it('lets members invite additional helpers without approval or remembered grants', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', createTask: true, text: 'work', mentions: ['A'] });
    await tick();
    action(runtimes[0], 'handoff', 'B helps', ['B']);
    await tick();
    action(runtimes[1], 'handoff', 'C helps', ['C']);
    await tick();
    expect(store.state.handoffs.map((h) => h.targetId)).toEqual(['B', 'C']);
    expect(store.state.tasks[0].collaboration?.leaderId).toBe('A');
    expect(store.state.tasks[0].collaboration?.members).toEqual(['A', 'B', 'C']);
    expect(store.state.tasks[0].collaboration?.grants).toEqual([]);
    expect(store.state.interactions).toHaveLength(0);
  });
  it('rejects unavailable collaborators and preserves late supplements after terminal actions', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', text: 'work', mentions: ['A'] });
    await tick();
    store.mutate((s) => {
      s.conversations.find((c) => c.id === 'group')!.members = ['A', 'C'];
    });
    action(runtimes[0], 'handoff', 'ask B', ['B']);
    expect(store.state.handoffs).toHaveLength(0);
    expect(runtimes[0].responses.at(-1)).toMatchObject({ result: { success: false } });
    action(runtimes[0], 'report_result', 'done');
    scheduler.send({ conversationId: 'group', text: 'late follow-up', mentions: ['A'] });
    await tick();
    expect(runtimes[0].steers).toHaveLength(0);
    finishText(runtimes[0], '');
    await tick();
    expect(runtimes[1].inputs[0].text).toContain('late follow-up');
  });
  it('rejects tools and invitations after stop has been requested', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', text: 'work', mentions: ['A'] });
    await tick();
    await scheduler.stop('group');
    action(runtimes[0], 'handoff', 'ask B', ['B']);
    runtimes[0].emit({
      type: 'interaction',
      requestId: ++actionId,
      method: 'item/commandExecution/requestApproval',
      payload: { command: 'Get-Date' },
    });
    expect(store.state.handoffs).toHaveLength(0);
    expect(runtimes[0].responses.at(-1)).toMatchObject({ result: { decision: 'decline' } });
  });
  it('serializes nested work, passes predecessor results, and preserves the root coordinator', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({
      conversationId: 'group',
      createTask: true,
      text: '串行处理，依次返回结果',
      mentions: ['A', 'B', 'C'],
    });
    await tick();
    action(runtimes[0], 'handoff', 'each do your part in order', ['B', 'C']);
    await tick();
    expect(runtimes).toHaveLength(1);
    finishText(runtimes[0], '');
    await tick();
    expect(runtimes.map((r) => r.options.model)).toEqual(['model-a', 'model-b']);
    action(runtimes[1], 'handoff', 'need D first', ['D']);
    await assertAutomaticCollaboration(store, scheduler);
    expect(runtimes).toHaveLength(2);
    finishText(runtimes[1], '');
    await tick();
    expect(runtimes[2].options.model).toBe('model-d');
    action(runtimes[2], 'report_result', 'D evidence');
    finishText(runtimes[2], '');
    await tick();
    expect(runtimes[3].options.model).toBe('model-b');
    action(runtimes[3], 'report_result', 'B combined result');
    finishText(runtimes[3], '');
    await tick();
    expect(runtimes[4].options.model).toBe('model-c');
    const input = JSON.parse(runtimes[4].inputs[0].text);
    expect(input.executionMode).toBe('serial');
    expect(input.serialPredecessorResults[0].result).toBe('B combined result');
    expect(input.collaborationPolicy.leaderId).toBe('A');
    action(runtimes[4], 'report_result', 'C final part');
    finishText(runtimes[4], '');
    await tick();
    expect(runtimes[5].options.model).toBe('model-a');
  });
  it('stops later serial members after a predecessor fails and keeps parallel tasks concurrent', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({
      conversationId: 'group',
      createTask: true,
      text: '串行工作',
      mentions: ['A', 'B', 'C'],
    });
    await tick();
    action(runtimes[0], 'handoff', 'parts', ['B', 'C']);
    finishText(runtimes[0], '');
    await tick();
    runtimes[1].emit({ type: 'done', status: 'failed', error: 'failed first part' });
    await tick();
    expect(runtimes).toHaveLength(2);
    expect(store.state.tasks.find((t) => t.agentId === 'C')?.waitReason).toContain('前序');
    expect(conversationActivity(store.state, 'group')?.kind).toBe('blocked');
    expect(store.state.tasks[0].status).toBe('blocked');
  });
  it('automatically registers legacy plan actions without a question', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'direct', createTask: true, text: 'work' });
    await tick();
    action(runtimes[0], 'request_plan_approval', '先读取，再整理');
    expect(store.state.tasks).toHaveLength(1);
    expect(store.state.interactions).toHaveLength(0);
    expect(runtimes[0].responses.at(-1)).toMatchObject({ result: { success: true } });
  });

  it('leaves ordinary messages to the agent instead of creating tasks from keywords or mentions', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', text: '生成报告这个词是什么意思？', mentions: ['A', 'B'] });
    await tick();
    expect(store.state.tasks).toHaveLength(0);
    expect(runtimes).toHaveLength(2);
    expect(runtimes[0].options.instructions).toContain('Message intent:');
    finishText(runtimes[0], '解释这个词');
    await tick();
    expect(store.state.tasks).toHaveLength(0);
  });
  it('publishes a task only from the human flag and keeps ordinary supplements in the same task', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'direct', text: '做一份报告', createTask: true });
    await tick();
    expect(store.state.tasks).toHaveLength(1);
    const taskId = store.state.tasks[0].id;
    action(runtimes[0], 'create_task', '模型想建另一个任务');
    expect(runtimes[0].responses.at(-1)).toMatchObject({ result: { success: false } });
    scheduler.send({ conversationId: 'direct', text: '再加一张图' });
    await tick();
    expect(store.state.tasks).toHaveLength(1);
    expect(store.state.deliveries.at(-1)?.taskId).toBe(taskId);
  });
  it('a second manually published goal queues independently while the current task keeps running', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', text: '制作报告', createTask: true });
    await tick();
    const first = store.state.tasks[0].id;
    const newMessage = scheduler.send({ conversationId: 'group', text: '制作新网站', createTask: true });
    await tick();
    expect(store.state.tasks).toHaveLength(2);
    expect(store.state.runs[0].taskId).toBe(first);
    expect(store.state.tasks[1].sourceMessageId).toBe(newMessage.id);
    expect(runtimes[0].steers).toHaveLength(0);
    action(runtimes[0], 'report_result', '报告已完成');
    finishText(runtimes[0], '');
    await tick();
    expect(store.state.runs[1].taskId).toBe(store.state.tasks[1].id);
    expect(store.state.tasks[0].status).toBe('completed');
  });
  it('rejects agent-created root tasks and plan registration in ordinary chat', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', text: '帮我看看这个问题' });
    await tick();
    for (const operation of ['create_task', 'confirm_goal', 'request_plan_approval']) {
      action(runtimes[0], operation, '模型试图自行创建任务');
      expect(runtimes[0].responses.at(-1)).toMatchObject({ result: { success: false } });
    }
    expect(store.state.tasks).toHaveLength(0);
    expect(store.state.interactions).toHaveLength(0);
    finishText(runtimes[0], '直接答复');
    await tick();
    expect(store.state.tasks).toHaveLength(0);
  });
  it('starts empty, blocks missing credentials, deduplicates submissions', async () => {
    const { store, scheduler } = fixture();
    expect(store.state.messages).toHaveLength(0);
    store.mutate((s) => {
      s.provider.hasKey = false;
    });
    expect(() => scheduler.send({ conversationId: 'direct', text: 'hi' })).toThrow('供应商');
    store.mutate((s) => {
      s.provider.hasKey = true;
    });
    const clientId = id();
    scheduler.send({ conversationId: 'direct', text: 'hi', clientId });
    scheduler.send({ conversationId: 'direct', text: 'hi', clientId });
    await tick();
    expect(store.state.messages).toHaveLength(1);
    expect(store.state.deliveries).toHaveLength(1);
  });
  it('immediately saves supplements, steers in order before turn end and only acknowledges confirmed input', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'direct', text: 'long work' });
    await tick();
    const r = runtimes[0];
    r.holdSteer = true;
    scheduler.send({ conversationId: 'direct', text: '补充一' });
    scheduler.send({ conversationId: 'direct', text: '补充二' });
    expect(store.state.messages.map((m) => m.text)).toEqual(['long work', '补充一', '补充二']);
    await tick();
    expect(r.steers).toHaveLength(1);
    expect(r.steers[0].text.indexOf('补充一')).toBeLessThan(r.steers[0].text.indexOf('补充二'));
    expect(store.state.deliveries.slice(1).every((d) => d.state === 'sending')).toBe(true);
    r.pendingSteer?.();
    await tick();
    expect(store.state.deliveries.every((d) => d.state === 'accepted')).toBe(true);
    expect(store.state.runs[0].status).not.toBe('completed');
  });
  it('cancel waits for runtime confirmation and queued messages do not wake it again', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'direct', text: 'long work' });
    await tick();
    await scheduler.stop('direct');
    expect(runtimes[0].cancelled).toBe(true);
    expect(store.state.runs[0].status).toBe('stopping');
    scheduler.send({ conversationId: 'direct', text: 'later' });
    runtimes[0].emit({ type: 'done', status: 'interrupted' });
    await tick();
    expect(store.state.runs[0].status).toBe('cancelled');
    expect(store.state.deliveries[1].state).toBe('queued');
    expect(runtimes).toHaveLength(1);
    scheduler.resume('direct', 'A', 'continue');
    await tick();
    expect(runtimes).toHaveLength(2);
  });
  it('fans out chat mentions, then routes only completed replies to their addressees', async () => {
    const { store, scheduler, runtimes } = fixture();
    expect(routeTargets(store.state, 'group', [])).toEqual(['A']);
    expect(routeTargets(store.state, 'group', ['B','C','B'])).toEqual(['B','C']);
    expect(routeTargets(store.state, 'group', ['all'])).toEqual(['A','B','C','D']);
    const root = scheduler.send({ conversationId: 'group', text: '@B @C 各自检查' });
    await tick();
    expect(runtimes.map(r => r.options.model)).toEqual(['model-b', 'model-c']);
    runtimes[0].emit({ type: 'textDone', itemId: 'progress', phase: 'commentary', text: '@A 等一下' });
    finishText(runtimes[0], '示例 `@A`，“@C”。@D 请复核。');
    finishText(runtimes[1], '完成');
    await tick();
    expect(runtimes.map(r => r.options.model)).toEqual(['model-b', 'model-c','model-d']);
    expect(store.state.deliveries.at(-1)).toMatchObject({ agentId: 'D', rootMessageId: root.id });
    expect(JSON.parse(runtimes[2].inputs[0].text).originalUserMessage.text).toBe('@B @C 各自检查');
    expect(store.state.tasks).toHaveLength(0);
    expect(store.state.conversations.find(c => c.id === 'group')?.leaderId).toBe('A');
  });
  it('validates typed room addressees before storing or dispatching a message', () => {
    const { store, scheduler } = fixture();
    store.mutate(s => {
      s.conversations.find(c => c.id === 'group')!.replyMode = 'all';
      s.agents.find(a => a.id === 'C')!.name = 'B';
    });
    const send = (text: string, mentions: string[] = []) =>
      scheduler.send({ conversationId: 'group', text, mentions });
    expect(() => send('请 @B 检查')).toThrow('重名');
    expect(() => send('@A，@失效联系人 检查')).toThrow('找不到群成员');
    expect(store.state.messages).toHaveLength(0);
    expect(store.state.deliveries).toHaveLength(0);
    send('检查', ['C']);
    send('@A.ts 中的 user@example.com，“@B”', ['D']);
    expect(store.state.deliveries.map(d => d.agentId)).toEqual(['C', 'D']);
    send('全体讨论');
    expect(store.state.deliveries.slice(2).map(d => d.agentId)).toEqual(['A', 'B', 'C', 'D']);
  });
  it('records quiet room messages and bounds automatic back-and-forth replies', async () => {
    const { store, scheduler, runtimes } = fixture();
    store.mutate(s => { s.conversations.find(c => c.id === 'group')!.replyMode = 'mentions'; });
    scheduler.send({ conversationId:'group', text:'供大家参考' });
    await tick();
    expect(runtimes).toHaveLength(0);
    scheduler.send({ conversationId:'group', text:'@A 开始' });
    for (let i = 0; i <= 6; i++) {
      await tick();
      finishText(runtimes[i], i % 2 === 0 ? '@B 继续' : '@A 继续');
    }
    await tick();
    expect(runtimes).toHaveLength(7);
    expect(store.state.messages.at(-1)?.text).toContain('上限');
  });
  it('stopping one group member does not cancel another', async () => {
    const { store, scheduler, runtimes } = fixture();
    for (const member of ['A', 'B'])
      scheduler.send({ conversationId: 'group', text: 'work', mentions: [member] });
    await tick();
    await scheduler.stop('group', 'A');
    expect(runtimes[0].cancelled).toBe(true);
    expect(runtimes[1].cancelled).toBe(false);
    runtimes[0].emit({ type: 'done', status: 'interrupted' });
    runtimes[1].emit({ type: 'text', itemId: 'm', delta: 'still working' });
    await tick();
    expect(store.state.runs[1].status).toBe('streaming');
  });
  it('isolates conversation history and scoped memories; explicit cross-conversation memory is shared', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'private', text: 'secret-private' });
    await tick();
    runtimes[0].emit({ type: 'done', status: 'completed' });
    await tick();
    store.mutate((s) => {
      s.memories.push(
        {
          id: 'one',
          agentId: 'A',
          conversationId: 'private',
          text: 'private-memory',
          source: 'user',
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'two',
          agentId: 'A',
          text: 'shared-memory',
          source: 'user',
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
        },
      );
    });
    scheduler.send({ conversationId: 'group', text: 'group question' });
    await tick();
    expect(runtimes[1].inputs[0].text).not.toContain('secret-private');
    expect(runtimes[1].options.instructions).not.toContain('private-memory');
    expect(runtimes[1].options.instructions).toContain('shared-memory');
    expect(runtimes[1].options.home).not.toBe(runtimes[0].options.home);
  });
  it('serializes shared/nested workspaces but allows different ones', async () => {
    const { store, scheduler, runtimes } = fixture();
    store.mutate((s) => {
      s.agents.find((x) => x.id === 'B')!.workspace = s.agents[0].workspace;
    });
    for (const member of ['A', 'B', 'C'])
      scheduler.send({ conversationId: 'group', text: 'work', mentions: [member] });
    await tick();
    expect(runtimes.map((r) => r.options.model)).toEqual(['model-a', 'model-c']);
    runtimes[0].emit({ type: 'done', status: 'completed' });
    await tick();
    expect(runtimes[2].options.model).toBe('model-b');
    expect(overlaps('C:\\project', 'C:\\project\\nested')).toBe(true);
    expect(overlaps('C:\\project', 'C:\\project-two')).toBe(false);
  });
  it('completes delivered results automatically but never completes empty or unfinished work', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'direct', text: 'build result', createTask: true });
    await tick();
    runtimes[0].emit({ type: 'plan', steps: [{ step: 'build', status: 'pending' }], explanation: '' });
    finishText(runtimes[0], 'Here is the plan');
    await tick();
    expect(store.state.tasks[0].status).toBe('blocked');
    scheduler.retryTask(store.state.tasks[0].id, 'finish implementation');
    await tick();
    runtimes[1].emit({ type: 'plan', steps: [{ step: 'build', status: 'completed' }], explanation: '' });
    action(runtimes[1], 'report_result', 'Implementation delivered');
    finishText(runtimes[1], '');
    await tick();
    expect(store.state.tasks[0].status).toBe('completed');
    scheduler.send({ conversationId: 'private', text: 'empty task', createTask: true });
    await tick();
    finishText(runtimes[2], '');
    await tick();
    expect(store.state.tasks[1].status).toBe('blocked');
  });
  it('counts concurrent tools as a set', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'direct', text: 'work' });
    await tick();
    for (const tool of ['a', 'b'])
      runtimes[0].emit({ type: 'tool', itemId: tool, name: 'command', status: 'started', detail: 'start' });
    runtimes[0].emit({ type: 'tool', itemId: 'a', name: 'command', status: 'completed', detail: 'done' });
    expect(store.state.runs[0].status).toBe('working');
    expect(store.state.runs[0].activeTools).toEqual(['b']);
  });
  it('releases a slot while waiting and resumes a response through the scheduler', async () => {
    const { store, scheduler, runtimes } = fixture();
    store.mutate((s) => {
      s.settings.concurrency = 1;
    });
    for (const member of ['A', 'B'])
      scheduler.send({ conversationId: 'group', text: 'hi', mentions: [member] });
    await tick();
    runtimes[0].emit({
      type: 'interaction',
      requestId: 5,
      method: 'item/tool/requestUserInput',
      payload: { questions: [{ id: 'answer', question: 'Which file?' }] },
    });
    await tick();
    expect(runtimes).toHaveLength(2);
    const i = store.state.interactions[0];
    scheduler.respond(i.id, { text: 'file.txt' });
    await tick();
    expect(runtimes[0].responses).toHaveLength(0);
    runtimes[1].emit({ type: 'done', status: 'completed' });
    await tick();
    expect(runtimes[0].responses).toHaveLength(1);
    expect(store.state.interactions[0].state).toBe('answered');
  });
  it('keeps parents incomplete and stops cyclic structured handoffs', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', text: 'goal', createTask: true });
    await tick();
    runtimes[0].emit({
      type: 'interaction',
      requestId: 1,
      method: 'item/tool/call',
      payload: {
        tool: 'yibot_action',
        arguments: { action: 'handoff', text: 'subtask', targets: ['B', 'B'] },
      },
    });
    await tick();
    await assertAutomaticCollaboration(store, scheduler);
    expect(store.state.handoffs).toHaveLength(1);
    expect(runtimes).toHaveLength(2);
    runtimes[1].emit({
      type: 'interaction',
      requestId: 2,
      method: 'item/tool/call',
      payload: { tool: 'yibot_action', arguments: { action: 'handoff', text: 'cycle', targets: ['A'] } },
    });
    await tick();
    expect(store.state.handoffs).toHaveLength(1);
    expect(JSON.stringify(runtimes[1].responses.at(-1))).toContain('循环');
    runtimes[0].emit({ type: 'done', status: 'completed' });
    await tick();
    expect(store.state.tasks[0].status).toBe('waiting_children');
    expect(store.state.tasks[0].status).not.toBe('completed');
  });
  it('returns nested group results to their delegators, continues the same tasks and accepts the tree once', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', createTask: true, text: 'Play a round together' });
    await tick();
    action(runtimes[0], 'handoff', 'B takes a turn, then ask C', ['B']);
    await assertAutomaticCollaboration(store, scheduler);
    await tick();
    const rootId = store.state.tasks[0].id;
    expect(store.state.tasks[0].goal).toBe('Play a round together');
    action(runtimes[1], 'handoff', 'C takes a turn and reports', ['C']);
    await assertAutomaticCollaboration(store, scheduler);
    await tick();
    finishText(runtimes[0], 'Waiting for the other players');
    finishText(runtimes[1], 'B played 4, waiting for C');
    await tick();
    expect(store.state.tasks[0].status).toBe('waiting_children');
    action(runtimes[2], 'report_result', 'C passes, 17 cards remain');
    runtimes[2].emit({ type: 'done', status: 'completed' });
    await tick();
    expect(runtimes).toHaveLength(4);
    expect(runtimes[3].options.model).toBe('model-b');
    expect(runtimes[3].inputs[0].text).toContain('C passes, 17 cards remain');
    expect(store.state.runs[3].taskId).toBe(store.state.tasks[1].id);
    action(runtimes[3], 'report_result', 'Round ready: B played 4 and C passed');
    runtimes[3].emit({ type: 'done', status: 'completed' });
    await tick();
    expect(runtimes).toHaveLength(5);
    expect(runtimes[4].options.model).toBe('model-a');
    expect(store.state.runs[4].taskId).toBe(rootId);
    expect(runtimes[4].inputs[0].text).toContain('Round ready');
    action(runtimes[4], 'report_result', 'Game finished, A wins');
    runtimes[4].emit({ type: 'done', status: 'completed' });
    runtimes[4].emit({ type: 'done', status: 'completed' });
    await tick();
    expect(runtimes).toHaveLength(5);
    expect(store.state.tasks).toHaveLength(3);
    expect(store.state.tasks.every((t) => t.status === 'completed')).toBe(true);
    expect(store.state.tasks[0].result).toBe('Game finished, A wins');
    expect(store.state.deliveries.filter((d) => d.autoContinuation)).toHaveLength(2);
    expect(conversationActivity(store.state, 'group')).toBeUndefined();
    expect(scheduler.busy).toBe(false);
    expect(store.state.tasks.every((t) => t.status === 'completed')).toBe(true);
    expect(conversationActivity(store.state, 'group')).toBeUndefined();
  });

  it('waits for parallel children and the parent turn, then batches results exactly once', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', text: 'goal', createTask: true });
    await tick();
    action(runtimes[0], 'handoff', 'check two parts', ['B', 'C']);
    await assertAutomaticCollaboration(store, scheduler);
    await tick();
    finishText(runtimes[1], 'B checked');
    await tick();
    expect(runtimes).toHaveLength(3);
    finishText(runtimes[2], 'C checked');
    await tick();
    expect(runtimes).toHaveLength(3);
    finishText(runtimes[0], 'Waiting for results');
    await tick();
    expect(runtimes).toHaveLength(4);
    expect(store.state.deliveries.at(-1)?.childResultRuns).toHaveLength(2);
    expect(runtimes[3].inputs[0].text).toContain('B checked');
    expect(runtimes[3].inputs[0].text).toContain('C checked');
    finishText(runtimes[3], 'Both checked, final result');
    await tick();
    expect(store.state.tasks[0].result).toBe('Both checked, final result');
    expect(runtimes).toHaveLength(4);
  });

  it('supports repeated rounds without treating results as cyclic handoffs', async () => {
    const { store, scheduler, runtimes } = fixture();
    store.mutate((s) => {
      s.settings.concurrency = 1;
      s.agents[1].workspace = s.agents[0].workspace;
    });
    scheduler.send({ conversationId: 'group', text: 'multi-round goal', createTask: true });
    await tick();
    for (let round = 0; round < 3; round++) {
      action(runtimes[round * 2], 'handoff', `round ${round}`, ['B']);
      await assertAutomaticCollaboration(store, scheduler);
      finishText(runtimes[round * 2], 'waiting');
      await tick();
      expect(runtimes).toHaveLength(round * 2 + 2);
      finishText(runtimes[round * 2 + 1], `result ${round}`);
      await tick();
      expect(runtimes).toHaveLength(round * 2 + 3);
    }
    finishText(runtimes[6], 'All rounds finished');
    await tick();
    expect(store.state.tasks[0].status).toBe('completed');
    expect(store.state.deliveries.filter((d) => d.autoContinuation)).toHaveLength(3);
    expect(store.state.tasks).toHaveLength(4);
  });

  it('shows failed dependencies as blocked and never wakes a stopped task', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', text: 'goal', createTask: true });
    await tick();
    action(runtimes[0], 'handoff', 'dependent work', ['B']);
    await assertAutomaticCollaboration(store, scheduler);
    await tick();
    finishText(runtimes[0], 'Waiting');
    runtimes[1].emit({ type: 'done', status: 'failed', error: 'network failure' });
    await tick();
    expect(store.state.tasks[0].status).toBe('blocked');
    expect(conversationActivity(store.state, 'group')?.kind).toBe('blocked');
    expect(runtimes).toHaveLength(2);
    scheduler.retryTask(store.state.tasks[1].id, 'Retry read only');
    await tick();
    await scheduler.stop('group', undefined, store.state.tasks[0].id);
    finishText(runtimes[2], 'late result');
    await tick();
    expect(store.state.tasks[0].status).toBe('cancelled');
    expect(store.state.tasks[1].status).toBe('cancelled');
    expect(runtimes).toHaveLength(3);
    expect(store.state.deliveries.filter((d) => d.autoContinuation)).toHaveLength(0);
  });

  it('bounds result continuations and allows an explicit resume without replaying handled results', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', text: 'goal', createTask: true });
    await tick();
    action(runtimes[0], 'handoff', 'work', ['B']);
    await assertAutomaticCollaboration(store, scheduler);
    await tick();
    finishText(runtimes[0], 'waiting');
    await tick();
    store.mutate((s) => {
      for (let i = 0; i < MAX_RESULT_CONTINUATIONS; i++)
        s.deliveries.push({ ...s.deliveries[0], id: `past-${i}`, createdAt: 1, autoContinuation: true });
    });
    finishText(runtimes[1], 'child result');
    await tick();
    expect(store.state.tasks[0].status).toBe('blocked');
    expect(store.state.tasks[0].waitReason).toContain('50');
    expect(runtimes).toHaveLength(2);
    scheduler.retryTask(store.state.tasks[0].id, 'Use the saved result to finish');
    await tick();
    expect(runtimes[2].inputs[0].text).toContain('child result');
    finishText(runtimes[2], 'Final after explicit resume');
    await tick();
    expect(runtimes).toHaveLength(3);
    expect(store.state.tasks[0].status).toBe('completed');
  });

  it('repairs legacy waiting parents after restart without making new deliveries', async () => {
    const f = fixture();
    f.scheduler.send({ conversationId: 'group', text: 'old game', createTask: true });
    await tick();
    action(f.runtimes[0], 'handoff', 'old turn', ['B']);
    await assertAutomaticCollaboration(f.store, f.scheduler);
    await tick();
    action(f.runtimes[1], 'handoff', 'nested old turn', ['C']);
    await assertAutomaticCollaboration(f.store, f.scheduler);
    await tick();
    f.store.mutate((s) => {
      s.runs.forEach((r) => {
        r.status = 'completed';
      });
      s.tasks.forEach((t, i) => {
        t.status = i < 2 ? 'waiting_children' : 'review';
        t.result = `saved result ${i}`;
      });
    });
    const reopened = new Store(f.root);
    expect(reopened.state.tasks.every((t) => t.status === 'completed')).toBe(true);
    expect(reopened.state.deliveries).toHaveLength(3);
    expect(reopened.state.deliveries.every((d) => d.state === 'accepted')).toBe(true);
    expect(conversationActivity(reopened.state, 'group')).toBeUndefined();
    reopened.close();
  });

  it('marks paused result queues as pending attention and resumes without bypassing approval', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'group', text: 'goal', createTask: true });
    await tick();
    action(runtimes[0], 'handoff', 'work', ['B']);
    await assertAutomaticCollaboration(store, scheduler);
    await tick();
    finishText(runtimes[0], 'waiting');
    await tick();
    store.mutate((s) => {
      s.settings.concurrency = 0;
    });
    finishText(runtimes[1], 'B result');
    await tick();
    store.mutate((s) => {
      s.queues.push({ id: 'group:A', paused: true });
      s.settings.concurrency = 1;
      reconcileTaskStates(s);
    });
    scheduler.wake();
    await tick();
    expect(runtimes).toHaveLength(2);
    expect(store.state.tasks[0].status).toBe('blocked');
    expect(conversationActivity(store.state, 'group')?.kind).toBe('blocked');
    scheduler.resume('group', 'A', 'continue');
    await tick();
    expect(runtimes).toHaveLength(3);
    runtimes[2].emit({
      type: 'interaction',
      requestId: 999,
      method: 'item/tool/requestUserInput',
      payload: { questions: [{ id: 'answer', question: 'Which file?' }] },
    });
    await tick();
    expect(store.state.runs.at(-1)?.status).toBe('waiting_user');
    expect(conversationActivity(store.state, 'group')?.kind).toBe('reply');
    expect(runtimes[2].responses).toHaveLength(0);
  });

  it('does not label idle legacy task status as ongoing execution', () => {
    const { store } = fixture();
    store.mutate((s) => {
      s.tasks.push({
        id: 'idle',
        conversationId: 'group',
        sourceMessageId: 'none',
        agentId: 'A',
        goal: 'old game',
        status: 'waiting_children',
        plan: [],
        changes: [],
        rootId: 'idle',
        chain: ['A'],
        artifacts: [],
        createdAt: 1,
        updatedAt: 1,
        result: 'stopped here',
      });
    });
    expect(conversationActivity(store.state, 'group')?.kind).toBe('blocked');
    store.mutate(reconcileTaskStates);
    expect(store.state.tasks[0].status).toBe('completed');
  });

  it('recovers uncertain deliveries without replay and persists interrupted runs', async () => {
    const f = fixture();
    f.scheduler.send({ conversationId: 'direct', text: 'possible side effect' });
    await tick();
    f.store.mutate((s) => {
      s.deliveries[0].state = 'sending';
    });
    const reopened = new Store(f.root);
    expect(reopened.state.runs[0].status).toBe('interrupted');
    expect(reopened.state.deliveries[0].state).toBe('uncertain');
    expect(reopened.state.queues[0].paused).toBe(true);
    reopened.close();
  });
  it('does not retain paused empty queues after completed work, shutdown or restart', async () => {
    const f = fixture();
    f.scheduler.send({ conversationId: 'direct', text: 'finish this' });
    await tick();
    f.runtimes[0].emit({ type: 'done', status: 'completed' });
    await tick();
    await f.scheduler.stopAll();
    expect(f.store.state.queues).toEqual([]);
    // Also clean up empty flags written by previous app versions.
    f.store.mutate((s) => s.queues.push({ id: 'direct:A', paused: true, reason: 'old shutdown' }));
    const reopened = new Store(f.root);
    expect(reopened.state.queues).toEqual([]);
    expect(reopened.state.runs[0].status).toBe('completed');
    reopened.close();
    f.scheduler.enable();
    f.scheduler.send({ conversationId: 'direct', text: 'next conversation' });
    await tick();
    expect(f.runtimes).toHaveLength(2);
    expect(f.store.state.deliveries.at(-1)?.state).toBe('accepted');
  });
  it.each(['queued', 'failed'])(
    'preserves %s messages and their pause flags across shutdown and restart',
    async (state) => {
      const f = fixture();
      if (state === 'failed')
        f.store.mutate((s) => {
          s.agents[0].model = '';
        });
      f.scheduler.send({ conversationId: 'direct', text: 'pending configuration' });
      await f.scheduler.stopAll();
      const reopened = new Store(f.root);
      expect(reopened.state.deliveries[0].state).toBe(state);
      expect(reopened.state.queues).toHaveLength(1);
      expect(reopened.state.queues[0].paused).toBe(true);
      reopened.close();
    },
  );
  it('retains archived conversation records while rejecting new sends until restored', async () => {
    const f = fixture();
    f.scheduler.send({ conversationId: 'direct', text: 'preserved history' });
    await tick();
    f.store.mutate((s) => {
      s.conversations[0].archivedAt = Date.now();
    });
    expect(() => f.scheduler.send({ conversationId: 'direct', text: 'hidden' })).toThrow('归档');
    f.runtimes[0].emit({ type: 'textDone', itemId: 'result', text: 'background result' });
    f.runtimes[0].emit({ type: 'done', status: 'completed' });
    await tick();
    const reopened = new Store(f.root);
    expect(reopened.state.conversations[0].archivedAt).toBeGreaterThan(0);
    expect(reopened.state.messages.map((m) => m.text)).toEqual(['preserved history', 'background result']);
    reopened.close();
    f.store.mutate((s) => {
      s.conversations[0].archivedAt = undefined;
    });
    f.scheduler.send({ conversationId: 'direct', text: 'restored' });
    await tick();
    expect(f.runtimes).toHaveLength(2);
  });
  it('starts a fresh task after archiving even when old cancellation finishes later', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'direct', text: 'old task', createTask: true });
    await tick();
    scheduler.send({ conversationId: 'direct', text: 'old queued task', createTask: true });
    const fresh = store.mutate((s) => archiveAndNewConversation(s, 'direct'));
    await scheduler.stop('direct');
    scheduler.send({ conversationId: fresh.id, text: 'fresh task', createTask: true });
    await tick();
    expect(runtimes).toHaveLength(1); // shared workspace waits for old runtime to close
    runtimes[0].emit({ type: 'done', status: 'interrupted' });
    await tick();
    expect(runtimes).toHaveLength(2);
    expect(runtimes[1].options.threadId).toBeUndefined();
    expect(runtimes[1].inputs[0].text).not.toContain('old task');
    expect(store.state.queues.filter((q) => q.id.startsWith(fresh.id) && q.paused)).toEqual([]);
    expect(store.state.deliveries.find((d) => d.conversationId === fresh.id)?.state).toBe('accepted');
    finishText(runtimes[1], 'fresh task completed');
    await tick();
    expect(store.state.tasks.find((t) => t.conversationId === fresh.id)?.status).toBe('completed');
  });
  it('explains missing configuration on resume instead of silently re-pausing', async () => {
    const { store, scheduler } = fixture();
    store.mutate((s) => {
      s.agents[0].model = '';
    });
    scheduler.send({ conversationId: 'direct', text: 'not configured yet' });
    await tick();
    expect(() => scheduler.resume('direct', 'A', 'continue')).toThrow('通讯录选择模型');
    expect(store.state.deliveries[0].state).toBe('failed');
    scheduler.resume('direct', 'A', 'discard');
    expect(store.state.deliveries[0].state).toBe('discarded');
  });
  it('never publishes a failed database transaction to the UI state', () => {
    const { store } = fixture();
    expect(() =>
      store.mutate((s) => {
        s.agents.push({ ...s.agents[0], id: undefined as any });
        throw new Error('write failure');
      }),
    ).toThrow('write failure');
    expect(store.state.agents).toHaveLength(4);
  });
  it('retries a failed task only from an explicit resume point, retaining its identity', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'direct', text: 'task goal', createTask: true });
    await tick();
    const taskId = store.state.tasks[0].id;
    runtimes[0].emit({ type: 'done', status: 'failed', error: 'fixture interruption' });
    await tick();
    scheduler.retryTask(taskId, '检查已写文件后，从验证步骤继续');
    await tick();
    expect(store.state.tasks).toHaveLength(1);
    expect(store.state.runs[1].taskId).toBe(taskId);
    expect(runtimes[1].inputs[0].text).toContain('检查已写文件后');
  });
  it('expires interactive requests on cancellation without inventing a response', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'direct', text: 'work' });
    await tick();
    runtimes[0].emit({
      type: 'interaction',
      requestId: 12,
      method: 'item/tool/call',
      payload: { tool: 'yibot_action', arguments: { action: 'ask_user', text: '需要哪个文件？' } },
    });
    await tick();
    const interaction = store.state.interactions[0];
    expect(interaction.kind).toBe('questions');
    await scheduler.stop('direct');
    runtimes[0].emit({ type: 'done', status: 'interrupted' });
    await tick();
    expect(store.state.interactions[0].state).toBe('expired');
    expect(() => scheduler.respond(interaction.id, { text: '确认' })).toThrow('已结束');
    expect(runtimes[0].responses).toHaveLength(0);
  });
  it('persists an application plan through a validated structured runtime action', async () => {
    const { store, scheduler, runtimes } = fixture();
    scheduler.send({ conversationId: 'direct', text: 'goal', createTask: true });
    await tick();
    runtimes[0].emit({
      type: 'interaction',
      requestId: 10,
      method: 'item/tool/call',
      payload: {
        tool: 'yibot_action',
        arguments: {
          action: 'update_plan',
          text: '先执行后验证',
          plan: [
            { step: '生成文件', status: 'inProgress' },
            { step: '校验文件', status: 'pending' },
          ],
        },
      },
    });
    await tick();
    expect(store.state.tasks[0].plan).toHaveLength(2);
    expect(store.state.tasks[0].status).toBe('running');
    expect(store.state.tasks[0].changes[0].text).toBe('先执行后验证');
  });
});
