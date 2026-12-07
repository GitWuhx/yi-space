import { workEngines } from '../shared/work-engines';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Paperclip } from 'lucide-react';
import type { Provider, Attachment } from '../shared/types';
import type { AcpSnapshot, AcpOption, TerminalRecord } from '../shared/workbench';
import { attachmentSources } from './attachment-sources';
import { ChatDraftEntry } from './chat-drafts';
import { ComposerEditor, ComposerSend, ComposerStop } from './chat-composer';
import { ComposerModelBar, Picker } from './composer-controls';
import { DraftFileCard } from './file-card';
import { IconButton } from './ui';

export function AcpComposer({
  record,
  view,
  provider,
  draftEntry,
  report,
  sent,
}: {
  record: TerminalRecord;
  view?: AcpSnapshot;
  provider: Provider;
  draftEntry: ChatDraftEntry;
  report: (s: string) => void;
  sent: () => void;
}) {
  const { id } = record;
  const { draft, sending } = useSyncExternalStore(draftEntry.subscribe, draftEntry.read);
  const [importing, setImporting] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const importingRef = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    const textarea = input.current;
    if (!textarea) return;
    const resize = () => {
      const maxHeight = Math.min(360, Math.max(80, Math.floor(window.innerHeight * 0.42)));
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(textarea.scrollHeight, maxHeight)}px`;
      textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden';
    };
    resize();
    let width = textarea.parentElement?.getBoundingClientRect().width ?? 0;
    const observer = new ResizeObserver((entries) => {
      const nextWidth = entries[0]?.contentRect.width ?? width;
      if (nextWidth === width) return;
      width = nextWidth;
      resize();
    });
    if (textarea.parentElement) observer.observe(textarea.parentElement);
    window.addEventListener('resize', resize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, [draft.text]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const used = view?.usage;
  const percent = used ? Math.round((used.used * 100) / used.size) : undefined;
  const disabled = !view?.connected || sending || importing || configuring;
  const hasDraft = !!draft.text.trim() || draft.attachments.length > 0;
  const queueing = !!view?.working || !!view?.queued.length;
  function insert(text: string) {
    const current = draftEntry.read().draft.text;
    const a = input.current?.selectionStart ?? current.length,
      b = input.current?.selectionEnd ?? a;
    draftEntry.edit({ text: current.slice(0, a) + text + current.slice(b) });
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(a + text.length, a + text.length);
    });
  }
  async function attach(load: (remaining: number) => Promise<Attachment[]>) {
    if (importingRef.current || sending) return;
    importingRef.current = true;
    setImporting(true);
    try {
      const remaining = 10 - draftEntry.read().draft.attachments.length;
      const added = await load(remaining);
      const files = draftEntry.read().draft.attachments;
      if (files.length + added.length > 10) throw new Error('一条消息最多 10 个附件');
      if (added.length) draftEntry.edit({ attachments: [...files, ...added] });
    } catch (e) {
      if (mounted.current) report(String(e));
    } finally {
      importingRef.current = false;
      if (mounted.current) setImporting(false);
    }
  }
  function fromFiles(files: File[]) {
    return attach(async (remaining) => {
      if (files.length > remaining) throw new Error('一条消息最多 10 个附件');
      return window.yispace.call('attachment.import', await attachmentSources(files));
    });
  }
  async function send() {
    if (disabled || !hasDraft || !draftEntry.beginSend()) return;
    let accepted = false;
    try {
      await window.yispace.call('terminal.acp.send', {
        id,
        text: draft.text,
        attachments: draft.attachments.map((f) => f.id),
      });
      accepted = true;
      if (mounted.current) {
        if (!queueing) sent();
        input.current?.focus();
      }
    } catch (e) {
      if (mounted.current) report(String(e));
    } finally {
      draftEntry.finishSend(draft, accepted);
    }
  }
  const model = view?.options?.find((option) => option.kind === 'model');
  const effort = view?.options?.find((option) => option.kind === 'effort');
  const modelId = model?.value ?? record.acpModel;
  const reasoning = record.acpReasoningEffort === 'default' ? 'default'
    : effort?.value ?? record.acpReasoningEffort ?? 'default';
  async function configure(kind: AcpOption['kind'], value: string | null) {
    if (!value || disabled || queueing || value === (kind === 'model' ? modelId : reasoning)) return;
    const configId = kind === 'model' ? model?.id ?? 'model' : effort?.id ?? 'reasoning_effort';
    setConfiguring(true);
    try {
      await window.yispace.call('terminal.acp.configure', { id, configId, value });
    } catch (e) {
      if (mounted.current) report(String(e));
    } finally {
      if (mounted.current) setConfiguring(false);
    }
  }
  return (
    <div
      className="composer desktop-composer"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const path = e.dataTransfer.getData('application/x-yispace-path');
        if (path && e.dataTransfer.getData('application/x-yispace-directory')) insert(path + ' ');
        else if (path) void attach(() => window.yispace.call('attachment.import', [{ path }]));
        else if (e.dataTransfer.files.length) void fromFiles(Array.from(e.dataTransfer.files));
        else if (e.dataTransfer.getData('text/plain')) insert(e.dataTransfer.getData('text/plain'));
      }}
      onPaste={(e) => {
        if (e.clipboardData.files.length) {
          e.preventDefault();
          void fromFiles(Array.from(e.clipboardData.files));
        } else if (!e.clipboardData.getData('text/plain')) {
          e.preventDefault();
          void attach(async (remaining) => {
            const clip = await window.yispace.call<{ text?: string; attachments: Attachment[] }>(
              'attachment.clipboard',
              { remaining },
            );
            if (clip.text) insert(clip.text);
            return clip.attachments;
          });
        }
      }}
    >
      {!!view?.queued.length && (
        <div className="acp-queue" aria-label="指令队列" role="group">
          <details>
            <summary>{view.queuePaused ? '已暂停' : '待执行'} · {view.queued.length} 条指令</summary>
            <ol>
              {view.queued.map((item) => (
                <li key={item.id}>
                  <div className="acp-queue-item">
                    <span title={item.text}>{item.text}</span>
                    <button
                      type="button"
                      disabled={!view.connected || !!view.sendingNowId}
                      title={view.working ? '打断当前回合并立即发送这条指令' : '立即发送这条指令'}
                      onClick={() => void window.yispace
                        .call('terminal.acp.sendQueuedNow', { id, promptId: item.id })
                        .catch((e) => report(String(e)))}
                    >
                      {view.sendingNowId === item.id ? '正在打断…' : '立即发送'}
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          </details>
          {view.queuePaused && !view.working && (
            <button
              type="button"
              disabled={!view.connected}
              onClick={() => void window.yispace.call('terminal.acp.resumeQueue', id).catch((e) => report(String(e)))}
            >
              继续队列
            </button>
          )}
          <button
            type="button"
            onClick={() => void window.yispace.call('terminal.acp.clearQueue', id).catch((e) => report(String(e)))}
          >
            清空队列
          </button>
        </div>
      )}
      {!!draft.attachments.length && (
        <div className="draft-files">
          {draft.attachments.map((file) => (
            <DraftFileCard
              key={file.id}
              attachment={file}
              act={window.yispace.call}
              remove={() =>
                draftEntry.edit({ attachments: draft.attachments.filter((f) => f.id !== file.id) })
              }
            />
          ))}
        </div>
      )}
      <ComposerEditor
        ref={input}
        preview={false}
        send={() => void send()}
        aria-label="ACP 编程指令"
        placeholder="描述修改，或添加图片和文件…"
        value={draft.text}
        onChange={(e) => draftEntry.edit({ text: e.target.value })}
      />
      <div className="composer-bottom">
        <IconButton
          title="添加图片或文件"
          disabled={importing || sending || draft.attachments.length >= 10}
          onClick={() => void attach((remaining) => window.yispace.call('attachment.pick', { remaining }))}
        >
          <Paperclip size={17} />
        </IconButton>
        <Picker
          label="查看上下文用量"
          openOnHover
          appearance="context-trigger"
          showChevron={false}
          panelClass="context-details"
          caption={
            <span className="acp-usage">
              <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
                <circle cx="10" cy="10" r="8" fill="none" stroke="var(--line)" strokeWidth="2.5" />
                <circle
                  cx="10"
                  cy="10"
                  r="8"
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="2.5"
                  pathLength="100"
                  strokeDasharray={Math.min(percent ?? 0, 100) + ' 100'}
                  transform="rotate(-90 10 10)"
                />
              </svg>
            </span>
          }
        >
          {() => (
            <>
              <strong>上下文用量</strong>
              {used ? (
                <dl>
                  <dt>已使用</dt>
                  <dd>{used.used.toLocaleString()} tokens（{percent}%）</dd>
                  <dt>上下文上限</dt>
                  <dd>{used.size.toLocaleString()} tokens</dd>
                  <dt>剩余可用</dt>
                  <dd>{Math.max(0, used.size - used.used).toLocaleString()} tokens</dd>
                </dl>
              ) : (
                <p>等待适配器报告用量</p>
              )}
            </>
          )}
        </Picker>
        <ComposerModelBar
          provider={provider}
          protocol={workEngines[record.engine].protocol}
          nativeModels={model?.choices}
          effortChoices={record.engine !== 'codex' ? effort?.choices ?? [] : undefined}
          collapsible={false}
          model={modelId}
          effort={reasoning}
          disabled={disabled || queueing}
          onModel={(value) => void configure('model', value)}
          onEffort={(value) => void configure('effort', value)}
        />
        {view?.working && !hasDraft ? (
          <ComposerStop
            label="停止"
            title="停止生成"
            onClick={() =>
              void window.yispace.call('terminal.acp.cancel', id).catch((e) => report(String(e)))
            }
          />
        ) : (
          <ComposerSend
            label={queueing ? '排队' : '发送'}
            title={queueing ? '加入指令队列' : '发送指令'}
            disabled={disabled || !hasDraft}
            onClick={() => void send()}
          />
        )}
      </div>
    </div>
  );
}
