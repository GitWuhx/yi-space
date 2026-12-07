import {
  memo,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentPropsWithRef,
  type RefObject,
} from 'react';
import { AtSign, CircleStop, Paperclip, Puzzle, Quote, Send, X } from 'lucide-react';
import remarkGfm from 'remark-gfm';
import type { Agent, Conversation, Interaction, Snapshot } from '../shared/types';
import { MessageMarkdown } from './message-markdown';
import { ComposerGit, ComposerModels, Picker } from './composer-controls';
import { ChatDraftEntry } from './chat-drafts';
import { PluginLogo } from './plugin-logo';
import { PluginSwitch } from './plugin-switch';
import { availablePlugin } from '../shared/plugins';
import { DraftFileCard } from './file-card';
import { Avatar, IconButton, type Act } from './ui';

export function MarkdownToggle({ showMarkdown, toggle }: { showMarkdown: boolean; toggle: () => void }) {
  return (
    <button
      type="button"
      className="composer-chip"
      title={showMarkdown ? '返回编辑' : '显示 Markdown'}
      aria-label="切换 Markdown 展示"
      aria-pressed={showMarkdown}
      onClick={toggle}
    >
      <svg
        width="21"
        height="16"
        viewBox="0 0 24 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        aria-hidden="true"
      >
        <rect x="1" y="1" width="22" height="14" rx="2" />
        <path d="M4.5 11.5v-7L8 8l3.5-3.5v7M17 4.5v7m-3-3 3 3 3-3" strokeLinejoin="round" />
      </svg>
    </button>
  );
}
export function ComposerSend({
  label = '发送',
  disabled,
  onClick,
  title,
}: {
  label?: string;
  disabled: boolean;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      className="send-button"
      disabled={disabled}
      onClick={onClick}
    >
      {label}
      <Send size={15} />
    </button>
  );
}
export function ComposerStop({
  label,
  title,
  onClick,
}: {
  label: string;
  title: string;
  onClick: () => void;
}) {
  return (
    <button type="button" title={title} aria-label={title} className="stop-button" onClick={onClick}>
      <CircleStop size={16} />
      {label}
    </button>
  );
}
export const DraftPreview = memo(function DraftPreview({ text }: { text: string }) {
  return (
    <section className="draft-markdown" aria-label="Markdown 展示" tabIndex={0}>
      {!text && <span className="muted">草稿为空</span>}
      <MessageMarkdown
        remarkPlugins={[remarkGfm]}
        components={{ img: ({ alt }) => <span>{alt || '图片'}</span> }}
      >
        {text}
      </MessageMarkdown>
    </section>
  );
});

