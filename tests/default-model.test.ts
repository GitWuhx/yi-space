import { expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/main/store';
import { seedPresetAgents } from '../src/main/preset-agents';

it('defaults new profiles to gpt-6.2-sol and upgrades only blank built-in model selections', () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-model-migration-'));
  let store = new Store(root);
  expect(store.state.provider.defaultModel).toBe('gpt-6.2-sol');
  expect(store.state.provider.hasKey).toBe(false);
  seedPresetAgents(store);
  store.mutate((s) => {
    s.provider.defaultModel = '';
    s.provider.models = ['custom-model'];
    s.agents[0].model = '';
    s.agents[0].modelPending = true;
    s.agents[1].model = 'custom-model';
  });
  store.close();
  store = new Store(root);
  expect(store.state.provider.defaultModel).toBe('gpt-6.2-sol');
  expect(store.state.provider.models).toEqual(['gpt-6.2-sol', 'custom-model']);
  expect(store.state.agents[0].model).toBe('gpt-6.2-sol');
  expect(store.state.agents[0].modelPending).toBe(false);
  expect(store.state.agents[1].model).toBe('custom-model');
  store.mutate((s) => {
    s.provider.defaultModel = 'selected-model';
  });
  store.close();
  store = new Store(root);
  expect(store.state.provider.defaultModel).toBe('selected-model');
  store.mutate((s) => {
    s.provider.name = '自定义供应商';
    s.provider.defaultModel = '';
  });
  store.close();
  store = new Store(root);
  expect(store.state.provider.defaultModel).toBe('');
  store.close();
});
