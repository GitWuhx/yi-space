import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/main/store';
import { seedPresetAgents } from '../src/main/preset-agents';
import { missingMentions } from '../src/shared/mentions';
import { highlightCode } from '../src/renderer/code-highlight';
import { legacyAgentPresets, legacyCompanionV2 } from '../src/main/legacy-presets';
import { agentPresets } from '../src/shared/presets';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
it('seeds each role once, preserves existing contacts and does not revive deleted presets', () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-presets-'));
  roots.push(root);
  let store = new Store(root);
  store.mutate((s) => {
    s.agents.push({
      id: 'existing',
      name: '老板',
      personality: 'custom',
      deleted: false,
      avatar: 'custom',
    } as any);
  });
  seedPresetAgents(store);
  expect(store.state.agents).toHaveLength(7);
  expect(store.state.agents.find((a) => a.id === 'existing')?.personality).toBe('custom');
  expect(
    store.state.agents
      .filter((a) => a.presetId)
      .every((a) => a.model === 'gpt-6.2-sol' && !a.modelPending && a.permissionMode === 'full'),
  ).toBe(true);
  const presetId = store.state.agents.find((a) => a.presetId)!.id;
  store.mutate((s) => {
    s.agents.find((a) => a.id === presetId)!.deleted = true;
  });
  store.close();
  store = new Store(root);
  seedPresetAgents(store);
  expect(store.state.agents).toHaveLength(7);
  expect(store.state.agents.find((a) => a.id === presetId)?.deleted).toBe(true);
  store.close();
});
it('hides only badges already mentioned in prose, preserving distinct names and code', () => {
  const name = (id: string) => ({ user: '我', a: '产品经理', b: '产品经理助理', c: 'A+B' })[id] ?? id;
  expect(missingMentions('@我 已完成', ['user'], name)).toEqual([]);
  expect(missingMentions('**@我**，请确认', ['user'], name)).toEqual([]);
  expect(missingMentions('@产品经理助理 已收到', ['a', 'b'], name)).toEqual(['a']);
  expect(missingMentions('```text\n@我\n```', ['user'], name)).toEqual(['user']);
  expect(missingMentions('@A+B: done', ['c'], name)).toEqual([]);
});
it('upgrades untouched preset fields without overwriting customizations or recreating deleted contacts', () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-presets-upgrade-'));
  roots.push(root);
  const store = new Store(root);
  store.mutate((s) => {
    s.settings.presetAgentsVersion = 1;
    s.agents = legacyAgentPresets
      .filter((p) => ['engineer', 'design', 'boss'].includes(p.id))
      .map((p) => ({
        ...p,
        presetId: p.id,
        avatar: `builtin:${p.id}`,
        revision: 3,
        personality: p.id === 'engineer' ? '我自己的工程师设定' : p.personality,
        deleted: p.id === 'boss',
      })) as any;
    s.conversations.push({ id: 'direct', kind: 'direct', name: 'ui设计师', members: ['design'] } as any);
  });
  seedPresetAgents(store);
  expect(store.state.agents).toHaveLength(4);
  expect(store.state.agents.find((a) => a.id === 'engineer')?.personality).toBe('我自己的工程师设定');
  expect(store.state.agents.find((a) => a.id === 'design')?.personality).toBe(
    agentPresets.find((p) => p.id === 'design')?.personality,
  );
  expect(store.state.conversations[0].name).toBe('UIUX设计师');
  expect(store.state.agents.find((a) => a.id === 'boss')?.deleted).toBe(true);
  expect(store.state.settings.userProfile).toEqual({ name: '我', avatar: 'builtin:logo', description: '' });
  seedPresetAgents(store);
  expect(store.state.agents).toHaveLength(4);
  store.close();
});
it('highlights code safely, with plain-text fallback for unsupported languages', () => {
  const html = highlightCode('const text = "<script>alert(1)</script>";', 'js')!;
  expect(html).toContain('hljs-keyword');
  expect(html).not.toContain('<script>');
  expect(html).toContain('&lt;script&gt;');
  expect(highlightCode('echo hi', 'unknown-language')).toBeUndefined();
  expect(highlightCode('x'.repeat(100001), 'js')).toBeUndefined();
});

it.each([1, 2])(
  'upgrades the companion from preset v%s while preserving custom fields and deleted roles',
  (version) => {
    const root = mkdtempSync(join(tmpdir(), 'yispace-companion-upgrade-'));
    roots.push(root);
    let store = new Store(root);
    const previous =
      version === 1 ? legacyAgentPresets.find((p) => p.id === 'companion')! : legacyCompanionV2;
    const current = agentPresets.find((p) => p.id === 'companion')!;
    store.mutate((s) => {
      s.settings.presetAgentsVersion = version;
      s.agents = [
        {
          ...previous,
          model: 'configured-model',
          id: 'default',
          presetId: 'companion',
          avatar: 'builtin:companion',
          revision: 4,
          deleted: false,
        },
        {
          ...previous,
          id: 'custom',
          presetId: 'companion',
          name: '我的伙伴',
          description: '自定义简介',
          personality: '我的设定',
          avatar: 'data:image/png;base64,custom',
          permissionMode: 'full',
          revision: 4,
          deleted: false,
        },
        {
          ...previous,
          id: 'deleted',
          presetId: 'companion',
          avatar: 'builtin:companion',
          revision: 4,
          deleted: true,
        },
        { id: 'finance', presetId: 'finance', name: '二十年老财务', deleted: true },
      ] as any;
      s.conversations = [
        { id: 'direct', kind: 'direct', name: previous.name, members: ['default'] },
        { id: 'custom-title', kind: 'direct', name: '日常闲聊', members: ['default'] },
        { id: 'group', kind: 'group', name: previous.name, members: ['default', 'custom'] },
      ] as any;
    });
    seedPresetAgents(store);
    expect(store.state.settings.presetAgentsVersion).toBe(4);
    expect(store.state.agents).toHaveLength(4);
    expect(store.state.agents[0]).toMatchObject({
      name: current.name,
      description: current.description,
      personality: current.personality,
      revision: 5,
      avatar: 'builtin:companion',
    });
    expect(store.state.agents[1]).toMatchObject({
      name: '我的伙伴',
      description: '自定义简介',
      personality: '我的设定',
      avatar: 'data:image/png;base64,custom',
      permissionMode: 'full',
      revision: 4,
    });
    expect(store.state.agents[2]).toMatchObject({ name: previous.name, deleted: true, revision: 4 });
    expect(store.state.agents[3].deleted).toBe(true);
    expect(store.state.conversations.map((c) => c.name)).toEqual([current.name, '日常闲聊', previous.name]);
    store.close();
    store = new Store(root);
    seedPresetAgents(store);
    expect(store.state.agents).toHaveLength(4);
    expect(store.state.agents[0].revision).toBe(6);
    store.close();
  },
);
