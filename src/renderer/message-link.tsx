import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, File, FolderOpen, X } from 'lucide-react';
import { messageLinkTarget, type MessageLinkTarget } from '../shared/message-link';
import { CopyButton } from './copy-button';
import './message-link.css';

export function MessageLink({ href, children }: { href?: string; children?: ReactNode }) {
  const target = messageLinkTarget(href ?? '');
  const anchor = useRef<HTMLAnchorElement>(null);
  const menu = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [position, setPosition] = useState({ left: 12, top: 46 });
  useLayoutEffect(() => {
    if (!open || !menu.current) return;
    const element = menu.current;
    element.showPopover();
    const place = () => {
      if (!anchor.current?.isConnected) {
        setOpen(false);
        return;
      }
      const source = anchor.current.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      const top =
        source.bottom + 8 + box.height <= window.innerHeight - 12
          ? source.bottom + 8
          : source.top - box.height - 8;
      setPosition({
        left: Math.max(12, Math.min(source.left, window.innerWidth - box.width - 12)),
        top: Math.max(46, Math.min(top, window.innerHeight - box.height - 12)),
      });
    };
    place();
    element.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);
  if (!target) return <span>{children}</span>;
  const perform = async (action: 'open' | 'reveal', link: MessageLinkTarget) => {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      const result = await window.yispace.call(
        link.kind === 'web' ? 'link.open' : `fileLink.${action}`,
        link.kind === 'file' ? href : link.value,
      );
      if (typeof result === 'string') {
        setNotice(result);
        setOpen(true);
      } else setOpen(false);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '打开失败，请重试');
      setOpen(true);
    } finally {
      setBusy(false);
    }
  };
  const file = target.kind === 'file';
  return (
    <>
      <a
        ref={anchor}
        href={href}
        className="markdown-link"
        title={`${target.value}\nCtrl + 点击直接打开`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (event.ctrlKey || event.metaKey) void perform('open', target);
          else {
            setNotice('');
            setOpen(!open);
          }
        }}
      >
        {children}
      </a>
      {open &&
        createPortal(
          <section
            ref={menu}
            popover="auto"
            role="dialog"
            aria-label={file ? '文件链接' : '网页链接'}
            tabIndex={-1}
            className="message-link-menu"
            style={position}
            onToggle={(event) => {
              if (event.newState === 'closed') setOpen(false);
            }}
          >
            <header>
              <span>
                {file ? <File size={16} /> : <ExternalLink size={16} />}
                {file ? '文件路径' : '网页地址'}
              </span>
              <button
                type="button"
                className="icon-button"
                aria-label="关闭链接菜单"
                onClick={() => {
                  setOpen(false);
                  anchor.current?.focus();
                }}
              >
                <X size={16} />
              </button>
            </header>
            <div className="message-link-address" aria-label={file ? '完整路径' : '完整网址'}>
              {target.value}
            </div>
            <div className="message-link-actions">
              <button type="button" disabled={busy} onClick={() => void perform('open', target)}>
                <ExternalLink size={16} />
                {file ? '打开文件' : '打开网页'}
              </button>
              {file && (
                <button type="button" disabled={busy} onClick={() => void perform('reveal', target)}>
                  <FolderOpen size={16} />
                  打开所在文件夹
                </button>
              )}
              <CopyButton value={target.value} label={file ? '复制路径' : '复制网址'} />
            </div>
            {notice && (
              <p className="message-link-notice" role="alert">
                {notice}
              </p>
            )}
            <small>Ctrl + 点击链接可直接打开</small>
          </section>,
          document.body,
        )}
    </>
  );
}
