import { expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, addMessage, newTask, pauseQueue } from '../src/main/store';
import { seedPresetAgents } from '../src/main/preset-agents';
import { repairModelReadiness } from '../src/main/model-readiness';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'yispace-model-ready-'));
  const store = new Store(root);
  seedPresetAgents(store);
  store.mutate((s) => {
    const agent = s.agents[0];
    agent.modelPending = true;
    const c = {
      id: 'fresh',
      kind: 'group' as const,
      name: '新群',
      avatar: '',
      members: [agent.id],
      leaderId: agent.id,
      createdAt: 1,
      updatedAt: 1,
      readSeq: 0,
    };
    s.conversations.push(c);
    const message = addMessage(s, {
      conversationId: c.id,
      sender: 'user',
      senderId: 'user',
      senderName: '我',
      avatar: '',
      text: '新任务',
      kind: 'task',
      attachments: [],
      mentions: [],
    });
    const task = newTask(s, c, message, agent.id);
    s.deliveries.push({
      id: 'd',
      conversationId: c.id,
      agentId: agent.id,
      messageId: message.id,
      seq: message.seq,
      taskId: task.id,
      state: 'failed',
      independent: true,
      createdAt: 2,
    });
    pauseQueue(s, c.id, agent.id, '联系人或模型不可用');
  });
  return { root, store };
}

it('repairs the exact never-started archived/new-session model block across restart', () => {
  const f = fixture();
  const taskId = f.store.state.tasks[0].id;
  f.store.close();
  const reopened = new Store(f.root);
  try {
    expect(reopened.state.agents[0]).toMatchObject({ model: 'gpt-6.2-sol', modelPending: false });
    expect(reopened.state.deliveries[0]).toMatchObject({ state: 'queued', taskId });
    expect(reopened.state.queues[0].paused).toBe(false);
    expect(reopened.state.tasks[0].status).toBe('pending');
    expect(reopened.state.runs).toHaveLength(0);
    expect(reopened.state.messages).toHaveLength(1);
  } finally {
    reopened.close();
  }
});

it.each(['stopped', 'uncertain', 'started', 'archived', 'cancelled', 'missing-model'])(
  'does not auto-replay %s work while repairing model flags',
  (scenario) => {
    const { store } = fixture();
    try {
      store.mutate((s) => {
        if (scenario === 'stopped') s.queues[0].reason = '用户停止：未处理消息保留，自动投递已暂停';
        if (scenario === 'uncertain') s.deliveries[0].state = 'uncertain';
        if (scenario === 'started')
          s.runs.push({ id: 'old-run', conversationId: 'fresh', status: 'failed' } as any);
        if (scenario === 'archived') s.conversations[0].archivedAt = 3;
        if (scenario === 'cancelled') s.tasks[0].status = 'cancelled';
        if (scenario === 'missing-model') {
          s.agents[0].model = '';
          s.agents[0].presetId = undefined;
        }
        expect(repairModelReadiness(s).size).toBe(0);
      });
      expect(store.state.queues[0].paused).toBe(true);
      expect(store.state.deliveries[0].state).toBe(scenario === 'uncertain' ? 'uncertain' : 'failed');
    } finally {
      store.close();
    }
  },
);
