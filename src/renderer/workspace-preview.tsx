import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, FolderOpen, Pencil, RefreshCw, Save } from 'lucide-react';
import type { WorkspacePreview } from '../shared/workbench';
import { codeLanguage, highlightCode, synchronousHighlightLimit } from './code-highlight';
import { IconButton } from './ui';
import type { WorkDocument } from './workspace-diff';

function useFileHighlight(text: string, path?: string) {
  const language = codeLanguage(path?.split('.').pop() ?? '');
  const large = text.length > synchronousHighlightLimit;
  const html = useMemo(() => language && !large ? highlightCode(text, language) : undefined, [text, language, large]);
  const [result, setResult] = useState<{ text: string; language: string; html?: string }>();

  useEffect(() => {
    if (!large || !language) return;
    // Highlight a large draft after typing pauses. Its native text remains visible while the worker runs.
    let worker: Worker | undefined;
    const timeout = window.setTimeout(() => {
      worker = new Worker(new URL('./workspace-highlight.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<string | undefined>) => {
        setResult({ text, language, html: data });
        worker?.terminate();
      };
      worker.onerror = () => worker?.terminate();
      worker.postMessage({ text, language });
    }, 100);
    return () => {
      clearTimeout(timeout);
      worker?.terminate();
    };
  }, [text, language, large]);

  return large && result?.text === text && result.language === language ? result.html : html;
}

export function FilePreview({ tab, hidden, onModified }: {
  tab: WorkDocument;
  hidden: boolean;
  onModified: (modified: boolean) => void;
}) {
  const [preview, setPreview] = useState<WorkspacePreview>();
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    setPreview(undefined);
    setError('');
    void window.yispace
      .call<WorkspacePreview>('terminal.file.preview', { id: tab.owner, path: tab.path })
      .then((value) => {
        if (alive) setPreview(value);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => { alive = false; };
  }, [tab.owner, tab.path, revision]);
  const html = useFileHighlight(draft ?? (preview?.kind === 'text' ? preview.content : ''), tab.path);
  const colors = useRef<HTMLPreElement>(null);
  const original = useMemo(
    () => preview?.kind === 'text' ? preview.content.replace(/\r\n?/g, '\n') : undefined,
    [preview],
  );
  async function save() {
    if (saving || draft === undefined || preview?.kind !== 'text') return;
    setSaving(true);
    setError('');
    try {
      if (draft !== original) {
        const next = await window.yispace.call<WorkspacePreview>('terminal.file.save', {
          id: tab.owner, path: tab.path, content: draft, revision: preview.revision,
        });
        setPreview(next);
      }
      setDraft(undefined);
      onModified(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }
  function reload() {
    if (tab.modified && !window.confirm('放弃未保存的修改并重新读取文件？')) return;
    setDraft(undefined);
    onModified(false);
    refresh((n) => n + 1);
  }
  return (
    <section className="workspace-diff file-preview" role="tabpanel" aria-label="文件预览" hidden={hidden}
      onKeyDown={(event) => {
        if (draft !== undefined && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault();
          void save();
        }
      }}
    >
      <header>
        <FileText size={17} />
        <div>
          <small>{draft === undefined ? '文件预览' : tab.modified ? '编辑中 · 未保存' : '编辑中'}</small>
          <strong title={tab.path}>{tab.path}</strong>
        </div>
        {preview?.kind === 'text' && (draft === undefined ? (
          <IconButton title="编辑文件" onClick={() => setDraft(original)}><Pencil size={15} /></IconButton>
        ) : (
          <IconButton title="保存文件" disabled={saving} onClick={() => void save()}><Save size={15} /></IconButton>
        ))}
        <IconButton
          title="打开所在文件夹"
          onClick={() => void window.yispace.call('terminal.reveal', { id: tab.owner, path: tab.path })
            .catch((e) => setError(String(e)))}
        >
          <FolderOpen size={15} />
        </IconButton>
        <IconButton title="刷新文件" disabled={saving} onClick={reload}><RefreshCw size={15} /></IconButton>
      </header>
      {error && <p role="alert">{error}</p>}
      {draft !== undefined ? (
        <div className="file-editor-stack" data-highlighted={html !== undefined}>
          <div className="file-editor-colors" aria-hidden="true">
            <pre ref={colors} className="file-text" dangerouslySetInnerHTML={{ __html: html ?? '' }} />
          </div>
          <textarea
            className="file-text file-editor"
            aria-label="编辑文件内容"
            autoFocus
            spellCheck={false}
            wrap="off"
            readOnly={saving}
            value={draft}
            onScroll={({ currentTarget }) => {
              if (colors.current)
                colors.current.style.transform = `translate(${-currentTarget.scrollLeft}px, ${-currentTarget.scrollTop}px)`;
            }}
            onChange={(e) => {
              const value = e.target.value;
              setDraft(value);
              if ((value !== original) !== !!tab.modified) onModified(value !== original);
            }}
          />
        </div>
      ) : !preview ? (
        !error && <p role="status">正在读取文件…</p>
      ) : preview.kind === 'image' ? (
        <div className="file-image"><img src={preview.content} alt={tab.label} /></div>
      ) : preview.kind === 'text' ? (
        <pre className="file-text">
          {html === undefined ? (
            <code>{preview.content}</code>
          ) : (
            <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
          )}
        </pre>
      ) : (
        <p>
          {preview.kind === 'large' ? '文件较大，请在本地应用中查看。' : '此文件格式暂不支持内容预览。'}（
          {preview.size.toLocaleString()} 字节）
        </p>
      )}
    </section>
  );
}
