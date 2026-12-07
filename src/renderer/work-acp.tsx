import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AcpComposer } from './acp-composer';
import { ModeTransition } from './work-mode-transition';
import { ChatDraftEntry } from './chat-drafts';
import type { AcpEnvironment, AcpSnapshot, TerminalRecord } from '../shared/workbench';
import { InstallProgress, ManualInstall, type Installation } from './cli-install';
import { MessageMarkdown } from './message-markdown';
import remarkGfm from 'remark-gfm';
import {
  SquareTerminal,
  Brain,
  ListChecks,
  MessageSquareText,
  ChevronRight,
  ChevronDown,
  GitCompareArrows,
} from 'lucide-react';
import { CopyableCode, CopyButton, HighlightedCode } from './copy-button';
import { ToolOutput } from './tool-output';
import type { Provider } from '../shared/types';
import type { WorkDocumentRequest } from './workspace-diff';
import type { AcpEntry, AcpImage, AcpTurnResult } from '../shared/workbench';
import { Modal } from './ui';
import './work-acp.css';
import { antigravityInstallUrl, workEngines, workInstallArgs, type WorkEngine } from '../shared/work-engines';
import { AcpTag, EngineMark } from './codex-mark';

const operationStates: Record<string, string> = {
  pending: '等待中',
  in_progress: '执行中',
  completed: '已完成',
  failed: '失败',
};
type Inspect = (request: WorkDocumentRequest) => void;

function InlineImage({ owner, image }: { owner: string; image: AcpImage }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let alive = true;
    void window.yispace.call<string>('terminal.acp.image', { id: owner, imageId: image.id })
      .then((value) => { if (alive) setSrc(value); })
      .catch(() => { if (alive) setSrc(undefined); });
    return () => { alive = false; };
  }, [owner, image.id]);
  return src ? <img className="acp-inline-image" src={src} alt={image.name} /> : <span>{image.name}</span>;
}

function entryImages(owner: string, entry: AcpEntry) {
  return entry.images?.map((image) => <InlineImage key={image.id} owner={owner} image={image} />);
}

function previewText(entry: AcpEntry, text = entry.text) {
  return text.trim() || entry.images?.map((image) => image.name).join('、') || '';
}

function Operation({ entry, inspect, owner }: { entry: AcpEntry; inspect: Inspect; owner: string }) {
  const tool = entry.kind === 'tool';
  const assistant = entry.kind === 'assistant';
  const Icon = tool ? SquareTerminal : assistant ? MessageSquareText : ListChecks;
  const title = entry.title || (tool ? '工具调用' : assistant ? '过程消息' : '工作计划');
  const output = [entry.text, entry.output !== entry.text && entry.output].filter(Boolean).join('\n');
  const caption = (
    <>
      <Icon size={15} />
      <span className={assistant ? 'operation-preview-label' : undefined} title={title}>{title}</span>
      {assistant && <span className="operation-preview">{previewText(entry, output)}</span>}
      {entry.status && (
        <small data-state={entry.status}>{operationStates[entry.status] ?? entry.status}</small>
      )}
    </>
  );
  const paths = [...new Set(entry.edits?.map((edit) => edit.path))];
  const files = paths.map((path) => (
    <button
      className="acp-edit-link"
      key={path}
      title={'对比 ' + path}
      onClick={() =>
        inspect({
          source: 'edit',
          title: path,
          path,
          operationId: entry.id,
          edits: entry.edits?.filter((e) => e.path === path),
        })
      }
    >
      <GitCompareArrows size={14} />
      <span>{path}</span>
      <small>查看对比</small>
    </button>
  ));
  return (
    <>
      {output.trim() || entry.images?.length ? (
        <details className="acp-operation">
          <summary className="acp-operation-row">
            {caption}
            <ChevronRight className="operation-chevron" size={13} />
          </summary>
          <div className={assistant ? 'acp-process-message' : undefined}>
            {entryImages(owner, entry)}
            {tool ? (
              output && <ToolOutput text={output} />
            ) : (
              <MessageMarkdown remarkPlugins={[remarkGfm]} components={{ pre: HighlightedCode }}>
                {output}
              </MessageMarkdown>
            )}
          </div>
        </details>
      ) : (
        <div className="acp-operation acp-operation-row">{caption}</div>
      )}
      {files}
    </>
  );
}

