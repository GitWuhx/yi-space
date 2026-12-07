import { expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/main/store';
import { LocalTools, runFile } from '../src/main/local-tools';
import { GitManager, parseGitStatus } from '../src/main/git-manager';
import type { GitRepository, GitStatus } from '../src/shared/workbench';

it('hides unavailable workspace branches and preserves files when a branch switch would conflict', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-branch-check-'));
  const repoPath = join(root, 'repo');
  mkdirSync(repoPath);
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  const manager = new GitManager(store, tools);
  try {
    const environment = await tools.inspect();
    vi.spyOn(tools, 'inspect').mockResolvedValueOnce({ ...environment, git: '' });
    expect(await manager.call('git.workspaceBranches', repoPath)).toBeNull();
    expect(await manager.call('git.workspaceBranches', repoPath)).toBeNull();
    const repo = (await manager.call('git.init', repoPath)) as GitRepository;
    const git = (...args: string[]) => runFile(environment.git, ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { cwd: repoPath });
    const path = join(repoPath, 'draft.txt');
    writeFileSync(path, 'base');
    await git('add', '--', 'draft.txt');
    await git('commit', '-m', 'base');
    const original = (await git('branch', '--show-current')).stdout.trim();
    await git('switch', '-c', 'feature');
    writeFileSync(path, 'feature');
    await git('commit', '-am', 'feature');
    await git('switch', original);
    writeFileSync(path, 'local');
    const changeBranch = () => manager.call('git.action', { id: repo.id, action: 'branch.switch', name: 'feature' });
    await expect(changeBranch()).rejects.toThrow();
    expect(readFileSync(path, 'utf8')).toBe('local');
    await git('commit', '-am', 'local');
    await expect(git('merge', 'feature')).rejects.toThrow();
    expect(await manager.call('git.workspaceBranches', repoPath)).toMatchObject({ branch: original, conflicted: true });
    await expect(changeBranch()).rejects.toThrow('合并冲突');
  } finally { store.close(); }
});

it('parses NUL-delimited filenames, rename origins and conflicts without splitting paths', () => {
  expect(parseGitStatus('R  新 名.txt\0旧 名.txt\0?? [literal].txt\0UU 冲突.txt\0')).toEqual([
    { path: '新 名.txt', originalPath: '旧 名.txt', index: 'R', worktree: ' ', conflict: false },
    { path: '[literal].txt', originalPath: undefined, index: '?', worktree: '?', conflict: false },
    { path: '冲突.txt', originalPath: undefined, index: 'U', worktree: 'U', conflict: true },
  ]);
});
it('real Git repository lifecycle, literal paths, branch, stash, clone and local remote synchronization', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace git '));
  const repoPath = join(root, '项目 空格');
  mkdirSync(repoPath);
  const store = new Store(join(root, 'data'));
  const tools = new LocalTools();
  const manager = new GitManager(store, tools);
  try {
    const repo = (await manager.call('git.init', repoPath)) as GitRepository;
    const action = (action: string, values: Record<string, unknown> = {}) =>
      manager.call('git.action', { id: repo.id, action, ...values });
    const status = () => manager.call('git.status', repo.id) as Promise<GitStatus>;
    await action('identity', { name: 'Fixture User', email: 'fixture@example.invalid' });
    writeFileSync(join(repoPath, '[literal] 中文.txt'), 'first\n');
    writeFileSync(join(repoPath, 'l 中文.txt'), 'must remain untracked\n');
    await action('stage', { paths: ['[literal] 中文.txt'] });
    expect((await status()).files.find((f) => f.path === 'l 中文.txt')?.index).toBe('?');
    await action('unstage', { paths: ['[literal] 中文.txt'] });
    expect(existsSync(join(repoPath, '[literal] 中文.txt'))).toBe(true);
    await action('stage', { paths: ['[literal] 中文.txt'] });
    await action('commit', { message: 'Initial fixture' });
    const base = (await status()).branch;
    writeFileSync(join(repoPath, '[literal] 中文.txt'), 'second\n');
    expect(await manager.call('git.diff', { id: repo.id, path: '[literal] 中文.txt' })).toContain('+second');
    await expect(action('discard', { paths: ['[literal] 中文.txt'] })).rejects.toThrow('确认');
    await action('discard', { paths: ['[literal] 中文.txt'], confirmed: true });
    expect(readFileSync(join(repoPath, '[literal] 中文.txt'), 'utf8').replaceAll('\r\n', '\n')).toBe(
      'first\n',
    );
    await expect(action('stage', { paths: ['../outside.txt'] })).rejects.toThrow();
    await action('branch.create', { name: 'feature/test' });
    expect((await status()).branch).toBe('feature/test');
    renameSync(join(repoPath, '[literal] 中文.txt'), join(repoPath, 'renamed.txt'));
    await action('stage', { paths: ['[literal] 中文.txt', 'renamed.txt'] });
    expect((await status()).files.some((f) => f.originalPath === '[literal] 中文.txt')).toBe(true);
    await action('unstage', { paths: ['renamed.txt'] });
    await action('stage', { paths: ['[literal] 中文.txt', 'renamed.txt'] });
    await action('commit', { message: 'Rename fixture' });
    await action('branch.switch', { name: base });
    await action('merge', { name: 'feature/test' });
    await action('branch.delete', { name: 'feature/test', confirmed: true });
    await action('stash.save', { message: 'save untracked' });
    expect((await status()).stashes).toHaveLength(1);
    expect(existsSync(join(repoPath, 'l 中文.txt'))).toBe(false);
    await action('stash.pop', { name: 'stash@{0}' });
    expect(existsSync(join(repoPath, 'l 中文.txt'))).toBe(true);
    const bare = join(root, 'remote.git');
    mkdirSync(bare);
    await runFile((await tools.inspect()).git, ['init', '--bare', bare]);
    await action('remote.save', { name: 'origin', url: bare });
    await action('push');
    await action('fetch');
    await action('pull');
    const clone = (await manager.call('git.clone', {
      url: bare,
      parent: root,
      name: 'clone',
    })) as GitRepository;
    expect(existsSync(join(clone.path, 'renamed.txt'))).toBe(true);
    await action('remote.remove', { name: 'origin', confirmed: true });
    expect((await status()).remotes).toHaveLength(0);
    await manager.call('git.remove', clone.id);
    expect(existsSync(join(clone.path, '.git'))).toBe(true);
    store.close();
    const reopened = new Store(join(root, 'data'));
    expect(reopened.state.repositories).toHaveLength(1);
    reopened.close();
  } catch (e) {
    store.close();
    throw e;
  }
}, 60000);
