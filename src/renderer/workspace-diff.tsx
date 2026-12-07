import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Columns2, GitCompareArrows, RefreshCw } from 'lucide-react';
import { editPatch, parsePatch, type PatchLine } from './workspace-patch';
import type { AcpFileEdit } from '../shared/workbench';
import { IconButton } from './ui';

export interface WorkDocumentRequest {
  repo?: string;
  source?: 'file' | 'edit';
  operationId?: string;
  edits?: AcpFileEdit[];
  title: string;
  path?: string;
  staged?: boolean;
  commit?: string;
}
export interface WorkDocument extends WorkDocumentRequest {
  key: string;
  owner: string;
  label: string;
  modified?: boolean;
}

function DiffCell({ line, sign = '' }: { line?: PatchLine; sign?: string }) {
  return (
    <div
      className={'diff-cell ' + (line ? (sign === '+' ? 'added' : sign === '-' ? 'removed' : '') : 'absent')}
    >
      <small>{line?.number}</small>
      <code>
        {line && sign}
        {line?.text}
      </code>
    </div>
  );
}

export function WorkspaceDiff({ tab }: { tab: WorkDocument }) {
  const [revision, setRevision] = useState(0);
  const [patch, setPatch] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (tab.edits) {
      setPatch(editPatch(tab.edits));
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError('');
    void window.yispace
      .call<string>('git.diff', {
        id: tab.repo,
        path: tab.path,
        staged: tab.staged,
        commit: tab.commit,
      })
      .then((text) => {
        if (active) setPatch(text);
      })
      .catch((e) => {
        if (active) setError(String(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [tab, revision]);
  return (
    <PatchView
      title={tab.title}
      description={
        tab.edits
          ? '编辑记录'
          : tab.commit
            ? '提交 · ' + tab.commit.slice(0, 8)
            : tab.staged
              ? '已暂存'
              : '工作区更改'
      }
      patch={patch}
      loading={loading}
      error={error}
      actions={
        !tab.edits && (
          <IconButton title="刷新差异" onClick={() => setRevision((n) => n + 1)}>
            <RefreshCw size={15} />
          </IconButton>
        )
      }
    />
  );
}

export function PatchView({
  title,
  description,
  patch,
  loading,
  error,
  actions,
}: {
  title: string;
  description?: string;
  patch: string;
  loading?: boolean;
  error?: string;
  actions?: ReactNode;
}) {
  const [split, setSplit] = useState(true);
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [patch]);
  const { rows, added, removed } = useMemo(() => parsePatch(patch), [patch]);
  const unified = useMemo(
    () =>
      patch.startsWith('未跟踪文件\n\n')
        ? rows.map((row) => (row.right ? '+' + row.right.text : (row.label ?? '')))
        : patch.replace(/\r?\n$/, '').split(/\r?\n/),
    [patch, rows],
  );
  const perPage = 400;
  const count = split ? rows.length : unified.length;
  return (
    <section className="workspace-diff" role="tabpanel" aria-label="Git 对比">
      <header>
        <GitCompareArrows size={17} />
        <div>
          {description && <small>{description}</small>}
          <strong title={title}>{title}</strong>
        </div>
        {added + removed > 0 && (
          <small className="diff-count">
            <b>+{added}</b> −{removed}
          </small>
        )}
        <button
          title="并排对比"
          aria-label="并排对比"
          aria-pressed={split}
          onClick={() => {
            setSplit(!split);
            setPage(0);
          }}
        >
          <Columns2 size={16} />
        </button>
        {actions}
      </header>
      {error ? (
        <p role="alert">{error}</p>
      ) : loading ? (
        <p role="status">正在读取差异…</p>
      ) : (
        <>
          {split && (
            <div className="diff-column-labels">
              <span>修改前</span>
              <span>修改后</span>
            </div>
          )}
          <div className={'diff-scroll' + (split ? ' split' : '')} key={page + String(split)}>
            {split
              ? rows.slice(page * perPage, (page + 1) * perPage).map((row, i) =>
                  row.kind === 'edit' || row.kind === 'context' ? (
                    <div className="diff-pair" key={i}>
                      <DiffCell line={row.left} sign={row.kind === 'edit' ? '-' : ''} />
                      <DiffCell line={row.right} sign={row.kind === 'edit' ? '+' : ''} />
                    </div>
                  ) : (
                    <pre key={i} className={'diff-' + row.kind}>
                      {row.label || ' '}
                    </pre>
                  ),
                )
              : unified.slice(page * perPage, (page + 1) * perPage).map((line, i) => (
                  <pre
                    key={i}
                    className={
                      line.startsWith('@@')
                        ? 'diff-hunk'
                        : line.startsWith('+')
                          ? 'added'
                          : line.startsWith('-')
                            ? 'removed'
                            : ''
                    }
                  >
                    {line || ' '}
                  </pre>
                ))}
          </div>
          {count > perPage && (
            <footer className="diff-pages">
              <button disabled={!page} onClick={() => setPage(page - 1)}>
                上一页
              </button>
              <span>
                {page + 1} / {Math.ceil(count / perPage)}
              </span>
              <button disabled={(page + 1) * perPage >= count} onClick={() => setPage(page + 1)}>
                下一页
              </button>
            </footer>
          )}
        </>
      )}
    </section>
  );
}