function ThoughtGroup({ entries, owner }: { entries: AcpEntry[]; owner: string }) {
  return (
    <details className="acp-operation acp-thought-group">
      <summary className="acp-operation-row">
        <Brain size={15} />
        <span className="operation-preview-label">思考过程</span>
        <span className="operation-preview">{entries.map((entry) => previewText(entry)).filter(Boolean).join(' · ')}</span>
        <small>{entries.length} 条</small>
        <ChevronRight className="operation-chevron" size={13} />
      </summary>
      <div className="acp-thought-lines">
        {entries.map((entry) => (
          <div className="acp-thought-line" key={entry.id}>
            {entryImages(owner, entry)}
            <MessageMarkdown remarkPlugins={[remarkGfm]} components={{ pre: HighlightedCode }}>
              {entry.text}
            </MessageMarkdown>
          </div>
        ))}
      </div>
    </details>
  );
}

type MessageBlock =
  | { message: AcpEntry; copyable?: boolean }
  | { operations: AcpEntry[]; currentTurn: boolean; outcome?: AcpTurnResult['status'] }
  | { error: string; promptId: string };
function messageBlocks(entries: AcpEntry[]): MessageBlock[] {
  const blocks: MessageBlock[] = [];
  let lastUser = -1;
  for (let i = entries.length - 1; i >= 0; i--)
    if (entries[i].kind === 'user') {
      lastUser = i;
      break;
    }
  let turnUser: AcpEntry | undefined;
  let turnUserIndex = -1;
  let turnEntries: AcpEntry[] = [];
  const finishTurn = () => {
    if (turnUser) blocks.push({ message: turnUser });
    const result = turnUser?.turnResult;

    let lastActivity = -1;
    for (let i = 0; i < turnEntries.length; i++)
      if (turnEntries[i].kind !== 'assistant') lastActivity = i;
    let finalAssistant = -1;
    for (let i = lastActivity + 1; i < turnEntries.length; i++)
      if (turnEntries[i].kind === 'assistant') finalAssistant = i;

    if (lastActivity < 0) {
      turnEntries.forEach((message, index) =>
        blocks.push({ message, copyable: index === turnEntries.length - 1 }),
      );
    } else {
      const activity = turnEntries.filter((_, index) => index !== finalAssistant);
      if (activity.length)
        blocks.push({ operations: activity, currentTurn: turnUserIndex === lastUser, outcome: result?.status });
      if (finalAssistant >= 0)
        blocks.push({ message: turnEntries[finalAssistant], copyable: true });
    }
    if (turnUser && result?.status === 'failed') blocks.push({ error: result.reason, promptId: turnUser.id });
  };
  for (const [index, entry] of entries.entries()) {
    if (entry.kind !== 'user') {
      turnEntries.push(entry);
      continue;
    }
    finishTurn();
    turnUser = entry;
    turnUserIndex = index;
    turnEntries = [];
  }
  finishTurn();
  return blocks;
}

function elapsedLabel(durationMs: number) {
  const totalSeconds = Math.floor(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours) return `${hours}小时 ${String(minutes).padStart(2, '0')}分 ${String(seconds).padStart(2, '0')}秒`;
  if (minutes) return `${minutes}分 ${String(seconds).padStart(2, '0')}秒`;
  return `${seconds}秒`;
}

function WorkingIndicator({ view, tool }: { view: AcpSnapshot; tool: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!view.working) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [view.working]);
  const elapsed = view.turnDurationMs ?? Math.max(0, now - (view.turnStartedAt ?? now));
  const outcome = view.lastTurnStatus;
  const label = outcome === 'failed' ? '意外终止' : outcome === 'cancelled' ? '已取消' : '已完成';
  return (
    <div className="acp-working-indicator" data-state={view.working ? 'working' : outcome} role="status">
      {view.working ? (
        <>
          <span className="acp-working-indicator__status-dot" aria-hidden="true" />
          <span className="acp-working-indicator__label">{tool} 正在工作中</span>
        </>
      ) : <span>{tool} {label}，</span>}
      <small className="acp-turn-time" aria-live="off">本轮用时 {elapsedLabel(elapsed)}</small>
      {view.working && (
        <span className="acp-working-indicator__dots" aria-hidden="true">
          {[0, 1, 2].map((index) => <span key={index} style={{ animationDelay: index * 160 + 'ms' }} />)}
        </span>
      )}
    </div>
  );
}

