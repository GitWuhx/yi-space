import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { Store, id } from './store';
import { LocalTools, directory, runFile } from './local-tools';
import type { GitFile, GitRepository, GitStatus, WorkspaceBranches } from '../shared/workbench';

const ID = z.string().min(1).max(150);
const text = z
  .string()
  .trim()
  .min(1)
  .max(4000)
  .refine((s) => !/[\x00-\x1f\x7f]/.test(s));
export function parseGitStatus(output: string): GitFile[] {
  const tokens = output.split('\0');
  const files: GitFile[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const index = token[0],
      worktree = token[1],
      path = token.slice(3);
    const originalPath = /[RC]/.test(index + worktree) ? tokens[++i] : undefined;
    files.push({
      path,
      originalPath,
      index,
      worktree,
      conflict: ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(index + worktree),
    });
  }
  return files;
}
export class GitManager {
  private locks = new Set<string>();
  constructor(
    private store: Store,
    private tools: LocalTools,
  ) {}
  get busy() {
    return this.locks.size > 0;
  }
  private repository(value: unknown) {
    const key = ID.parse(value);
    const repo = this.store.state.repositories.find((r) => r.id === key);
    if (!repo) throw new Error('仓库记录不存在');
    directory(repo.path);
    return repo;
  }
  private async run(cwd: string, args: string[], allowFailure = false, network = false) {
    const tools = await this.tools.inspect();
    if (!tools.git) throw new Error('未找到 Git，请按环境引导安装 Git for Windows 后重新检测');
    // Stash uses internal magic pathspecs; limit literal matching to direct file operations.
    return runFile(
      tools.git,
      [
        '--no-pager',
        ...(['add', 'restore', 'rm', 'diff', 'show'].includes(args[0]) ? ['--literal-pathspecs'] : []),
        '-c',
        'core.quotepath=false',
        ...args,
      ],
      {
        cwd,
        allowFailure,
        timeout: network ? 120000 : 30000,
        env: { ...this.tools.env(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
      },
    );
  }
  private async root(path: string) {
    const cwd = directory(path);
    const result = await this.run(cwd, ['rev-parse', '--show-toplevel']);
    return directory(result.stdout.trim());
  }
  private add(path: string): GitRepository {
    const existing = this.store.state.repositories.find((r) => r.path.toLowerCase() === path.toLowerCase());
    if (existing) return existing;
    return this.store.mutate((s) => {
      const record = { id: id(), path, name: basename(path), createdAt: Date.now() };
      s.repositories.push(record);
      return record;
    });
  }
  private async lock<T>(key: string, fn: () => Promise<T>) {
    if (this.locks.has(key)) throw new Error('此仓库正在执行操作，请等待完成');
    this.locks.add(key);
    try {
      return await fn();
    } finally {
      this.locks.delete(key);
    }
  }
  async status(repo: GitRepository): Promise<GitStatus> {
    // Status fields are fetched as one coherent refresh; a failed command is surfaced instead of hiding data.
    const results = await Promise.all([
      this.run(repo.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
      this.run(repo.path, ['symbolic-ref', '--quiet', '--short', 'HEAD'], true),
      this.run(repo.path, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], true),
      this.run(repo.path, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'], true),
      this.run(repo.path, [
        'for-each-ref',
        '--format=%(refname:short)%00%(HEAD)%00%(upstream:short)%00%(refname)',
        'refs/heads',
        'refs/remotes',
      ]),
      this.run(repo.path, ['log', '-80', '--date=iso-strict', '--format=%H%x00%h%x00%an%x00%aI%x00%s'], true),
      this.run(repo.path, ['remote', '-v']),
      this.run(repo.path, ['stash', 'list', '--format=%gd%x00%gs']),
      this.run(repo.path, ['rev-parse', '--git-path', 'MERGE_HEAD']),
      this.run(repo.path, ['config', '--get', 'user.name'], true),
      this.run(repo.path, ['config', '--get', 'user.email'], true),
    ]);
    const [status, branch, upstream, counts, refs, log, remotes, stashes, merge, user, email] = results;
    const [ahead, behind] = counts.stdout.trim().split(/\s+/).map(Number);
    return {
      branch: branch.stdout.trim() || '分离 HEAD',
      upstream: upstream.stdout.trim(),
      ahead: ahead || 0,
      behind: behind || 0,
      files: parseGitStatus(status.stdout),
      branches: refs.stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [name, head, upstream, full] = line.trim().split('\0');
          return { name, current: head === '*', remote: full.startsWith('refs/remotes/'), upstream };
        })
        .filter((b) => !b.name.endsWith('/HEAD')),
      commits: log.stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [hash, short, author, date, subject] = line.split('\0');
          return { hash, short, author, date, subject };
        }),
      remotes: [
        ...new Map(
          remotes.stdout
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => {
              const [name, url] = line.split(/\s+/);
              return [name, { name, url }];
            }),
        ).values(),
      ],
      stashes: stashes.stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [ref, message] = line.split('\0');
          return { ref, message };
        }),
      merging: existsSync(resolve(repo.path, merge.stdout.trim())),
      user: { name: user.stdout.trim(), email: email.stdout.trim() },
    };
  }
  private async changedPaths(repo: GitRepository, paths: string[]) {
    const status = parseGitStatus(
      (await this.run(repo.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).stdout,
    );
    for (const p of paths)
      if (!status.some((f) => f.path === p || f.originalPath === p))
        throw new Error(`改动列表已变化，请刷新：${p}`);
    return status;
  }
  async call(method: string, raw: unknown): Promise<unknown> {
    if (method === 'git.workspaceBranches') {
      const path = text.parse(raw);
      if (!existsSync(path) || !(await this.tools.inspect()).git) return null;
      const result = await this.run(directory(path), ['rev-parse', '--show-toplevel'], true);
      if (result.code) return null;
      const root = directory(result.stdout.trim());
      const [head, refs, unmerged] = await Promise.all([
        this.run(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], true),
        this.run(root, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads']),
        this.run(root, ['ls-files', '--unmerged', '-z']),
      ]);
      return { root, branch: head.stdout.trim() || '分离 HEAD', branches: refs.stdout.trim().split(/\r?\n/).filter(Boolean), conflicted: !!unmerged.stdout } satisfies WorkspaceBranches;
    }
    if (method === 'git.add') return this.add(await this.root(text.parse(raw)));
    if (method === 'git.init') {
      const path = directory(text.parse(raw));
      return this.lock(path, async () => {
        const existing = await this.run(path, ['rev-parse', '--show-toplevel'], true);
        if (!existing.code) throw new Error('此目录已位于 Git 仓库中，请使用“打开仓库”');
        await this.run(path, ['init']);
        return this.add(await this.root(path));
      });
    }
    if (method === 'git.clone') {
      const p = z
        .object({
          url: text,
          parent: text,
          name: z
            .string()
            .trim()
            .min(1)
            .max(120)
            .refine((v) => !/[\\/:*?"<>|\x00-\x1f]/.test(v) && !['.', '..'].includes(v) && !/[. ]$/.test(v)),
        })
        .strict()
        .parse(raw);
      if (p.url.startsWith('-') || /^ext::/i.test(p.url)) throw new Error('不支持此远程地址');
      const parent = directory(p.parent),
        target = join(parent, p.name);
      if (existsSync(target)) throw new Error('克隆目标已经存在，请选择新的文件夹名称');
      return this.lock(target, async () => {
        await this.run(parent, ['clone', '--', p.url, target], false, true);
        return this.add(await this.root(target));
      });
    }
    if (method === 'git.remove') {
      const repo = this.repository(raw);
      if (this.locks.has(repo.path)) throw new Error('仓库正在执行操作');
      this.store.mutate((s) => {
        s.repositories = s.repositories.filter((r) => r.id !== repo.id);
      });
      return true;
    }
    if (method === 'git.status') return this.status(this.repository(raw));
    if (method === 'git.diff') {
      const p = z
        .object({
          id: ID,
          path: text.optional(),
          staged: z.boolean().default(false),
          commit: z
            .string()
            .regex(/^[0-9a-f]{40,64}$/)
            .optional(),
        })
        .strict()
        .parse(raw);
      const repo = this.repository(p.id);
      if (p.commit)
        return (
          await this.run(repo.path, [
            'show',
            '--no-color',
            '--no-ext-diff',
            '--no-textconv',
            '--format=fuller',
            '--stat',
            '--patch',
            p.commit,
            '--',
          ])
        ).stdout;
      if (!p.path) throw new Error('请选择需要查看的文件');
      const files = await this.changedPaths(repo, [p.path]);
      if (files.find((f) => f.path === p.path)?.index === '?') {
        const path = resolve(repo.path, p.path),
          actual = realpathSync(path),
          rel = relative(repo.path, actual);
        if (rel.startsWith('..') || isAbsolute(rel)) return '链接目标位于仓库外，不自动读取。';
        const stat = statSync(actual);
        if (!stat.isFile()) return '此项为目录或子模块。';
        if (stat.size > 1024 * 1024) return '文件超过 1 MB，请在编辑器中查看。';
        const data = readFileSync(actual);
        return data.includes(0) ? '二进制文件，无法预览文本差异。' : '未跟踪文件\n\n' + data.toString('utf8');
      }
      return (
        (
          await this.run(repo.path, [
            'diff',
            '--no-color',
            '--no-ext-diff',
            '--no-textconv',
            ...(p.staged ? ['--cached'] : []),
            '--',
            p.path,
          ])
        ).stdout || '没有可显示的文本差异（可能是二进制、文件属性或子模块变化）。'
      );
    }
    if (method !== 'git.action') throw new Error('未知 Git 操作');
    const p = z
      .object({
        id: ID,
        action: z.enum([
          'stage',
          'unstage',
          'discard',
          'commit',
          'fetch',
          'pull',
          'push',
          'branch.create',
          'branch.switch',
          'branch.delete',
          'merge',
          'merge.abort',
          'stash.save',
          'stash.apply',
          'stash.pop',
          'stash.drop',
          'remote.save',
          'remote.remove',
          'identity',
        ]),
        paths: z.array(text).max(10000).optional(),
        message: z.string().trim().max(16000).optional(),
        name: text.optional(),
        remote: text.optional(),
        url: text.optional(),
        email: text.optional(),
        confirmed: z.boolean().default(false),
      })
      .strict()
      .parse(raw);
    const repo = this.repository(p.id);
    return this.lock(repo.path, async () => {
      const run = (args: string[], network = false) => this.run(repo.path, args, false, network);
      const requireValue = (value: string | undefined, label: string) => {
        if (!value) throw new Error(`请填写${label}`);
        return value;
      };
      const ref = async (name: string | undefined) => {
        const n = requireValue(name, '分支名称');
        if (n.startsWith('-')) throw new Error('分支名称无效');
        await run(['check-ref-format', '--branch', n]);
        return n;
      };
      const confirm = () => {
        if (!p.confirmed) throw new Error('请先确认此操作');
      };
      let result: { stdout: string; stderr: string; code: number };
      if (['stage', 'unstage', 'discard'].includes(p.action)) {
        if (!p.paths?.length) throw new Error('请选择文件');
        const files = await this.changedPaths(repo, p.paths);
        if (p.action === 'stage') {
          const paths = [
            ...new Set(
              p.paths.flatMap((path) => {
                const f = files.find((f) => f.path === path);
                return f?.originalPath ? [path, f.originalPath] : [path];
              }),
            ),
          ];
          result = await run(['add', '-A', '--', ...paths]);
        } else if (p.action === 'unstage') {
          const head = await this.run(repo.path, ['rev-parse', '--verify', 'HEAD'], true);
          const paths = [
            ...new Set(
              p.paths.flatMap((path) => {
                const f = files.find((f) => f.path === path);
                return f?.originalPath ? [path, f.originalPath] : [path];
              }),
            ),
          ];
          result = head.code
            ? await run(['rm', '--cached', '--', ...paths])
            : await run(['restore', '--staged', '--', ...paths]);
        } else {
          confirm();
          if (p.paths.some((path) => files.find((f) => f.path === path)?.index === '?'))
            throw new Error('未跟踪文件不会自动删除，请在资源管理器处理');
          result = await run(['restore', '--worktree', '--', ...p.paths]);
        }
      } else
        switch (p.action) {
          case 'commit': {
            const staged = await this.run(repo.path, ['diff', '--cached', '--quiet'], true);
            if (staged.code === 0) throw new Error('没有已暂存的改动');
            result = await run(['commit', '-m', requireValue(p.message, '提交说明')]);
            break;
          }
          case 'fetch':
            result = await run(['fetch', '--all', '--prune'], true);
            break;
          case 'pull':
            result = await run(['pull', '--ff-only'], true);
            break;
          case 'push': {
            const state = await this.status(repo);
            if (state.upstream) result = await run(['push'], true);
            else {
              const remote = p.remote || state.remotes[0]?.name;
              if (!remote || !state.remotes.some((r) => r.name === remote))
                throw new Error('请先添加远程仓库');
              const branch = await ref(state.branch);
              result = await run(['push', '--set-upstream', remote, branch], true);
            }
            break;
          }
          case 'branch.create':
            result = await run(['switch', '-c', await ref(p.name)]);
            break;
          case 'branch.switch':
            if ((await run(['ls-files', '--unmerged', '-z'])).stdout) throw new Error('请先解决当前工作区的合并冲突，再切换分支');
            result = await run(['switch', '--', await ref(p.name)]);
            break;
          case 'branch.delete':
            confirm();
            result = await run(['branch', '-d', '--', await ref(p.name)]);
            break;
          case 'merge':
            result = await run(['merge', '--no-edit', '--', await ref(p.name)]);
            break;
          case 'merge.abort':
            confirm();
            result = await run(['merge', '--abort']);
            break;
          case 'stash.save':
            result = await run(['stash', 'push', '-u', '-m', p.message || 'YiSpace 暂存工作区']);
            break;
          case 'stash.apply':
          case 'stash.pop':
          case 'stash.drop': {
            const name = requireValue(p.name, '暂存记录');
            if (!/^stash@\{\d+\}$/.test(name)) throw new Error('暂存记录无效');
            if (p.action === 'stash.drop') confirm();
            result = await run(['stash', p.action.split('.')[1], name]);
            break;
          }
          case 'remote.save': {
            const name = requireValue(p.name, '远程名称'),
              url = requireValue(p.url, '远程地址');
            if (!/^[\w.-]+$/.test(name) || name.startsWith('-') || url.startsWith('-') || /^ext::/i.test(url))
              throw new Error('远程名称或地址无效');
            const names = (await run(['remote'])).stdout.trim().split('\n');
            result = await run(['remote', names.includes(name) ? 'set-url' : 'add', name, url]);
            break;
          }
          case 'remote.remove':
            confirm();
            result = await run(['remote', 'remove', requireValue(p.name, '远程名称')]);
            break;
          case 'identity':
            await run(['config', '--local', 'user.name', requireValue(p.name, '提交者名称')]);
            result = await run(['config', '--local', 'user.email', requireValue(p.email, '提交者邮箱')]);
            break;
          default:
            throw new Error('未知操作');
        }
      return (result.stdout + result.stderr).trim() || '操作完成';
    });
  }
}
