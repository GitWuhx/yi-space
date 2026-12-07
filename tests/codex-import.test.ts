import { it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join, basename } from 'node:path';
import { Store } from '../src/main/store';
import { Scheduler } from '../src/main/scheduler';
import { CodexImport } from '../src/main/codex-import';
import { codexExecutable, codexSessionFixture, waitUntil } from './fixtures/codex-session';

it('imports complete paginated ancestry and legacy history independently, resumes after restart without replay, and deduplicates', async () => {
  const f = await codexSessionFixture(23);
  const data = join(f.root, 'data');
  let store = new Store(data);
  let scheduler = new Scheduler(store, codexExecutable, () => 'fixture-only');
  let importer = new CodexImport(store, codexExecutable, { CODEX_HOME: f.home }, (c, a, s) =>
    scheduler.fingerprint(c, a, s),
  );
  const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const before = [f.parent.path, f.fork.path, f.legacy.path].map(hash);
  try {
    store.mutate((s) => {
      s.settings.onboarded = true;
      s.provider.hasKey = true;
      s.provider.baseUrl = f.baseUrl;
      s.provider.defaultModel = 'fixture';
      s.agents.push({
        id: 'agent',
        name: '测试工程师',
        avatar: 'builtin:engineer',
        description: '',
        personality: '',
        model: 'fixture',
        workspace: join(f.root, 'unrelated'),
        memoryEnabled: true,
        revision: 1,
        modelPending: false,
        deleted: false,
        createdAt: 1,
      });
    });
    const list = await importer.list();
    expect(list.total).toBe(3);
    const source = list.sessions.find((s) => s.id === f.fork.id)!;
    const requestsBefore = f.requests.length;
    const preview = await importer.preview(source.key);
    expect(preview.messageCount).toBe(48);
    expect(preview.messages).toHaveLength(20);
    expect(preview.toolCount).toBeGreaterThan(0);
    const c = await importer.import(source.key, 'agent');
    expect(c.workspace).toBe(f.workspace);
    expect(store.state.agents[0].workspace).not.toBe(f.workspace);
    expect(
      store.state.messages.filter((m) => m.conversationId === c.id && m.sender !== 'system'),
    ).toHaveLength(48);
    expect(store.state.traces.some((t) => t.imported && t.title === 'commandExecution')).toBe(true);
    expect(store.state.deliveries).toHaveLength(0);
    expect(store.state.queues).toHaveLength(0);
    expect(f.requests).toHaveLength(requestsBefore);
    expect([f.parent.path, f.fork.path, f.legacy.path].map(hash)).toEqual(before);
    const mapping = store.state.mappings[0];
    expect(mapping.threadId).not.toBe(source.id);
    expect((await importer.import(source.key, 'agent')).id).toBe(c.id);
    expect(store.state.conversations).toHaveLength(1);
    store.mutate((s) => (s.conversations[0].archivedAt = 1));
    expect((await importer.list()).sessions.find((s) => s.key === source.key)?.importedArchived).toBe(true);
    expect((await importer.import(source.key, 'agent')).archivedAt).toBeUndefined();
    importer.dispose();
    scheduler.dispose();
    store.close();
    store = new Store(data);
    scheduler = new Scheduler(store, codexExecutable, () => 'fixture-only');
    importer = new CodexImport(store, codexExecutable, { CODEX_HOME: f.home }, (c, a, s) =>
      scheduler.fingerprint(c, a, s),
    );
    store.mutate((s) => {
      s.agents[0].revision++;
      s.provider.revision++;
    });
    scheduler.send({ conversationId: c.id, text: '继续测试，请回忆最初口令', clientId: 'new-message' });
    await waitUntil(
      () =>
        store.state.deliveries.some((d) => d.messageId === 'new-message' && d.state === 'accepted') &&
        !scheduler.busy,
    );
    const last = f.requests.at(-1),
      serialized = JSON.stringify(last.input);
    expect(serialized).toContain('ORANGE-421');
    expect(serialized.match(/ORANGE-421/g)).toHaveLength(1);
    expect(last.tools.some((t: any) => t.name === 'yibot_action')).toBe(true);
    expect(last.tools.some((t: any) => t.name === 'old_host_tool')).toBe(false);
    expect(store.state.mappings[0].threadId).toBe(mapping.threadId);
    expect([f.parent.path, f.fork.path, f.legacy.path].map(hash)).toEqual(before);
    const archived = join(f.home, 'archived_sessions');
    mkdirSync(archived);
    renameSync(f.legacy.path, join(archived, basename(f.legacy.path)));
    const legacy = (await importer.list('旧版', 0, true)).sessions[0];
    expect(legacy.archived).toBe(true);
    expect((await importer.preview(legacy.key)).messages.some((m) => m.text.includes('LEGACY-123'))).toBe(
      true,
    );
    const legacyImported = await importer.import(legacy.key, 'agent');
    expect(legacyImported.id).not.toBe(c.id);
    expect(
      store.state.messages.some(
        (m) => m.conversationId === legacyImported.id && m.text.includes('LEGACY-123'),
      ),
    ).toBe(true);
    // A corrupt or unsupported file is reported and cannot be addressed by a raw path.
    writeFileSync(join(f.home, 'sessions', 'rollout-corrupt.jsonl'), 'not-json\n');
    const corrupt = await importer.list('', 0, true);
    expect(corrupt.notice).toContain('跳过');
    await expect(importer.preview('../outside')).rejects.toThrow('会话列表已变化');
  } finally {
    importer.dispose();
    scheduler.dispose();
    store.close();
    await f.close();
  }
}, 90000);

it('rejects a missing ancestor without committing a partial conversation', async () => {
  const f = await codexSessionFixture(1);
  const store = new Store(join(f.root, 'data'));
  const importer = new CodexImport(store, codexExecutable, { CODEX_HOME: f.home }, () => 'fixture');
  try {
    renameSync(f.parent.path, f.parent.path + '.hidden');
    const source = (await importer.list()).sessions.find((s) => s.id === f.fork.id)!;
    await expect(importer.preview(source.key)).rejects.toThrow('原始分支记录缺失');
    expect(store.state.conversations).toHaveLength(0);
  } finally {
    importer.dispose();
    store.close();
    await f.close();
  }
}, 45000);
