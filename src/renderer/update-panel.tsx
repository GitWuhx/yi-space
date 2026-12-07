import { createElement, Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, Download, ExternalLink, LoaderCircle, RefreshCw, Sparkles } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MessageLink } from './message-link';
import type { UpdateState } from '../shared/types';
import { GITHUB_RELEASES_URL, type UpdateSource } from '../shared/update-source';
import { Modal, type Act } from './ui';
import { fileSize } from './file-card';
import './update-panel.css';

const noteTags = new Set([
  'p',
  'div',
  'span',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'strong',
  'b',
  'em',
  'i',
  'del',
  'pre',
  'code',
  'blockquote',
  'br',
  'hr',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'details',
  'summary',
]);
const hiddenTags = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'form',
  'meta',
  'link',
]);

function ReleaseNotes({ value, act }: { value: string; act: Act }) {
  const html = useMemo(() => {
    if (!/<\/?(?:p|div|h[1-6]|ul|ol|li|br|pre|strong|a)\b[^>]*>/i.test(value)) return null;
    // Parse in an inert template, then render only known elements without source attributes.
    // GitHub's Atom feed provides HTML; other updater metadata may provide Markdown.
    const template = document.createElement('template');
    template.innerHTML = value;
    return template.content;
  }, [value]);
  const link = (href: string | undefined, children: ReactNode, key?: number) =>
    href && /^https?:\/\//i.test(href) ? (
      <MessageLink key={key} href={href}>
        {children}
      </MessageLink>
    ) : (
      <Fragment key={key}>{children}</Fragment>
    );
  const renderNode = (node: Node, key: number): ReactNode => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    if (hiddenTags.has(tag)) return null;
    if (tag === 'img') return element.getAttribute('alt');
    if (tag === 'input')
      return element.getAttribute('type') === 'checkbox'
        ? element.hasAttribute('checked')
          ? '☑ '
          : '☐ '
        : null;
    const children = Array.from(element.childNodes, renderNode);
    if (tag === 'a') return link(element.getAttribute('href') ?? undefined, children, key);
    if (!noteTags.has(tag)) return <Fragment key={key}>{children}</Fragment>;
    return tag === 'br' || tag === 'hr' ? createElement(tag, { key }) : createElement(tag, { key }, children);
  };
  return (
    <div className="release-notes-body">
      {html ? (
        Array.from(html.childNodes, renderNode)
      ) : (
        <Markdown
          remarkPlugins={[remarkGfm]}
          skipHtml
          components={{
            a: ({ href, children }) => link(href, children),
            img: ({ alt }) => <span>{alt}</span>,
          }}
        >
          {value || '此版本暂未提供更新说明。'}
        </Markdown>
      )}
    </div>
  );
}

