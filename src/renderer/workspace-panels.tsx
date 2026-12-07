import { useEffect, useState, useRef } from 'react';
import {
  History,
  GitBranch,
  GitCommitHorizontal,
  Plus,
  Minus,
  ArrowDownToLine,
  ArrowUpFromLine,
  RefreshCw,
  MessageSquare,
  Search,
} from 'lucide-react';
import type { GitRepository, GitStatus, TerminalRecord, WorkspaceBranches } from '../shared/workbench';
import type { CodexSessionList } from '../shared/codex-import';
import { IconButton } from './ui';
import { AcpTag, EngineMark } from './codex-mark';
import type { WorkDocumentRequest } from './workspace-diff';

const call = window.yispace.call;
export function WorkspaceGit({
  workspace,
  revision,
  inspect,
}: {
  workspace: string;
  revision: number;
  inspect: (request: WorkDocumentRequest) => void;
}) {
  const [repo, setRepo] = useState<GitRepository>();
  const [status, setStatus] = useState<GitStatus>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const pending = useRef(false);
  const version = useRef(0);
  useEffect(() => {
    const current = ++version.current;
    setNotice('正在读取仓库…');
    setError('');
    void (async () => {
      const root = await call<WorkspaceBranches | null>('git.workspaceBranches', workspace);
      if (current !== version.current) return;
      if (!root) {
        setRepo(undefined);
        setStatus(undefined);
        setNotice('当前目录未检测到 Git 仓库');
        return;
      }
      const repository = await call<GitRepository>('git.add', root.root);
      const state = await call<GitStatus>('git.status', repository.id);
      if (current === version.current) {
        setRepo(repository);
        setStatus(state);
        setNotice('');
      }
    })().catch((e) => {
      if (current === version.current) {
        setError(String(e));
        setNotice('');
      }
    });
    return () => {
      ++version.current;
    };
  }, [workspace, revision]);
  async function action(type: string, paths?: string[]) {
    if (!repo || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (type === 'sync' && status?.upstream) await call('git.action', { id: repo.id, action: 'pull' });
      await call('git.action', {
        id: repo.id,
        action: type === 'sync' ? 'push' : type,
        paths,
        message: type === 'commit' ? message : undefined,
      });
      if (type === 'commit') setMessage('');
      setNotice(
        (
          { sync: '同步完成', push: '推送完成', pull: '拉取完成', commit: '已提交到本地' } as Record<
            string,
            string
          >
        )[type] ?? '',
      );
    } catch (e) {
      setError(String(e));
    } finally {
      try {
        setStatus(await call<GitStatus>('git.status', repo.id));
      } catch (e) {
        setError(String(e));
      }
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="workspace-panel source-panel" aria-label="项目源代码管理">
      {notice && <small role="status">{notice}</small>}
      {error && <p role="alert">{error}</p>}
      {status && repo && (
        <>
          <div className="source-branch">
            <GitBranch size={15} />
            <strong title={repo.path}>{status.branch}</strong>
            <small title="领先 / 落后">
              ↑{status.ahead} ↓{status.behind}
            </small>
          </div>
          <div className="source-actions">
            <button disabled={busy || !status.remotes.length} onClick={() => void action('pull')}>
              <ArrowDownToLine size={13} />
              拉取
            </button>
            <button disabled={busy || !status.remotes.length} onClick={() => void action('push')}>
              <ArrowUpFromLine size={13} />
              推送
            </button>
            <button disabled={busy || !status.remotes.length} onClick={() => void action('sync')}>
              <RefreshCw size={13} />
              同步
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void action('commit');
            }}
          >
            <input
              aria-label="提交说明"
              placeholder="提交说明"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
            <button
              disabled={busy || !message.trim() || !status.files.some((f) => ![' ', '?'].includes(f.index))}
            >
              提交已暂存更改
            </button>
          </form>
          {[true, false].map((staged) => {
            const files = status.files.filter((f) =>
              staged ? ![' ', '?'].includes(f.index) : f.worktree !== ' ' || f.index === '?',
            );
            return (
              <details key={String(staged)} open>
                <summary>
                  {staged ? '已暂存' : '更改'} <small>{files.length}</small>
                </summary>
                {!!files.length && (
                  <button
                    className="source-bulk"
                    disabled={busy}
                    onClick={() =>
                      void action(
                        staged ? 'unstage' : 'stage',
                        files.map((f) => f.path),
                      )
                    }
                  >
                    {staged ? '全部取消暂存' : '全部暂存'}
                  </button>
                )}
                {files.map((f) => (
                  <div key={f.path} className="source-file">
                    <button
                      title={f.path}
                      onClick={() => inspect({ repo: repo.id, title: f.path, path: f.path, staged })}
                    >
                      <b>{(staged ? f.index : f.worktree).trim() || f.index}</b>
                      <span>{f.path}</span>
                    </button>
                    <IconButton
                      disabled={busy}
                      title={(staged ? '取消暂存 ' : '暂存 ') + f.path}
                      onClick={() => void action(staged ? 'unstage' : 'stage', [f.path])}
                    >
                      {staged ? <Minus size={13} /> : <Plus size={13} />}
                    </IconButton>
                  </div>
                ))}
              </details>
            );
          })}
          <details open>
            <summary>
              提交历史 <small>{status.commits.length}</small>
            </summary>
            {status.commits.map((c) => (
              <button
                className="history-row"
                key={c.hash}
                title={c.subject}
                onClick={() => inspect({ repo: repo.id, title: c.subject, commit: c.hash })}
              >
                <GitCommitHorizontal size={15} />
                <span>
                  <strong>{c.subject}</strong>
                  <small>
                    {c.short} · {c.author}
                  </small>
                </span>
              </button>
            ))}
          </details>
        </>
      )}
    </div>
  );
}

