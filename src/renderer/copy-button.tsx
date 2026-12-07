import { Children, isValidElement, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { highlightCode } from './code-highlight';

export function CopyButton({ value, label = '复制内容', caption = '复制' }: { value: string; label?: string; caption?: string }) {
  const [status, setStatus] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className="copy-button"
      title={label}
      aria-label={label}
      disabled={!value}
      onMouseDown={(e) => e.preventDefault()}
      onClick={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          await window.yispace.call('clipboard.write', value);
          setStatus('已复制');
        } catch {
          setStatus('复制失败');
        }
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setStatus(''), 1800);
      }}
    >
      {status === '已复制' ? <Check size={13} /> : <Copy size={13} />}
      <span role="status">{status || caption}</span>
    </button>
  );
}
function nodeText(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) =>
      typeof child === 'string' || typeof child === 'number'
        ? String(child)
        : isValidElement<{ children?: ReactNode }>(child)
          ? nodeText(child.props.children)
          : '',
    )
    .join('');
}
export function HighlightedCode({ children }: { children?: ReactNode }) {
  const text = nodeText(children);
  const code = Children.toArray(children).find((child) => isValidElement(child));
  const className = isValidElement<{ className?: string }>(code) ? (code.props.className ?? '') : '';
  const language = /language-([^\s]+)/.exec(className)?.[1] ?? '';
  const html = useMemo(() => highlightCode(text, language), [text, language]);
  return (
    <pre>
      {html === undefined ? (
        <code>{text}</code>
      ) : (
        <code className={`hljs language-${language}`} dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </pre>
  );
}

export function CopyableCode({ children }: { children?: ReactNode }) {
  const text = nodeText(children);
  const code = Children.toArray(children).find((child) => isValidElement(child));
  const className = isValidElement<{ className?: string }>(code) ? (code.props.className ?? '') : '';
  const language = /language-([^\s]+)/.exec(className)?.[1] ?? '';
  return (
    <div className="copyable-code">
      <div className="code-toolbar">
        <span>{language || '代码'}</span>
        <CopyButton value={text} label="复制代码" />
      </div>
      <HighlightedCode>{children}</HighlightedCode>
    </div>
  );
}
