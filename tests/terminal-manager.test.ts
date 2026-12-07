import { expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, symlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/main/store';
import { TerminalManager } from '../src/main/terminal-manager';
import { LocalTools } from '../src/main/local-tools';
import type { WorkspacePreview, TerminalRecord } from '../src/shared/workbench';
vi.mock('electron', () => ({ shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') } }));

it('persists terminal records, isolates engines and rejects missing CLI, and escapes dropped paths literally', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-terminal-unit-')),
    workspace = join(root, "project's [folder]");
  mkdirSync(workspace);
  mkdirSync(join(workspace, 'nested'));
  writeFileSync(join(workspace, 'file.txt'), 'data');
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  tools.inspect = async () => ({ windows: true, powershell: 'powershell', codex: '', git: '', npm: '' });
  const manager = new TerminalManager(store, tools);
  const t = (await manager.call('terminal.save', {
    name: 'terminal',
    engine: 'codex',
    workspace,
  })) as TerminalRecord;
  await expect(manager.call('terminal.open', { id: t.id })).rejects.toThrow('npm');
  const claude = await manager.call('terminal.save', { name: 'Claude', engine: 'claudeCode', workspace }) as TerminalRecord;
  await expect(manager.call('terminal.open', { id: claude.id })).rejects.toThrow('Claude Code');
  await expect(manager.call('terminal.switch', { id: claude.id, mode: 'acp' })).rejects.toThrow('Claude Code');
  await expect(manager.call('terminal.switch', { id: claude.id, mode: 'terminal', engine: 'codex' })).rejects.toThrow();
  await expect(manager.call('terminal.save', { id: t.id, name: 'Claude', engine: 'claudeCode', workspace })).rejects.toThrow('更换工具');
  await expect(manager.call('terminal.save', { id: claude.id, name: 'Codex', engine: 'codex', workspace })).rejects.toThrow('更换工具');
  const tree = (await manager.call('terminal.tree', { id: t.id })) as any;
  expect(tree.entries.map((e: any) => e.name)).toEqual(['nested', 'file.txt']);
  const { shell } = await import('electron');
  await manager.call('terminal.reveal', { id: t.id, path: join(workspace, 'file.txt') });
  expect(shell.showItemInFolder).toHaveBeenCalledWith(join(workspace, 'file.txt'));
  await manager.call('terminal.reveal', { id: t.id });
  expect(shell.openPath).toHaveBeenCalledWith(workspace);
  await expect(manager.call('terminal.reveal', { id: t.id, path: root })).rejects.toThrow('工作区');
  await expect(
    manager.call('terminal.reveal', { id: t.id, path: join(workspace, 'missing.txt') }),
  ).rejects.toThrow('不存在');
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'external.txt'), 'outside');
  symlinkSync(outside, join(workspace, 'junction'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(
    manager.call('terminal.reveal', { id: t.id, path: join(workspace, 'junction', 'external.txt') }),
  ).rejects.toThrow('外部');
  await expect(manager.call('terminal.tree', { id: t.id, path: root })).rejects.toThrow('工作区');
  expect(await manager.call('terminal.paths', [workspace])).toBe(
    "'" + workspace.replaceAll("'", "''") + "' ",
  );
  await expect(manager.call('terminal.paths', [workspace + '\nWrite-Output x'])).rejects.toThrow();
  const extraArgs = `--model fixture --profile 'two words'`;
  await manager.call('terminal.save', { id: t.id, name: t.name, engine: 'codex', workspace, extraArgs });
  await manager.call('terminal.save', { id: t.id, name: 'renamed', engine: 'codex', workspace });
  await expect(
    manager.call('terminal.save', {
      id: t.id,
      name: t.name,
      engine: 'codex',
      workspace,
      extraArgs: 'bad\0command',
    }),
  ).rejects.toThrow();
  manager.dispose();
  store.close();
  const reopened = new Store(join(root, 'data'));
  expect(reopened.state.terminals[0].workspace).toBe(workspace);
  expect(reopened.state.terminals[0].extraArgs).toBe(extraArgs);
  const next = new TerminalManager(reopened, tools);
  await next.call('terminal.save', {
    id: t.id,
    name: t.name,
    engine: 'codex',
    workspace,
    extraArgs: '',
  });
  await expect(next.call('terminal.open', { id: t.id })).rejects.toThrow('npm');
  await next.call('terminal.delete', t.id);
  expect(existsSync(join(workspace, 'file.txt'))).toBe(true);
  next.dispose();
  reopened.close();
});
it('saves workspace text with its encoding and rejects stale, binary and out-of-workspace writes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-file-edit-'));
  const workspace = join(root, 'project');
  mkdirSync(workspace);
  const store = new Store(join(root, 'data'));
  const manager = new TerminalManager(store, new LocalTools());
  try {
    const { id } = await manager.call('terminal.save', { name: 'edit', workspace, engine: 'codex' }) as TerminalRecord;
    const path = join(workspace, 'example.txt');
    const preview = () => manager.call('terminal.file.preview', { id, path }) as Promise<WorkspacePreview>;
    const save = (content: string, revision: string, target = path) =>
      manager.call('terminal.file.save', { id, path: target, content, revision });
    for (const encoding of ['utf8', 'utf16le', 'utf16be'] as const) {
      const encode = (text: string) => {
        const bytes = Buffer.from('\uFEFF' + text, encoding === 'utf8' ? 'utf8' : 'utf16le');
        return encoding === 'utf16be' ? bytes.swap16() : bytes;
      };
      writeFileSync(path, encode('第一行\r\n第二行'));
      const original = await preview();
      expect(original.kind).toBe('text');
      if (original.kind !== 'text') throw new Error('expected editable text');
      await save('第一行\n修改', original.revision);
      expect(readFileSync(path)).toEqual(encode('第一行\r\n修改'));
      await expect(save('stale', original.revision)).rejects.toThrow('更改');
    }
    writeFileSync(path, '');
    const empty = await preview();
    if (empty.kind !== 'text') throw new Error('expected empty text file');
    const writes = await Promise.allSettled([save('one', empty.revision), save('two', empty.revision)]);
    expect(writes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(['one', 'two']).toContain(readFileSync(path, 'utf8'));
    expect(readdirSync(workspace)).toEqual(['example.txt']);
    writeFileSync(path, Buffer.from([0, 1, 2]));
    await expect(save('replacement', empty.revision)).rejects.toThrow('文本');
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'other.txt'), '');
    symlinkSync(outside, join(workspace, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(save('outside', empty.revision, join(workspace, 'link', 'other.txt'))).rejects.toThrow('工作区');
    expect(readFileSync(join(outside, 'other.txt'), 'utf8')).toBe('');
  } finally {
    await manager.dispose();
    store.close();
  }
});

it('migrates version 1 data with a backup and keeps existing records', () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-migrate2-'));
  const original = new Store(root);
  original.mutate((s) => {
    s.conversations.push({
      id: 'old',
      kind: 'group',
      name: 'existing',
      avatar: '',
      members: [],
      leaderId: '',
      createdAt: 1,
      updatedAt: 1,
      readSeq: 0,
    });
  });
  original.close();
  const db = new DatabaseSync(join(root, 'config', 'yispace.sqlite'));
  db.exec('DROP TABLE terminals; DROP TABLE repositories; PRAGMA user_version=1;');
  db.close();
  const upgraded = new Store(root);
  expect(upgraded.state.conversations[0].name).toBe('existing');
  expect(upgraded.state.terminals).toEqual([]);
  expect(upgraded.state.repositories).toEqual([]);
  expect(readdirSync(join(root, 'backups')).some((n) => n.startsWith('pre-migration-'))).toBe(true);
  upgraded.close();
});