export function WorkspaceSessions({
  record,
  records,
  revision,
  open,
  resume,
}: {
  record: TerminalRecord;
  records: TerminalRecord[];
  revision: number;
  open: (t: TerminalRecord) => void;
  resume: (id: string) => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<CodexSessionList>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setResult(undefined);
    setError('');
    if (record.engine !== 'codex') return;
    const timer = setTimeout(() => {
      void call<CodexSessionList>('codexImport.list', {
        query,
        offset,
        workspace: record.workspace,
        refresh: offset === 0 && !query,
      })
        .then((r) => {
          if (active) setResult(r);
        })
        .catch((e) => {
          if (active) setError(String(e));
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      active = false;
    };
  }, [record.engine, record.workspace, query, offset, revision]);
  const saved = records.filter((t) => t.projectId === record.projectId);
  const matches = saved.filter((t) =>
    (t.name + ' ' + (t.sessionId ?? '')).toLowerCase().includes(query.toLowerCase()),
  );
  const local = result?.sessions.filter((s) => !saved.some((t) => t.sessionId === s.id));
  return (
    <div className="workspace-panel session-history">
      <label className="workspace-search">
        <Search size={14} />
        <input
          type="search"
          placeholder="搜索会话"
          aria-label="搜索项目会话"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOffset(0);
          }}
        />
      </label>
      <h3>
        <MessageSquare size={14} />
        项目会话
      </h3>
      {matches.map((t) => (
        <button key={t.id} className="history-row" title={t.sessionId || t.name} onClick={() => open(t)}>
          <EngineMark engine={t.engine} size={15} />
          <span>
            <strong>{t.name}</strong>
          </span>
          {t.mode === 'acp' && <AcpTag remote={!!t.remoteEndpoint} />}
        </button>
      ))}
      {record.engine === 'codex' && <>
        <h3>
          <History size={14} />
          Codex 本地历史
        </h3>
        {error && <p role="alert">{error}</p>}
        {local?.map((s) => (
          <button
            className="history-row"
            key={s.key}
            disabled={busy}
            title={s.title + ' · ' + s.id}
            onClick={async () => {
              setBusy(true);
              try {
                await resume(s.id);
              } finally {
                setBusy(false);
              }
            }}
          >
            <History size={14} />
            <span>
              <strong>{s.title || s.id}</strong>
              <small>
                {new Date(s.updatedAt).toLocaleDateString()} · {s.id.slice(0, 8)}
              </small>
            </span>
          </button>
        ))}
        {!error && !local?.length && <small>{result ? '没有其他匹配的会话' : '正在读取会话…'}</small>}
        {(offset > 0 || result?.nextOffset !== undefined) && (
          <div className="source-actions">
            <button disabled={!offset} onClick={() => setOffset((n) => Math.max(0, n - 40))}>
              上一页
            </button>
            <button disabled={result?.nextOffset === undefined} onClick={() => setOffset(result!.nextOffset!)}>
              下一页
            </button>
          </div>
        )}
      </>}
    </div>
  );
}