function OperationBatch({
  owner,
  entries,
  running,
  outcome,
  inspect,
}: {
  owner: string;
  entries: AcpEntry[];
  running: boolean;
  outcome?: AcpTurnResult['status'];
  inspect: Inspect;
}) {
  const [expanded, setExpanded] = useState(running);
  const title = running ? '思考与执行中' : outcome === 'failed' ? '思考与执行失败'
    : outcome === 'cancelled' ? '思考与执行已取消' : '思考与执行已完成';
  const rows: (AcpEntry | AcpEntry[])[] = [];
  for (const entry of entries) {
    const previous = rows.at(-1);
    if (entry.kind !== 'thought') rows.push(entry);
    else if (Array.isArray(previous)) previous.push(entry);
    else rows.push([entry]);
  }
  return (
    <section className="acp-batch" data-state={running ? 'working' : outcome}>
      <button
        className="batch-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <Brain size={14} />
        <span>{title}</span>
        <small>{entries.length} 条</small>
        <ChevronRight className={expanded ? 'turned' : ''} size={14} />
      </button>
      {expanded && (
        <div className="batch-items">
          {rows.map((row) =>
            Array.isArray(row) ? (
              <ThoughtGroup key={row[0].id} entries={row} owner={owner} />
            ) : (
              <Operation key={row.id} entry={row} inspect={inspect} owner={owner} />
            ),
          )}
        </div>
      )}
    </section>
  );
}

export function AcpSetup({
  initial,
  engine = 'codex',
  ready,
  close,
}: {
  initial: AcpEnvironment;
  engine?: WorkEngine;
  ready: () => void;
  close: () => void;
}) {
  const [env, setEnv] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [installation, setInstallation] = useState<Installation>();
  const [error, setError] = useState('');
  async function check(part?: 'cli' | 'adapter') {
    setBusy(true);
    setError('');
    if (part) setInstallation({ startedAt: performance.now(), complete: false });
    try {
      const next = await window.yispace.call<AcpEnvironment>(
        part ? 'terminal.acp.install' : 'terminal.acp.check',
        part ? { engine, part } : engine,
      );
      setEnv(next);
      if (next.cli && next.adapter) ready();
      else if (part && !next[part])
        setError('安装已结束，仍未检测到可运行的命令。请检查安装路径后重新检测。');
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      setInstallation(undefined);
    }
  }
  return (
    <Modal
      title={'配置 ' + workEngines[engine].name + ' ACP 环境'}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="workbench-form">
        {workEngines[engine].protocol === 'native' ? <section>
          <p>Antigravity CLI 内置 ACP。请按官方指南安装或更新，然后在终端运行 agy 完成登录。</p>
          <button onClick={() => void window.yispace.call('link.open', antigravityInstallUrl)}>打开安装指南</button>
        </section> : (['cli', 'adapter'] as const).map((part) => (
          <section key={part}>
            <div className="acp-setup-row">
              <strong>{workEngines[engine].name} {part === 'cli' ? 'CLI' : 'ACP'}</strong>
              {env[part] ? (
                <small>已就绪</small>
              ) : (
                <button disabled={busy || !env.npm} onClick={() => void check(part)}>
                  安装
                </button>
              )}
            </div>
            {!env[part] && <ManualInstall args={workInstallArgs(engine, part)!} failed={!!error} />}
          </section>
        ))}
        {workEngines[engine].cliPackage && !env.npm && (
          <p>
            请先安装 Node.js LTS（包含 npm）。
            <button onClick={() => void window.yispace.call('link.open', 'https://nodejs.org/en/download')}>
              下载 Node.js
            </button>
          </p>
        )}
        {installation && <InstallProgress installation={installation} label="命令行工具" />}
        {error && <p role="alert">{error}</p>}
        <button disabled={busy} onClick={() => void check()}>
          重新检测
        </button>
      </div>
    </Modal>
  );
}