export function ComposerEditor({
  preview,
  send,
  onKeyDown,
  ...props
}: ComponentPropsWithRef<'textarea'> & {
  preview: boolean;
  send: () => void;
  value: string;
}) {
  return (
    <div className="composer-editor">
      <textarea
        {...props}
        hidden={preview}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          onKeyDown?.(e);
          if (!e.defaultPrevented && e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      />
      {preview && <DraftPreview text={props.value} />}
    </div>
  );
}

export function ChatComposer({
  plugins,
  provider,
  openGit,
  draftEntry,
  conversation: c,
  input,
  contacts,
  height,
  hasKey,
  running,
  interactions,
  act,
  importingFiles,
  draggingFiles,
  attachmentError,
  importFiles,
  pasteClipboard,
  pickFiles,
  mentionName,
  onSent,
  openSettings,
  editorReset,
}: {
  plugins: Snapshot['plugins'];
  draftEntry: ChatDraftEntry;
  conversation: Conversation;
  input: RefObject<HTMLTextAreaElement | null>;
  contacts: Agent[];
  provider: Snapshot['provider'];
  openGit: (id: string) => void;
  height: number;
  hasKey: boolean;
  running: boolean;
  interactions: Interaction[];
  act: Act;
  importingFiles: boolean;
  draggingFiles: boolean;
  attachmentError: string;
  importFiles: (files: File[]) => Promise<void>;
  pasteClipboard: () => Promise<void>;
  pickFiles: () => Promise<void>;
  mentionName: (id: string) => string;
  onSent: () => void;
  openSettings: () => void;
  editorReset: number;
}) {
  const { draft: composer, sending } = useSyncExternalStore(draftEntry.subscribe, draftEntry.read);
  const { text: draft, mentions, attachments, quote, replyTo, publishTask } = composer;
  const selectable = plugins.filter(availablePlugin);
  const selected = selectable.filter((p) => c.pluginIds?.includes(p.id));
  const [mentionPicker, setMentionPicker] = useState(false);
  const [showMarkdown, setShowMarkdown] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionRange = useRef<{ start: number; end: number } | undefined>(undefined);
  const compositionStart = useRef(0);
  const lastReset = useRef(editorReset);
  useEffect(() => {
    if (lastReset.current === editorReset) return;
    lastReset.current = editorReset;
    closeMention();
    setShowMarkdown(false);
    requestAnimationFrame(() => input.current?.focus());
  }, [editorReset, input]);
  const mentionOptions = [{ id: 'all', name: '所有人', avatar: '👥' }, ...contacts].filter((a) =>
    a.name.toLowerCase().includes(mentionQuery.toLowerCase()),
  );
  const reply = interactions.find((i) => i.id === replyTo);
  function closeMention() {
    mentionRange.current = undefined;
    setMentionPicker(false);
  }
  function selectMention(id: string) {
    const range = mentionRange.current;
    draftEntry.edit({
      mentions: mentions.includes(id) ? mentions : [...mentions, id],
      text: range ? draft.slice(0, range.start) + draft.slice(range.end) : draft,
    });
    closeMention();
    setMentionQuery('');
    requestAnimationFrame(() => {
      input.current?.focus();
      if (range) input.current?.setSelectionRange(range.start, range.start);
    });
  }
  function detectMention(value: string, caret: number, inserted: string) {
    if (c.kind !== 'group' || replyTo) return;
    const match = /@([^@\r\n]*)$/.exec(value.slice(0, caret));
    if (match && (match.index === mentionRange.current?.start || inserted.includes('@'))) {
      mentionRange.current = { start: match.index, end: caret };
      setMentionQuery(match[1]);
      setMentionIndex(0);
      setMentionPicker(true);
    } else {
      closeMention();
    }
  }
  async function send() {
    if (sending || importingFiles || (!draft.trim() && !attachments.length)) return;
    if (!replyTo && !hasKey) {
      openSettings();
      return;
    }
    const clientId = draftEntry.beginSend();
    if (!clientId) return;
    const result = replyTo
      ? await act('interaction.respond', { id: replyTo, text: draft })
      : await act('message.send', {
          conversationId: c.id,
          text: draft,
          attachments: attachments.map((x) => x.id),
          mentions,
          quoteId: quote?.id,
          clientId,
          createTask: publishTask,
        });
    draftEntry.finishSend(composer, !!result);
    if (result) {
      closeMention();
      setShowMarkdown(false);
      onSent();
      requestAnimationFrame(() => input.current?.focus());
    }
  }
  return (
    <div
      className={`composer ${draggingFiles ? 'dragging-files' : ''}`}
      style={{ height: height + (attachments.length ? 96 : 0) }}
      onPaste={(e) => {
        closeMention();
        if (e.clipboardData.files.length) {
          e.preventDefault();
          void importFiles(Array.from(e.clipboardData.files));
        } else if (!e.clipboardData.getData('text/plain')) {
          e.preventDefault();
          void pasteClipboard();
        }
      }}
    >
      {draggingFiles && (
        <div className="file-drop-overlay">
          <Paperclip size={28} />
          <strong>松开鼠标，添加文件或文件夹</strong>
        </div>
      )}
      {attachmentError && <small role="alert">{attachmentError}</small>}
      {replyTo && (
        <div className="reply-target">
          <strong>{reply?.state === 'pending' ? '正在回复此请求' : '此请求已结束，请取消回复'}</strong>
          <small>回复仅交给提出此问题的 Agent</small>
          <IconButton
            title="取消回复请求"
            onClick={() => {
              draftEntry.edit({ replyTo: undefined, quote: undefined });
            }}
          >
            <X size={14} />
          </IconButton>
        </div>
      )}
      <div className="composer-tools">
        <div className="row">
          <IconButton title="添加图片或文件" disabled={!!replyTo} onClick={pickFiles}>
            <Paperclip size={21} />
          </IconButton>
          {c.kind === 'group' && !replyTo && (
            <IconButton
              title="@成员"
              active={mentionPicker}
              onClick={() => {
                setShowMarkdown(false);
                mentionRange.current = undefined;
                setMentionQuery('');
                setMentionIndex(0);
                setMentionPicker(!mentionPicker);
                requestAnimationFrame(() => input.current?.focus());
              }}
            >
              <AtSign size={21} />
            </IconButton>
          )}
          <Picker
            label="会话插件"
            appearance="chat-plugin-toggle"
            panelClass="chat-plugin-menu"
            caption={
              <>
                {selected.length ? (
                  selected.slice(0, 3).map((p) => <PluginLogo key={p.id} id={p.id} size={14} />)
                ) : (
                  <Puzzle size={14} />
                )}
                插件{selected.length > 3 && ' · ' + selected.length}
              </>
            }
          >
            {() => (
              <>
                {selectable.map((p) => (
                  <PluginSwitch
                    key={p.id}
                    label={p.name}
                    checked={!!c.pluginIds?.includes(p.id)}
                    onChange={(selected) =>
                      void act('plugin.select', { conversationId: c.id, id: p.id, selected })
                    }
                  >
                    <PluginLogo id={p.id} size={20} />
                    <span className="plugin-name">{p.name}</span>
                  </PluginSwitch>
                ))}
                {!selectable.length && <small>可在「插件」中开启要使用的插件。</small>}
                {running && <small>更改从下一轮执行生效。</small>}
              </>
            )}
          </Picker>
          <label className="publish-task-toggle" title="勾选后发送为任务；计划与执行由 Agent 安排">
            <input
              type="checkbox"
              checked={publishTask}
              disabled={!!replyTo || sending}
              onChange={(e) => {
                draftEntry.edit({ publishTask: e.target.checked });
              }}
            />
            发布任务
          </label>
        </div>
        <div className="composer-tools-right">
          <MarkdownToggle
            showMarkdown={showMarkdown}
            toggle={() => {
              setShowMarkdown(!showMarkdown);
              closeMention();
              if (showMarkdown) requestAnimationFrame(() => input.current?.focus());
            }}
          />
          {running && (
            <ComposerStop
              title={c.kind === 'group' ? '停止本群' : '停止'}
              label={c.kind === 'group' ? '停止本群' : '停止'}
              onClick={() => void act('run.stop', { conversationId: c.id })}
            />
          )}
          <ComposerGit
            workspace={c.workspace || contacts.find((member) => member.id === c.leaderId)?.workspace}
            act={act}
            openGit={openGit}
          />
        </div>
      </div>
      {mentionPicker && (
        <div className="mention-picker" role="listbox" id={`mentions-${c.id}`} aria-label="提及成员">
          <small>选择要提及的人</small>
          {mentionOptions.map((a, index) => (
            <button
              key={a.id}
              id={`mention-${a.id}`}
              role="option"
              aria-selected={index === mentionIndex}
              className={index === mentionIndex ? 'selected' : ''}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setMentionIndex(index)}
              onClick={() => selectMention(a.id)}
            >
              <Avatar value={a.avatar} size={28} />
              {a.name}
              {mentions.includes(a.id) && ' ✓'}
            </button>
          ))}
          {!mentionOptions.length && <p className="muted">没有匹配的群成员</p>}
        </div>
      )}
      {quote && (
        <div className="composer-quote">
          <Quote size={14} />
          <span>
            {quote.senderName}：{quote.text.slice(0, 100)}
          </span>
          <IconButton
            title="取消引用"
            onClick={() => {
              draftEntry.edit({ replyTo: undefined, quote: undefined });
            }}
          >
            <X size={14} />
          </IconButton>
        </div>
      )}
      {mentions.length > 0 && (
        <div className="mention-chips">
          {mentions.map((x) => (
            <button key={x} onClick={() => draftEntry.edit({ mentions: mentions.filter((a) => a !== x) })}>
              @{mentionName(x)} ×
            </button>
          ))}
        </div>
      )}
      {attachments.length > 0 && (
        <div className="draft-files">
          {attachments.map((a) => (
            <DraftFileCard
              key={a.id}
              attachment={a}
              act={act}
              remove={() => draftEntry.edit({ attachments: attachments.filter((x) => x.id !== a.id) })}
            />
          ))}
        </div>
      )}
      <ComposerEditor
        preview={showMarkdown}
        send={() => void send()}
        ref={input}
        aria-label="消息输入"
        aria-expanded={mentionPicker}
        aria-controls={mentionPicker ? `mentions-${c.id}` : undefined}
        aria-activedescendant={
          mentionPicker && mentionOptions[mentionIndex]
            ? `mention-${mentionOptions[mentionIndex].id}`
            : undefined
        }
        value={draft}
        onChange={(e) => {
          draftEntry.edit({ text: e.target.value });
          const event = e.nativeEvent as InputEvent;
          if (event.inputType?.startsWith('insertFromPaste')) closeMention();
          else if (!event.isComposing)
            detectMention(e.target.value, e.target.selectionStart, event.data ?? '');
        }}
        onCompositionStart={(e) => {
          compositionStart.current = e.currentTarget.selectionStart;
        }}
        onCompositionEnd={(e) => {
          const { value, selectionStart } = e.currentTarget;
          detectMention(
            value,
            selectionStart,
            e.data || value.slice(compositionStart.current, selectionStart),
          );
        }}
        onBlur={closeMention}
        onKeyDown={(e) => {
          if (mentionPicker) {
            if (e.key === 'Escape') {
              e.preventDefault();
              closeMention();
              return;
            }
            if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
              e.preventDefault();
              const next =
                (mentionIndex + (e.key === 'ArrowDown' ? 1 : -1) + mentionOptions.length) %
                Math.max(1, mentionOptions.length);
              setMentionIndex(next);
              document
                .getElementById(`mention-${mentionOptions[next]?.id}`)
                ?.scrollIntoView({ block: 'nearest' });
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              if (mentionOptions[mentionIndex]) selectMention(mentionOptions[mentionIndex].id);
              return;
            }
          }
        }}
        placeholder={
          replyTo
            ? '回复当前请求…'
            : !hasKey
              ? '配置模型服务后即可发送消息'
              : running
                ? '补充当前工作，或勾选“发布任务”安排新任务…'
                : '输入消息，和伙伴一起开始…'
        }
      />

      <div className="composer-bottom">
        <ComposerModels
          conversation={c}
          contacts={contacts}
          provider={provider}
          running={running}
          act={act}
        />
        <ComposerSend
          label={sending ? '保存中…' : publishTask && !replyTo ? '发布任务' : '发送'}
          disabled={
            sending ||
            importingFiles ||
            (!!replyTo && reply?.state !== 'pending') ||
            (!draft.trim() && !attachments.length)
          }
          onClick={() => void send()}
        />
      </div>
    </div>
  );
}
