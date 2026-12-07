import { useEffect, useRef, useState } from 'react';
import { Check, Download, FolderOpen, LoaderCircle, MessageSquare, RefreshCw, Search } from 'lucide-react';
import type { CodexSessionList, CodexSessionPreview, CodexSessionSummary } from '../shared/codex-import';
import { IconButton } from './ui';
import './codex-import.css';

export function CodexImportPanel({ onSelect }: { onSelect: (preview: CodexSessionPreview) => void }) {
  const [query, setQuery] = useState(''),
    [revision, setRevision] = useState(0);
  const [list, setList] = useState<CodexSessionList>(),
    [selected, setSelected] = useState<CodexSessionSummary>();
  const [preview, setPreview] = useState<CodexSessionPreview>();
  const [loading, setLoading] = useState(true),
    [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const listRequest = useRef(0);
  const scannedRevision = useRef(0);
  useEffect(() => {
    const request = ++listRequest.current;
    setLoading(true);
    setError('');
    const timer = setTimeout(() => {
      const refresh = revision > scannedRevision.current;
      scannedRevision.current = revision;
      void window.yispace
        .call<CodexSessionList>('codexImport.list', { query, refresh })
        .then((result) => {
          if (request !== listRequest.current) return;
          setList(result);
          setSelected((current) => result.sessions.find((s) => s.key === current?.key));
        })
        .catch((e) => {
          if (request === listRequest.current) setError(e.message || String(e));
        })
        .finally(() => {
          if (request === listRequest.current) setLoading(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      listRequest.current++;
    };
  }, [query, revision]);
  useEffect(() => {
    let disposed = false;
    setPreview(undefined);
    setError('');
    setReading(!!selected);
    if (!selected) return;
    const timer = setTimeout(() => {
      void window.yispace
        .call<CodexSessionPreview>('codexImport.preview', selected.key)
        .then((result) => {
          if (!disposed) {
            setPreview(result);
          }
        })
        .catch((e) => {
          if (!disposed) setError(e.message || String(e));
        })
        .finally(() => {
          if (!disposed) setReading(false);
        });
    }, 200);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [selected?.key]);
  const selectDirectory = async () => {
    setError('');
    try {
      if (await window.yispace.call('codexImport.location')) {
        setSelected(undefined);
        setRevision((v) => v + 1);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const loadMore = async () => {
    if (list?.nextOffset === undefined) return;
    const request = listRequest.current;
    setLoading(true);
    try {
      const result = await window.yispace.call<CodexSessionList>('codexImport.list', {
        query,
        offset: list.nextOffset,
      });
      if (request === listRequest.current)
        setList({ ...result, sessions: [...list.sessions, ...result.sessions] });
    } catch (e) {
      if (request === listRequest.current) setError(String(e));
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  };
  return (
    <div className="codex-import-panel">
      <div className="import-source">
        <FolderOpen size={16} />
        <span title={list?.directory}>{list?.directory || '正在查找本机 Codex 会话…'}</span>
        <button className="text-button" disabled={reading || loading} onClick={() => void selectDirectory()}>
          选择目录
        </button>
      </div>
      <div className="import-toolbar">
        <label className="search-box">
          <Search size={16} />
          <input
            aria-label="搜索 Codex 会话"
            placeholder="搜索会话、工作目录或 ID"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <IconButton
          title="刷新 Codex 会话"
          disabled={loading || reading}
          onClick={() => {
            setSelected(undefined);
            setRevision((v) => v + 1);
          }}
        >
          <RefreshCw size={16} />
        </IconButton>
        <small>{list ? `${list.total} 个会话` : ''}</small>
      </div>
      {error && (
        <div role="alert" className="import-notice error">
          {error}
        </div>
      )}
      {list?.notice && <div className="import-notice">{list.notice}</div>}
      <div className="import-browser">
        <div className="import-session-list" aria-label="Codex 会话列表" aria-busy={loading}>
          {list?.sessions.map((session) => (
            <button
              key={session.key}
              disabled={reading}
              aria-pressed={selected?.key === session.key}
              className={`import-session ${selected?.key === session.key ? 'selected' : ''}`}
              onClick={() => setSelected(session)}
            >
              <span className="import-session-name">
                <MessageSquare size={16} />
                <strong>{session.title}</strong>
              </span>
              <span className="import-session-path" title={session.cwd}>
                {session.cwd}
              </span>
              <small>
                <time>
                  {new Date(session.updatedAt).toLocaleString('zh-CN', {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </time>
                {session.importedConversationId ? (
                  <span>
                    <Check size={12} />
                    {session.importedArchived ? '已导入 · 已归档' : '已导入'}
                  </span>
                ) : session.archived ? (
                  <span>Codex 已归档</span>
                ) : null}
              </small>
            </button>
          ))}
          {loading && (
            <div className="import-empty">
              <LoaderCircle className="spin" size={20} />
              <span>正在读取会话…</span>
            </div>
          )}
          {!loading && !list?.sessions.length && (
            <div className="import-empty">
              <MessageSquare size={28} />
              <strong>{query ? '没有匹配的会话' : '暂无可导入的会话'}</strong>
              <span>支持本机 Codex 已保存的会话，可切换数据目录。</span>
            </div>
          )}
          {list?.nextOffset !== undefined && (
            <button className="import-more" disabled={loading} onClick={() => void loadMore()}>
              加载更多
            </button>
          )}
        </div>
        <div className="import-preview" aria-label="会话预览" aria-busy={reading}>
          {!selected ? (
            <div className="import-empty">
              <MessageSquare size={30} />
              <strong>选择一段会话</strong>
              <span>预览历史内容，再导入继续聊。</span>
            </div>
          ) : reading ? (
            <div className="import-empty">
              <LoaderCircle className="spin" size={24} />
              <span>正在读取历史上下文…</span>
            </div>
          ) : preview ? (
            <>
              <div className="import-preview-heading">
                <strong>{preview.session.title}</strong>
                <small>
                  {preview.messageCount} 条消息 · {preview.toolCount} 项执行记录
                  {preview.messageCount > 20 ? ' · 预览最近 20 条' : ''}
                </small>
              </div>
              {preview.messages.map((m, i) => (
                <div key={i} className={`import-preview-message ${m.role}`}>
                  <small>{m.role === 'user' ? '我' : 'Codex'}</small>
                  <p>{m.text}</p>
                </div>
              ))}
              {!preview.messages.length && <div className="import-empty">此会话没有可导入的消息</div>}
            </>
          ) : (
            <div className="import-empty">预览未完成，请重新选择会话或刷新列表。</div>
          )}
        </div>
      </div>
      <footer className="import-footer">
        <small>历史消息将在建群时导入，由群负责人接续。</small>
        <button
          type="button"
          className="primary"
          disabled={reading || !preview?.messageCount || preview.session.key !== selected?.key}
          onClick={() => preview && onSelect(preview)}
        >
          <Download size={16} />
          选择此会话
        </button>
      </footer>
    </div>
  );
}