export function AcpWorkspace({
  visible,
  position,
  record,
  reconnect,
  report,
  drafts,
  provider,
  inspect,
}: {
  visible: boolean;
  position: { acp?: number };
  provider: Provider;
  inspect: Inspect;
  record: TerminalRecord;
  reconnect: number;
  report: (text: string) => void;
  drafts: Map<string, ChatDraftEntry>;
}) {
  const [view, setView] = useState<AcpSnapshot>();
  const [setup, setSetup] = useState<AcpEnvironment>();
  const [opening, setOpening] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [entry] = useState(() => {
    const existing = drafts.get(record.id) ?? new ChatDraftEntry();
    drafts.set(record.id, existing);
    return existing;
  });
  const scroll = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const column = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  function isAtBottom(element: HTMLDivElement) {
    return element.scrollHeight - element.scrollTop - element.clientHeight < 64;
  }
  function followLatest() {
    pinned.current = true;
    position.acp = undefined;
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
    setAtBottom(true);
  }
  function scrollToBottom() {
    const element = scroll.current;
    if (!element) return;
    element.scrollTo({
      top: element.scrollHeight,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }
  useEffect(() => {
    let alive = true,
      revision = 0;
    const read = async (open = false) => {
      const version = ++revision;
      try {
        const result = await window.yispace.call<AcpSnapshot>(
          open ? 'terminal.acp.open' : 'terminal.acp.state',
          record.id,
        );
        if (alive && version === revision)
          setView(
            (previous) =>
              result ?? (previous && { ...previous, connected: false, working: false, queued: [], queuePaused: false }),
          );
      } catch (e) {
        if (!alive) return;
        report(String(e));
        if (open && !record.remoteEndpoint) {
          const env = await window.yispace.call<AcpEnvironment>('terminal.acp.check', record.engine).catch(() => undefined);
          if (alive && env && (!env.cli || !env.adapter)) setSetup(env);
        }
      } finally {
        if (open && alive) setOpening(false);
      }
    };
    setOpening(true);
    const off = window.yispace.onWorkUpdate((id) => {
      if (id === record.id) void read();
    });
    if (record.remoteEndpoint) void read().then(() => { if (alive) void read(true); });
    else void read(true);
    return () => {
      alive = false;
      off();
    };
  }, [record.id, record.engine, attempt, reconnect]);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element || !visible || !view?.connected) return;
    pinned.current = position.acp === undefined;
    element.scrollTop = position.acp ?? element.scrollHeight;
    setAtBottom(isAtBottom(element));
    // Images, replayed messages and a resized composer can change the bottom after the first layout.
    const observer = new ResizeObserver(() => {
      if (pinned.current && element.clientHeight) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    observer.observe(column.current!);
    return () => observer.disconnect();
  }, [visible, view?.connected, position]);
  useLayoutEffect(() => {
    if (visible && pinned.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [visible, view]);
  return (
    <section className="acp-workspace" aria-label={workEngines[record.engine].name + ' ACP 工作区'}>
      <div className="acp-transcript-wrap">
        {opening && !view?.connected && !view?.entries.length && <ModeTransition to="acp" phase="connect" tool={workEngines[record.engine].name} />}
        <div
          className="acp-transcript"
          ref={scroll}
          onScroll={(e) => {
            if (!visible || !view?.connected || !e.currentTarget.clientHeight) return;
            const atEnd = isAtBottom(e.currentTarget);
            position.acp = atEnd ? undefined : e.currentTarget.scrollTop;
            setAtBottom(atEnd);
            pinned.current = atEnd;
          }}
        >
          <div className="acp-column" ref={column}>
          {!view?.entries.length && (view?.connected || !opening) && (
            <div className="acp-welcome">
              <div className="mode-card-heading">
                <EngineMark engine={record.engine} size={28} />
                <AcpTag remote={!!record.remoteEndpoint} />
              </div>
              <h2>{view?.connected ? '在这个工作区开始编程' : 'ACP 未连接'}</h2>
              <p>{record.workspace}</p>
            </div>
          )}
          {messageBlocks(view?.entries ?? []).map((block) => {
            if ('error' in block) return (
              <p key={'error:' + block.promptId} role="alert" className="workbench-error acp-request-error">
                {block.error}
              </p>
            );
            if ('operations' in block) {
              const running = !!view?.working && block.currentTurn;
              return (
                <OperationBatch
                  key={block.operations[0].id + String(running)}
                  owner={record.id}
                  entries={block.operations}
                  running={running}
                  outcome={block.outcome}
                  inspect={inspect}
                />
              );
            }
            const entry = block.message;
            return entry.kind === 'assistant' ? (
              <article key={entry.id} className="acp-answer">
                <MessageMarkdown remarkPlugins={[remarkGfm]} components={{ pre: CopyableCode }}>
                  {entry.text}
                </MessageMarkdown>
                {entryImages(record.id, entry)}
                {block.copyable && <CopyButton value={entry.text} label="复制回答" />}
              </article>
            ) : (
              <div key={entry.id} className="acp-user-message">
                <div className="acp-user">{entry.text}{entryImages(record.id, entry)}</div>
              </div>
            );
          })}
          {view && (view.working || view.turnDurationMs !== undefined) && <WorkingIndicator view={view} tool={workEngines[record.engine].name} />}
          {view?.error && (
            <p role="alert" className="workbench-error">
              {view.error}
            </p>
          )}
          </div>
        </div>
        {!atBottom && (
          <button className="acp-scroll-bottom" aria-label="滚动到底部" onClick={scrollToBottom}>
            <ChevronDown size={16} />
            滚动到底部
          </button>
        )}
      </div>
      {setup && (
        <AcpSetup
          initial={setup}
          engine={record.engine}
          close={() => setSetup(undefined)}
          ready={() => {
            setSetup(undefined);
            report('');
            setAttempt(n => n + 1);
          }}
        />
      )}
      <div className="acp-compose acp-column">
        <AcpComposer
          draftEntry={entry}
          record={record}
          view={view}
          provider={provider}
          report={report}
          sent={followLatest}
        />
      </div>
    </section>
  );
}