it('persists empty projects, project and session order, and independently ordered open tabs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-projects-'));
  const data = join(root,'data');
  const firstDir = join(root,'first'), secondDir = join(root,'second');
  mkdirSync(firstDir); mkdirSync(secondDir);
  const store = new Store(data);
  const manager = new TerminalManager(store,new LocalTools());
  const create = (name: string, workspace: string) => manager.call('terminal.project.create', {name,workspace}) as Promise<{id:string}>;
  const first = await create('First',firstDir), second = await create('Second',secondDir);
  await expect(create('Duplicate',firstDir)).rejects.toThrow('已有项目');
  const session = () => manager.call('terminal.session.create', {projectId:first.id,mode:'terminal'}) as Promise<TerminalRecord>;
  const a=await session(), b=await session(), c=await session();
  await manager.call('terminal.project.reorder',{id:second.id,targetId:first.id});
  await manager.call('terminal.reorder',{id:c.id,targetId:a.id});
  await manager.call('terminal.tab',{action:'move',id:b.id,targetId:a.id});
  await manager.call('terminal.tab',{action:'close',id:c.id});
  await manager.dispose(); store.close();
  const reopened = new Store(data);
  try {
    expect(reopened.state.terminalProjects.slice().sort((a,b)=>a.listOrder!-b.listOrder!).map(p=>p.name)).toEqual(['Second','First']);
    expect(reopened.state.terminals.slice().sort((a,b)=>a.listOrder!-b.listOrder!).map(t=>t.id)).toEqual([c.id,a.id,b.id]);
    expect(reopened.state.settings.terminalTabs).toEqual({ids:[b.id,a.id],selected:a.id});
    expect(reopened.state.terminals.every(t=>t.projectId===first.id)).toBe(true);
  } finally { reopened.close(); }
});
