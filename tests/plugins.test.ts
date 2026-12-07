import { expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Plugins } from '../src/main/plugins/manager';
import { Store } from '../src/main/store';
import { QQMail } from '../src/main/plugins/qq-mail';
import { defaultMailSettings } from '../src/shared/plugins';
import { TencentDocs } from '../src/main/plugins/tencent-docs';

it('gates builtins on verified configuration, isolates conversation selections and retains imported resources', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-plugins-'));
  const store = new Store(root);
  const mail = new QQMail(
    () => '',
    () => {},
  );
  vi.spyOn(mail, 'configure').mockResolvedValue({ ...defaultMailSettings, address: 'demo@qq.com' });
  vi.spyOn(mail, 'verify').mockResolvedValue(undefined);
  const docs = new TencentDocs(
    () => 'fixture',
    () => {},
  );
  vi.spyOn(docs, 'configure').mockResolvedValue(undefined);
  vi.spyOn(docs, 'verify').mockResolvedValue(undefined);
  const meet = {
    check: async () => ({ installed: true, detail: 'OK' }),
    install: vi.fn(async () => {}),
    verify: vi.fn(async () => {}),
    configure: async () => {},
    initAgent: vi.fn(),
    binary: () => 'test-meeting',
    config: 'test-config',
  };
  const ps = new Plugins(store, mail, docs, meet);
  try {
    store.mutate((s) => {
      for (const id of ['a', 'b'])
        s.conversations.push({
          id,
          name: id,
          kind: 'direct',
          avatar: '',
          members: [],
          leaderId: '',
          createdAt: 1,
          updatedAt: 1,
          readSeq: 0,
        });
    });
    for (const id of ['qq-mail', 'tmeet', 'tencent-docs']) {
      await expect(ps.call('plugin.toggle', { id, enabled: true })).rejects.toThrow();
      await ps.call('plugin.check', { id });
      await ps.call('plugin.configure', { id, token: 'fixture', account: {} });
      await ps.call('plugin.toggle', { id, enabled: true });
      await ps.call('plugin.select', { conversationId: 'a', id, selected: true });
    }
    const runtime = ps.runtime('a', 'agent', 'model');
    expect(runtime.instructions).toContain('IMAP');
    expect(runtime.pluginTools).toHaveLength(2);
    expect(runtime.meetingConfig).toBe('test-config');
    expect(ps.runtime('b', 'agent', 'model')).toEqual({
      instructions: '',
      pluginTools: [],
      meetingConfig: undefined,
    });
    await ps.call('plugin.toggle', { id: 'tencent-docs', enabled: false });
    await ps.call('plugin.toggle', { id: 'qq-mail', enabled: false });
    await expect(runtime.pluginTools[0].call('qq_mail_ListFolders', {})).rejects.toThrow('已更改');
    expect(store.state.conversations[0].pluginIds).toEqual(['tmeet']);
    meet.install.mockRejectedValueOnce(new Error('npm failed'));
    await expect(ps.call('plugin.install', { id: 'tmeet' })).rejects.toThrow('npm failed');
    expect(store.state.conversations[0].pluginIds).toEqual(['tmeet']);
    expect(store.state.plugins.find(p => p.id === 'tmeet')).toMatchObject({ enabled: true, connected: true, installed: true });
    await ps.call('plugin.install', { id: 'tmeet' });
    expect(meet.install).toHaveBeenCalledTimes(2);
    expect(store.state.conversations[0].pluginIds).toEqual(['tmeet']);
    const source = join(root, 'example');
    mkdirSync(source);
    writeFileSync(join(source, 'SKILL.md'), '---\nname: example\n---\nUse reference.txt');
    writeFileSync(join(source, 'reference.txt'), 'sample');
    const id = ps.importFolder(source);
    await ps.call('plugin.toggle', { id, enabled: true });
    await ps.call('plugin.select', { id, conversationId: 'b', selected: true });
    expect(ps.runtime('b', 'agent', 'model').instructions).toContain('example');
    await ps.call('plugin.configure', { id: 'tmeet' });
    await ps.call('plugin.select', { conversationId: 'a', id: 'tmeet', selected: true });
    await ps.call('plugin.autoStart', true);
    await ps.startup();
    expect(ps.runtime('a', 'agent', 'model').meetingConfig).toBe('test-config');
    await ps.call('plugin.autoStart', false);
    await ps.startup();
    expect(store.state.plugins.find((p) => p.id === 'tmeet')).toMatchObject({
      enabled: false,
      connected: false,
      configured: true,
    });
    expect(store.state.conversations[0].pluginIds).toEqual([]);
    expect(ps.runtime('b', 'agent', 'model').instructions).toContain('example');
    await ps.call('plugin.save', { id, name: 'renamed', body: 'Edited' });
    expect(await ps.call('plugin.read', { id })).toBe('Edited');
    expect(readFileSync(join(root, 'plugins', 'custom', id, 'reference.txt'), 'utf8')).toBe('sample');
    await ps.call('plugin.delete', { id });
    expect(store.state.conversations[1].pluginIds).toEqual([]);
    await expect(ps.call('plugin.read', { id: 'qq-mail' })).rejects.toThrow();
  } finally {
    store.close();
  }
});
