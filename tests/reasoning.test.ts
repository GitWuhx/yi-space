import { expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/main/store';
import { seedPresetAgents } from '../src/main/preset-agents';
import { CodexRuntime } from '../src/main/runtime/codex-runtime';
import { reasoningEfforts } from '../src/shared/reasoning';

it('initializes and migrates contacts to medium without replacing explicit choices', () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-reasoning-default-'));
  let store = new Store(root);
  seedPresetAgents(store);
  expect(store.state.agents.every((a) => a.reasoningEffort === 'medium')).toBe(true);
  store.mutate((s) => {
    delete s.agents[0].reasoningEffort;
    s.agents[1].reasoningEffort = 'max';
    s.agents[2].reasoningEffort = 'default';
  });
  store.close();
  store = new Store(root);
  expect(store.state.agents[0].reasoningEffort).toBe('medium');
  expect(store.state.agents[1].reasoningEffort).toBe('max');
  expect(store.state.agents[2].reasoningEffort).toBe('default');
  store.close();
});

it.each([undefined, ...reasoningEfforts])(
  'sends %s effort through turn/start for new and resumed threads',
  async (effort) => {
    for (const threadId of [undefined, 'existing-thread']) {
      const runtime = new CodexRuntime({
        executable: 'unused',
        home: 'unused',
        cwd: 'unused',
        model: 'gpt-6.1-sol',
        baseUrl: 'http://127.0.0.1:9',
        apiKey: '',
        instructions: '',
        reasoningEffort: effort,
        threadId,
      });
      vi.spyOn(runtime, 'initialize').mockResolvedValue();
      const request = vi
        .spyOn(runtime, 'request')
        .mockImplementation(async (method) =>
          method === 'turn/start' ? { turn: { id: 'turn' } } : { thread: { id: threadId ?? 'fresh-thread' } },
        );
      await runtime.start({ text: 'request', images: [], clientId: 'input' });
      expect(request.mock.calls[0][0]).toBe(threadId ? 'thread/resume' : 'thread/start');
      const turn = request.mock.calls.find(([method]) => method === 'turn/start')![1] as any;
      if (effort === 'default') expect(turn).not.toHaveProperty('effort');
      else expect(turn.effort).toBe(effort ?? 'medium');
    }
  },
);
