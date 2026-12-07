import { useEffect, useRef, useState, type ReactNode } from 'react';
import { X, Bot, FolderOpen, Download } from 'lucide-react';
import type { Attachment, Interaction } from '../shared/types';
import { statusLabels } from '../shared/types';
import { FileGlyph, fileSize } from './file-card';
import { CopyButton } from './copy-button';
import { avatarImage, defaultAvatar } from '../shared/presets';
export type Act = (method: string, input?: unknown) => Promise<any>;
export function Avatar({ value = defaultAvatar, size = 42 }: { value?: string; size?: number }) {
  const image = avatarImage(value);
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.45 }}>
      {image ? <img src={image} alt="头像" /> : value}
    </span>
  );
}
export function IconButton({
  title,
  onClick,
  children,
  active = false,
  disabled = false,
}: {
  title: string;
  onClick: () => void;
  children: ReactNode;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={title}
      title={title}
      className={`icon-button ${active ? 'active' : ''}`}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
export function Modal({
  title,
  children,
  onClose,
  wide = false,
  className = '',
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  className?: string;
}) {
  const backdrop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        [...document.querySelectorAll('.modal-backdrop')].at(-1) === backdrop.current &&
        !document.querySelector('[popover]:popover-open, select:open')
      ) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [onClose]);
  return (
    <div
      ref={backdrop}
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className={`modal ${wide ? 'wide' : ''} ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="modal-header">
          <h2>{title}</h2>
          <IconButton title="关闭面板" onClick={onClose}>
            <X size={20} />
          </IconButton>
        </header>
        {children}
      </section>
    </div>
  );
}
export function ConfirmAction({ title, children, label, onClose, onConfirm }: {
  title: string;
  children: ReactNode;
  label: string;
  onClose: () => void;
  onConfirm: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={() => { if (!busy) onClose(); }}>
      <div className="workbench-form">
        {children}
        <div className="button-row">
          <button autoFocus disabled={busy} onClick={onClose}>取消</button>
          <button className="danger" disabled={busy} onClick={async () => {
            setBusy(true);
            try {
              if (await onConfirm()) onClose();
            } finally {
              setBusy(false);
            }
          }}>{label}</button>
        </div>
      </div>
    </Modal>
  );
}

export function Empty({ title, detail, children }: { title: string; detail?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Bot size={42} strokeWidth={1.2} />
      </div>
      <h2>{title}</h2>
      {detail && <p>{detail}</p>}
      {children}
    </div>
  );
}
export function Badge({ status }: { status: string }) {
  return <span className={`badge ${status}`}>{statusLabels[status] ?? status}</span>;
}
export function AttachmentView({ attachment, act }: { attachment: Attachment; act: Act }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    if (attachment.kind === 'image')
      void act('attachment.image', attachment.id).then((value) => {
        if (value) setSrc(value);
      });
  }, [attachment.id]);
  return (
    <div className="attachment-view">
      {src ? (
        <button className="image-button" onClick={() => void act('attachment.open', attachment.id)}>
          <img src={src} alt={attachment.name} />
        </button>
      ) : (
        <FileGlyph attachment={attachment} />
      )}
      <div className="attachment-name">
        <strong>{attachment.name}</strong>
        {attachment.context && (
          <small
            className={`attachment-context-note ${attachment.context.status}`}
            title={attachment.context.notice}
          >
            {attachment.context.notice}
          </small>
        )}
        <small>
          {fileSize(attachment.size)}
          {attachment.result
            ? ' · 交付文件'
            : attachment.kind === 'image'
              ? ' · 图片输入'
              : attachment.kind === 'text'
                ? ' · 文本文件'
                : attachment.kind === 'folder' ? ' · 文件夹' : ' · 文件附件'}
        </small>
      </div>
      <IconButton title="打开附件" onClick={() => void act('attachment.open', attachment.id)}>
        <Download size={16} />
      </IconButton>
      <IconButton title="定位文件" onClick={() => void act('attachment.reveal', attachment.id)}>
        <FolderOpen size={16} />
      </IconButton>
    </div>
  );
}
export function InteractionView({
  interaction,
  act,
  embedded = false,
}: {
  interaction: Interaction;
  act: Act;
  embedded?: boolean;
}) {
  const [answer, setAnswer] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState(false);
  const questions = (interaction.payload.questions ?? []) as {
    id: string;
    question: string;
    header?: string;
    options?: { label: string; description: string }[];
    isSecret?: boolean;
  }[];
  const respond = async (extra: Record<string, unknown>) => {
    const ok = await act('interaction.respond', {
      id: interaction.id,
      ...extra,
    });
    if (ok) setSubmitted(true);
  };
  if (interaction.kind !== 'questions') return null;
  return (
    <div className="interaction">
      <strong>等待你的回复</strong>
      <CopyButton
        value={[interaction.title, ...questions.map((q) => q.question)].join('\n')}
        label="复制问题内容"
      />
      {!embedded && <p>{interaction.title}</p>}
      {interaction.method === 'item/tool/call' ? (
        <>
          <textarea
            aria-label="回复内容"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder="输入回复"
          />
          <CopyButton value={answer} label="复制回复内容" />
        </>
      ) : (
        questions.map((q) => (
          <label key={q.id}>
            {q.question}
            {q.options?.length ? (
              <select
                value={answers[q.id] ?? ''}
                onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
              >
                <option value="">请选择或在下方填写</option>
                {q.options.map((o) => (
                  <option key={o.label} value={o.label}>
                    {o.label} — {o.description}
                  </option>
                ))}
              </select>
            ) : null}
            <input
              type={q.isSecret ? 'password' : 'text'}
              aria-label={q.header ?? q.question}
              value={answers[q.id] ?? ''}
              onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
              placeholder="也可以直接输入答案"
            />
            {!q.isSecret && <CopyButton value={answers[q.id] ?? ''} label="复制填写内容" />}
          </label>
        ))
      )}
      <button
        disabled={
          submitted ||
          (interaction.method === 'item/tool/call'
            ? !answer.trim()
            : questions.some((q) => !answers[q.id]?.trim()))
        }
        className="primary"
        onClick={() =>
          void respond(
            interaction.method === 'item/tool/call'
              ? { text: answer }
              : {
                  answers: Object.fromEntries(questions.map((q) => [q.id, [answers[q.id]]])),
                },
          )
        }
      >
        提交回复
      </button>

      {submitted && <small>回复已排队，等待可用执行名额。可随时停止任务。</small>}
    </div>
  );
}
