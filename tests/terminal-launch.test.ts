import { expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/main/store';
import { LocalTools } from '../src/main/local-tools';
import { TerminalManager } from '../src/main/terminal-manager';
import type { TerminalRecord } from '../src/shared/workbench';

const fixture = vi.hoisted(() => ({ scripts: [] as string[], kills: 0, output: (_data: string) => {} }));
vi.mock('node-pty', () => ({
  spawn: (_file: string, args: string[]) => {
    fixture.scripts.push(Buffer.from(args[args.length - 1], 'base64').toString('utf16le'));
    return {
      cols: 100,
      rows: 30,
      write() {},
      resize() {},
      onData(listener: (data: string) => void) { fixture.output = listener; },
      onExit() {},
      kill() {
        fixture.kills++;
      },
    };
  },
}));

it('starts with Codex, then restarts the saved session with the fixed flags even when legacy arguments exist', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-terminal-launch-'));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  tools.inspect = async () => ({
    windows: true,
    powershell: 'powershell',
    codex: 'C:\\fixture\\codex.cmd',
    git: '',
    npm: '',
  });
  const manager = new TerminalManager(store, tools);
  try {
    const record = (await manager.call('terminal.save', {
      name: 'fixture',
      engine: 'codex',
      workspace,
      extraArgs: '--model first --yolo --no-daemon --no-alt-screen',
    })) as TerminalRecord;
    await manager.call('terminal.open', { id: record.id });
    expect(fixture.scripts[0]).toContain("& 'C:\\fixture\\codex.cmd'");
    expect(fixture.scripts[0]).not.toContain("'resume'");
    expect(fixture.scripts[0]).not.toContain("'--model'");
    expect(fixture.scripts[0].match(/'--yolo'/g)).toHaveLength(1);
    expect(fixture.scripts[0].match(/'--no-daemon'/g)).toHaveLength(1);
    expect(fixture.scripts[0].match(/'--no-alt-screen'/g)).toHaveLength(1);
    store.mutate((s) => {
      s.terminals[0].sessionId = '00000000-0000-0000-0000-000000000001';
    });
    await manager.call('terminal.save', {
      id: record.id,
      name: 'fixture',
      engine: 'codex',
      workspace,
      extraArgs: `--model second --profile '$(Write-Output literal)' --yolo --no-daemon --no-alt-screen`,
    });
    expect(manager.states()[0].command).toBe('codex --yolo --no-daemon');
    await manager.call('terminal.restart', record.id);
    expect(fixture.kills).toBe(1);
    expect(fixture.scripts[1]).toContain("'resume' '00000000-0000-0000-0000-000000000001'");
    expect(fixture.scripts[1]).not.toContain('Write-Output literal');
    expect(fixture.scripts[1].match(/'--no-daemon'/g)).toHaveLength(1);
    expect(fixture.scripts[1].match(/'--no-alt-screen'/g)).toHaveLength(1);
    expect(manager.states()[0].command).toContain('codex resume');
    const restored = (await manager.call('terminal.save', {
      name: '首次恢复',
      engine: 'codex',
      workspace,
      sessionId: '00000000-0000-0000-0000-000000000002',
      extraArgs: '--yolo --no-daemon',
    })) as TerminalRecord;
    await manager.call('terminal.open', { id: restored.id });
    expect(fixture.scripts[2]).toContain("'resume' '00000000-0000-0000-0000-000000000002'");
    expect(fixture.scripts[2].match(/'resume'/g)).toHaveLength(1);
    expect(fixture.scripts[2].match(/'--no-daemon'/g)).toHaveLength(1);
    await manager.call('terminal.save', {
      id: restored.id,
      name: 'renamed',
      engine: 'codex',
      workspace,
      sessionId: undefined,
    });
    expect(store.state.terminals.find((t) => t.id === restored.id)?.sessionId).toBe(restored.sessionId);
    await expect(
      manager.call('terminal.save', { name: 'invalid', engine: 'codex', workspace, sessionId: 'id; evil' }),
    ).rejects.toThrow('会话 ID');
  } finally {
    manager.dispose();
    store.close();
  }
});

it('follows the live title across /new and refuses a thread owned by another Work record', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-terminal-title-'));
  const store = new Store(root);
  const tools = new LocalTools();
  tools.inspect = async () => ({ windows: true, powershell: 'powershell', codex: 'codex.cmd', git: '', npm: '' });
  const manager = new TerminalManager(store, tools);
  const first = 'a0000001-0000-4000-b000-000000000001';
  const next = 'a0000002-0000-4000-b000-000000000002';
  const other = 'a0000003-0000-4000-b000-000000000003';
  const save = (name: string, sessionId?: string) =>
    manager.call('terminal.save', { name, sessionId, engine: 'codex', workspace: root }) as Promise<TerminalRecord>;
  try {
    await save('原记录', other);
    await expect(save('重复', other.toUpperCase())).rejects.toThrow('原记录');
    const record = await save('当前记录', first);
    await manager.call('terminal.open', { id: record.id });
    const db = new DatabaseSync(join(root, 'terminal-state', record.id, 'state_5.sqlite'));
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, first_user_message TEXT)');
    for (const uuid of [first, next, other]) db.prepare('INSERT INTO threads VALUES (?, ?)').run(uuid, 'hello');
    db.close();
    const saved = () => store.state.terminals.find(t => t.id === record.id)!.sessionId;
    fixture.output('Example: codex resume ' + other + '\r\n');
    expect(saved()).toBe(first);
    fixture.output('\x1b]0;' + next.slice(0, 18));
    fixture.output(next.slice(18, 29) + '...\x07');
    expect(saved()).toBe(next);
    fixture.output('\x1b]0;' + other.slice(0, 29) + '...\x07');
    expect(manager.states().find(t => t.id === record.id)).toMatchObject({ status: 'exited', error: expect.stringContaining('原记录') });
    expect(saved()).toBe(next);
    expect(store.state.terminals.filter(t => t.sessionId === other)).toHaveLength(1);
  } finally {
    await manager.dispose();
    store.close();
  }
});