export function UpdatePanel({
  update,
  currentVersion,
  act,
  onClose,
}: {
  update: UpdateState;
  currentVersion: string;
  act: Act;
  onClose?: () => void;
}) {
  const [pending, setPending] = useState(false);
  const busy = pending || ['checking', 'downloading', 'installing'].includes(update.status);
  const download =
    update.status === 'available' || (update.status === 'error' && update.retry === 'download');
  const ready = update.status === 'downloaded';
  const source = update.source ?? 'default';
  const title = {
    idle: update.checkedAt ? '当前已是最新版本' : '启动时自动检查更新',
    checking: '正在检查更新…',
    available: '发现新版本',
    downloading: '正在下载更新',
    downloaded: '更新已准备好',
    installing: '正在安装，即将重启…',
    error: update.retry === 'download' ? '下载暂时中断' : '暂时无法检查更新',
  }[update.status];
  const action = async (method: string) => {
    if (pending) return;
    setPending(true);
    try {
      await act(method);
    } finally {
      setPending(false);
    }
  };
  const changeSource = async (next: UpdateSource) => {
    if (busy || source === next) return;
    setPending(true);
    try {
      if (await act('update.source', next)) await act('update.check');
    } finally {
      setPending(false);
    }
  };
  const percent = Math.max(0, Math.min(100, update.percent ?? 0));
  const date = update.releaseDate ? new Date(update.releaseDate) : undefined;
  return (
    <div className="update-panel">
      <fieldset className="update-source" disabled={busy}>
        <legend>下载线路</legend>
        <div className="update-source-options">
          {(
            [
              ['default', '默认线路（推荐）'],
              ['github', 'GitHub 备用'],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className={source === value ? 'selected' : ''}>
              <input
                type="radio"
                name={onClose ? 'notice-source' : 'settings-source'}
                value={value}
                checked={source === value}
                onChange={() => void changeSource(value)}
              />
              {label}
            </label>
          ))}
        </div>
        {source === 'github' && (
          <button className="update-repository" onClick={() => void act('link.open', GITHUB_RELEASES_URL)}>
            github.com/ccnetcore/yi-space <ExternalLink size={12} />
          </button>
        )}
      </fieldset>
      <div className="update-heading">
        <div className={`update-symbol ${ready ? 'ready' : ''}`}>
          {busy ? (
            <LoaderCircle className="update-spinner" size={24} />
          ) : ready ? (
            <CheckCircle2 size={24} />
          ) : (
            <Sparkles size={24} />
          )}
        </div>
        <div>
          <h3>{title}</h3>
          <p>
            当前 v{currentVersion}
            {update.version && (
              <>
                {' '}
                <span aria-hidden="true">→</span> <strong>v{update.version}</strong>
              </>
            )}
          </p>
        </div>
      </div>
      {update.version && (
        <section className="release-notes" aria-label="更新内容">
          <header>
            <strong>本次更新</strong>
            {date && !Number.isNaN(date.getTime()) && (
              <time dateTime={update.releaseDate}>{date.toLocaleDateString('zh-CN')}</time>
            )}
          </header>
          <ReleaseNotes value={update.releaseNotes ?? ''} act={act} />
        </section>
      )}
      {(update.status === 'downloading' || ready) && (
        <div className="update-progress" aria-label="更新下载进度">
          <div className="update-progress-label" aria-live="polite">
            <span>{ready ? '下载完成，已通过校验' : percent >= 100 ? '正在校验安装包…' : '正在下载'}</span>
            <strong>{percent.toFixed(1)}%</strong>
          </div>
          <progress aria-label="下载进度" value={percent} max={100} />
          {update.status === 'downloading' && (
            <div className="update-transfer">
              <span>
                {fileSize(update.transferred ?? 0)}
                {update.total ? ` / ${fileSize(update.total)}` : ''}
              </span>
              <span>{update.bytesPerSecond ? `${fileSize(update.bytesPerSecond)}/s` : '正在准备…'}</span>
            </div>
          )}
        </div>
      )}
      {update.error && (
        <p className="update-error" role="alert">
          {update.error}
        </p>
      )}
      <div className="update-actions">
        <button className="update-history" onClick={() => void act('update.page')}>
          <ExternalLink size={14} />
          下载与历史版本
        </button>
        {onClose && (
          <button onClick={onClose}>{update.status === 'downloading' ? '后台下载' : '稍后再说'}</button>
        )}
        {download ? (
          <button className="primary" disabled={busy} onClick={() => void action('update.download')}>
            <Download size={16} />
            {update.status === 'error' ? '重新下载' : '下载更新'}
            {!!update.total && <span className="update-download-size">{fileSize(update.total)}</span>}
          </button>
        ) : ready ? (
          <button className="primary" disabled={busy} onClick={() => void action('update.install')}>
            <RefreshCw size={16} />
            安装并重启
          </button>
        ) : update.status !== 'downloading' && update.status !== 'installing' ? (
          <button className="primary" disabled={busy} onClick={() => void action('update.check')}>
            <RefreshCw size={16} />
            {busy ? '正在检查…' : update.status === 'error' ? '重试' : '检查更新'}
          </button>
        ) : null}
      </div>
      <p className="update-footnote">
        {ready
          ? '如有任务或终端仍在运行，可在安装时选择停止并立即更新。'
          : update.version
            ? '可继续使用应用，下载完成后再安装。'
            : '发现新版本时会提醒你。'}
      </p>
    </div>
  );
}

export function UpdateNotice({
  update,
  currentVersion,
  act,
}: {
  update: UpdateState;
  currentVersion: string;
  act: Act;
}) {
  const announced = useRef(new Set<string>());
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (update.status !== 'available' || !update.version || announced.current.has(update.version)) return;
    announced.current.add(update.version);
    setOpen(true);
  }, [update.status, update.version]);
  if (!open) return null;
  return (
    <Modal title="YiSpace 更新" className="update-modal" onClose={() => setOpen(false)}>
      <UpdatePanel update={update} currentVersion={currentVersion} act={act} onClose={() => setOpen(false)} />
    </Modal>
  );
}
