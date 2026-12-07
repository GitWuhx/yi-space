import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  Plus,
  FolderOpen,
  ChevronRight,
  ChevronDown,
  Files,
  GitBranch,
  History,
  Settings2,
  Search,
  RefreshCw,
  Square,
  Trash2,
  Copy,
  ClipboardPaste,
  TextSelect,
} from 'lucide-react';
import { workEngines, type WorkEngine } from '../shared/work-engines';
import type { Snapshot } from '../shared/types';
import type {
  TerminalRecord,
  TerminalProject,
  AcpEnvironment,
  WorkMode,
  TerminalBuffer,
  TerminalEvent,
  ToolEnvironment,
  TreeEntry,
} from '../shared/workbench';
import { ConfirmAction, Empty, IconButton, Modal, type Act } from './ui';
import { EnvironmentGuide } from './tool-environment';
import { Splitter, useSavedPanelWidth } from './chat-widgets';
import {
  ProjectList,
  ProjectForm,
  ModePicker,
  SessionMenu,
  type SessionMenuTarget,
  type SessionChoice,
} from './terminal-projects';
import { WorkspaceGit, WorkspaceSessions } from './workspace-panels';
import { WorkspaceDiff, type WorkDocumentRequest, type WorkDocument } from './workspace-diff';
import type { WorkTab } from './workspace-tabs';
import { WorkspaceDock } from './workspace-dock';
import { ModeTransition } from './work-mode-transition';
import { FilePreview } from './workspace-preview';
import { WorkspaceFileIcon } from './workspace-file-icon';
import { TerminalConfigPanel } from './terminal-config-panel';
import { compareListOrder } from '../shared/list-order';
import { AcpSetup, AcpWorkspace } from './work-acp';
import { ChatDraftEntry } from './chat-drafts';
import { attachmentSources } from './attachment-sources';
import type { Attachment } from '../shared/types';
import './terminal-projects.css';

function Tree({
  inspect,
  terminal,
  act,
  width,
  configurationSaved,
  records,
  open,
  resume,
}: {
  inspect: (request: WorkDocumentRequest) => void;
  terminal: TerminalRecord;
  act: Act;
  width: number;
  configurationSaved: () => void;
  records: TerminalRecord[];
  open: (t: TerminalRecord) => void;
  resume: (id: string) => Promise<void>;
}) {
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState<'files' | 'git' | 'sessions' | 'config'>('files');
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; path: string }>();
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!menu) return;
    const element = menuRef.current;
    element?.showPopover();
    element?.querySelector<HTMLButtonElement>('button')?.focus();
    const close = () => setMenu(undefined);
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [menu]);
  const contextMenu = (event: React.MouseEvent, path: string) => {
    event.preventDefault();
    setMenu({
      path,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 210)),
      y: Math.max(38, Math.min(event.clientY, window.innerHeight - 100)),
    });
  };
  return (
    <aside className="terminal-tree" style={{ width, maxWidth: 'none' }}>
      <header>
        <div className="terminal-file-tabs" role="tablist" aria-label="终端文件面板">
          {(
            [
              ['files', '文件', Files],
              ['git', '源代码管理', GitBranch],
              ['sessions', '会话', History],
              ['config', '配置文件', Settings2],
            ] as const
          ).filter(([key]) => key !== 'config' || terminal.engine === 'codex').map(([key, label, Icon]) => (
            <button
              key={key}
              role="tab"
              title={label}
              aria-label={label}
              aria-selected={tab === key}
              onClick={() => setTab(key)}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <IconButton
          title={
            { files: '刷新文件树', git: '刷新源代码管理', sessions: '刷新会话列表', config: '刷新配置列表' }[
              tab
            ]
          }
          onClick={() => setRevision((n) => n + 1)}
        >
          <RefreshCw size={15} />
        </IconButton>
      </header>
      {tab === 'git' ? (
        <WorkspaceGit
          key={terminal.workspace}
          workspace={terminal.workspace}
          revision={revision}
          inspect={inspect}
        />
      ) : tab === 'sessions' ? (
        <WorkspaceSessions
          record={terminal}
          records={records}
          revision={revision}
          open={open}
          resume={resume}
        />
      ) : tab === 'config' ? (
        <TerminalConfigPanel
          key={terminal.id}
          terminal={terminal}
          revision={revision}
          act={act}
          saved={configurationSaved}
        />
      ) : (
        <>
          <div className="terminal-workspace-path">
            <p title={terminal.workspace}>{terminal.workspace}</p>
            <IconButton
              title="打开工作区文件夹"
              onClick={() => void act('terminal.reveal', { id: terminal.id })}
            >
              <FolderOpen size={15} />
            </IconButton>
          </div>
          <label className="workspace-search">
            <Search size={14} />
            <input
              aria-label="搜索文件"
              placeholder="搜索文件或文件夹"
              type="search"
              maxLength={255}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <div className="tree-scroll">
            <TreeBranch
              key={terminal.id + revision}
              terminalId={terminal.id}
              path={terminal.workspace}
              query={query.trim()}
              act={act}
              openFile={(path) => inspect({ source: 'file', path, title: path })}
              contextMenu={contextMenu}
            />
          </div>
        </>
      )}
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            popover="auto"
            className="terminal-context-menu tree-context-menu"
            role="menu"
            aria-label="工作区文件菜单"
            style={{ left: menu.x, top: menu.y }}
            onToggle={(event) => {
              if (event.newState === 'closed') setMenu(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const items = Array.from(
                  menuRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [],
                );
                const index = items.indexOf(document.activeElement as HTMLButtonElement);
                items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
              }
            }}
          >
            <button
              role="menuitem"
              onClick={() => {
                void act('terminal.reveal', { id: terminal.id, path: menu.path });
                setMenu(undefined);
              }}
            >
              <FolderOpen size={15} />
              打开所在文件夹
            </button>
            <button
              role="menuitem"
              onClick={() => {
                void act('clipboard.write', menu.path);
                setMenu(undefined);
              }}
            >
              <Copy size={15} />
              复制路径
            </button>
          </div>,
          document.body,
        )}
    </aside>
  );
}
function TreeBranch({
  terminalId,
  openFile,
  query,
  path,
  act,
  contextMenu,
}: {
  terminalId: string;
  openFile: (path: string) => void;
  query?: string;
  path: string;
  act: Act;
  contextMenu: (event: React.MouseEvent, path: string) => void;
}) {
  const [entries, setEntries] = useState<TreeEntry[]>();
  const [expanded, setExpanded] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [truncated, setTruncated] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setEntries(undefined);
    setError('');
    setExpanded([]);
    const timer = setTimeout(
      () => {
        void window.yispace
          .call<{ entries: TreeEntry[]; truncated: boolean }>(
            query ? 'terminal.search' : 'terminal.tree',
            query ? { id: terminalId, query } : { id: terminalId, path },
          )
          .then((r) => {
            if (!cancelled) {
              setEntries(r.entries);
              setTruncated(r.truncated);
            }
          })
          .catch((e) => {
            if (!cancelled) setError(e.message);
          });
      },
      query ? 180 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [terminalId, path, query]);
  if (error) return <p role="alert">{error}</p>;
  if (!entries) return <small className="muted">读取文件夹…</small>;
  return (
    <div role="group">
      {entries.map((e) => (
        <div key={e.path}>
          <button
            className="tree-entry"
            draggable
            title={e.path}
            aria-expanded={e.directory ? expanded.includes(e.path) : undefined}
            onDragStart={(event) => {
              event.dataTransfer.setData('application/x-yispace-path', e.path);
              if (e.directory) event.dataTransfer.setData('application/x-yispace-directory', 'true');
              event.dataTransfer.setData('text/plain', e.path);
              event.dataTransfer.effectAllowed = 'copy';
            }}
            onClick={() => {
              if (!e.directory) openFile(e.path);
              else if (!e.link)
                setExpanded((old) =>
                  old.includes(e.path) ? old.filter((p) => p !== e.path) : [...old, e.path],
                );
            }}
            onContextMenu={(event) => contextMenu(event, e.path)}
          >
            {e.directory ? (
              expanded.includes(e.path) ? (
                <ChevronDown size={12} />
              ) : (
                <ChevronRight size={12} />
              )
            ) : (
              <span className="tree-spacer" />
            )}
            <WorkspaceFileIcon entry={e} open={expanded.includes(e.path)} />
            <span>
              {query ? e.path.slice(path.length).replace(/^[\\/\\\\]/, '') : e.name}
              {e.link ? ' ↗' : ''}
            </span>
          </button>
          {e.directory && expanded.includes(e.path) && (
            <div className="tree-nested">
              <TreeBranch
                openFile={openFile}
                terminalId={terminalId}
                path={e.path}
                act={act}
                contextMenu={contextMenu}
              />
            </div>
          )}
        </div>
      ))}
      {!entries.length && <small className="muted">{query ? '未找到匹配项' : '空文件夹'}</small>}
      {truncated && <p>{query ? '已达到搜索范围上限，请缩小关键词范围' : '仅显示前 2000 项。'}</p>}
    </div>
  );
}
function TerminalView({
  visible,
  position,
  record,
  fontSize,
  report,
}: {
  visible: boolean;
  position: { terminal?: number };
  record: TerminalRecord;
  fontSize: number;
  report: (error: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | undefined>(undefined);
  const resizeTerminal = useRef<(() => void) | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [startFailed, setStartFailed] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const menuRef = useRef<HTMLDivElement>(null);
  const copy = async () => {
    const selection = terminal.current?.getSelection();
    if (!selection) return;
    try {
      await window.yispace.call('clipboard.write', selection);
    } catch (error) {
      report(error instanceof Error ? error.message : '复制失败');
    }
  };
  const pastePaths = async (target: Terminal, paths: string[]) => {
    // One bracketed paste per image lets the Codex composer attach it independently.
    for (const path of paths) {
      const quoted = await window.yispace.call<string>('terminal.paths', [path]);
      if (target !== terminal.current) return;
      target.paste(
        /\.(png|jpe?g|webp|gif|bmp)$/i.test(path) && target.modes.bracketedPasteMode ? path : quoted,
      );
    }
    target.focus();
  };
  const paste = async () => {
    const target = terminal.current;
    if (!target) return;
    try {
      const clip = await window.yispace.call<{ paths?: string[]; text?: string }>('clipboard.terminal');
      if (terminal.current !== target) return;
      if (clip.paths?.length) await pastePaths(target, clip.paths);
      else if (clip.text) {
        if (clip.text.length > 99000) throw new Error('粘贴内容过长，请分段粘贴');
        target.paste(clip.text);
      }
      target.focus();
    } catch (error) {
      report(error instanceof Error ? error.message : '粘贴失败');
    }
  };
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const outside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(undefined);
    };
    const close = () => setMenu(undefined);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);
  useEffect(() => {
    let alive = true,
      initialized = false,
      sequence = 0;
    const pending: TerminalEvent[] = [];
    const xterm = new Terminal({
      cursorBlink: true,
      fontFamily: 'Cascadia Mono, Consolas, monospace',
      fontSize,
      scrollback: 5000,
      allowProposedApi: false,
      allowTransparency: false,
      minimumContrastRatio: 4.5,
      rightClickSelectsWord: false,
    });
    const fit = new FitAddon();
    xterm.loadAddon(fit);
    xterm.open(host.current!);
    terminal.current = xterm;
    const selection = xterm.onSelectionChange(() => setHasSelection(xterm.hasSelection()));
    const colors = () => {
      const css = getComputedStyle(document.documentElement);
      xterm.options.theme = {
        background: css.getPropertyValue('--bg').trim(),
        foreground: css.getPropertyValue('--text').trim(),
        cursor: css.getPropertyValue('--text').trim(),
        selectionBackground: document.documentElement.dataset.theme === 'light' ? '#b9d8fb' : '#40576e',
      };
    };
    colors();
    const mutation = new MutationObserver(colors);
    mutation.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const resize = () => {
      if (!host.current?.clientWidth || !host.current.clientHeight) return;
      fit.fit();
      if (initialized)
        void window.yispace
          .call('terminal.resize', {
            id: record.id,
            cols: Math.max(20, xterm.cols),
            rows: Math.max(5, xterm.rows),
          })
          .catch((e) => report(e.message));
    };
    resize();
    resizeTerminal.current = resize;
    const observer = new ResizeObserver(resize);
    observer.observe(host.current!);
    const unsubscribe = window.yispace.onTerminal((e) => {
      if (e.id !== record.id) return;
      if (!initialized) {
        pending.push(e);
        return;
      }
      if (e.sequence > sequence) {
        sequence = e.sequence;
        xterm.write(e.data);
      }
    });
    const input = xterm.onData((data) => {
      if (initialized)
        void window.yispace.call('terminal.write', { id: record.id, data }).catch((e) => report(e.message));
    });
    xterm.attachCustomKeyEventHandler((event) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'v') {
        event.preventDefault();
        if (event.type === 'keydown' && !event.repeat && initialized) void paste();
        return false;
      }
      if (
        event.key !== 'Enter' ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.isComposing ||
        event.keyCode === 229
      )
        return true;
      event.preventDefault();
      if (event.type === 'keydown') {
        // ConPTY Win32 input: VK_RETURN, scan 28, CR, key down/up, SHIFT_PRESSED, repeat 1.
        xterm.input('\x1b[13;28;13;1;16;1_\x1b[13;28;13;0;16;1_', true);
      }
      return false;
    });
    void window.yispace
      .call<TerminalBuffer>('terminal.open', {
        id: record.id,
        cols: Math.max(20, xterm.cols),
        rows: Math.max(5, xterm.rows),
      })
      .then((buffer) => {
        if (!alive) return;
        sequence = buffer.sequence;
        setTruncated(buffer.truncated);
        xterm.write(buffer.data, () => { if (alive) setReady(true); });
        initialized = true;
        for (const e of pending)
          if (e.sequence > sequence) {
            sequence = e.sequence;
            xterm.write(e.data);
          }
        pending.length = 0;
        resize();
        if (host.current?.closest('.dock-group')?.getAttribute('data-active') === 'true') xterm.focus();
      })
      .catch((e) => {
        if (alive) {
          setStartFailed(true);
          report(e.message);
        }
      });
    return () => {
      alive = false;
      unsubscribe();
      input.dispose();
      selection.dispose();
      observer.disconnect();
      mutation.disconnect();
      xterm.dispose();
      terminal.current = undefined;
      resizeTerminal.current = undefined;
    };
  }, [record.id]);
  useLayoutEffect(() => {
    const xterm = terminal.current;
    if (!visible || !ready || !xterm) return;
    resizeTerminal.current?.();
    if (position.terminal === undefined) xterm.scrollToBottom();
    else xterm.scrollToLine(position.terminal);
    const listener = xterm.onScroll(() => {
      const buffer = xterm.buffer.active;
      position.terminal = buffer.viewportY < buffer.baseY ? buffer.viewportY : undefined;
    });
    return () => listener.dispose();
  }, [visible, ready, position]);
  useEffect(() => {
    if (terminal.current && terminal.current.options.fontSize !== fontSize) {
      terminal.current.options.fontSize = fontSize;
      resizeTerminal.current?.();
    }
  }, [fontSize]);
  const drop = async (event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const tree = event.dataTransfer.getData('application/x-yispace-path');
    const target = terminal.current;
    if (!target) return;
    try {
      const files = Array.from(event.dataTransfer.files);
      const paths = tree ? [tree] : files.map((f) => window.yispace.filePath(f));
      if (paths.some((path) => !path)) {
        const saved = await window.yispace.call<Attachment[]>(
          'attachment.import',
          await attachmentSources(files),
        );
        await pastePaths(
          target,
          saved.map((a) => a.path),
        );
      } else if (paths.length) await pastePaths(target, paths);
    } catch (e) {
      report(String(e));
    }
  };
  return (
    <div
      className="terminal-surface"
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes('Files') ||
          e.dataTransfer.types.includes('application/x-yispace-path')
        ) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={(e) => void drop(e)}
    >
      <div className="terminal-clipboard-actions" role="toolbar" aria-label="终端复制粘贴">
        <small title="直接拖动选中文字；程序接管鼠标时，可按住 Shift 拖动选择">Shift + 拖动选择</small>
        <button
          title="复制选中内容"
          aria-label="复制终端选中内容"
          disabled={!hasSelection}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void copy()}
        >
          <Copy size={14} />
          复制
        </button>
        <button
          title="粘贴文本、图片或文件"
          aria-label="粘贴到终端"
          disabled={!ready}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void paste()}
        >
          <ClipboardPaste size={14} />
          粘贴
        </button>
        <button
          title="全选终端内容"
          aria-label="全选终端内容"
          disabled={!ready}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            terminal.current?.selectAll();
            terminal.current?.focus();
          }}
        >
          <TextSelect size={14} />
          全选
        </button>
      </div>
      {!ready && !startFailed && <div className="terminal-starting">正在启动或连接终端…</div>}
      {truncated && <small className="terminal-notice">仅保留最近的终端输出，原生会话记录独立保存。</small>}
      <div
        ref={host}
        className="xterm-host"
        aria-label="PowerShell 终端"
        onPasteCapture={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void paste();
        }}
        onMouseDownCapture={(event) => {
          if (event.button === 2) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onContextMenuCapture={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setMenu({
            x: Math.max(8, Math.min(event.clientX, window.innerWidth - 188)),
            y: Math.max(38, Math.min(event.clientY, window.innerHeight - 122)),
          });
        }}
      />
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            className="terminal-context-menu"
            role="menu"
            aria-label="终端菜单"
            style={{ left: menu.x, top: menu.y }}
            onContextMenu={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              if (event.key === 'Escape' || event.key === 'Tab') {
                setMenu(undefined);
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  terminal.current?.focus();
                }
              } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const items = Array.from(
                  menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [],
                );
                const index = items.indexOf(document.activeElement as HTMLButtonElement);
                items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
              }
            }}
          >
            <button
              role="menuitem"
              disabled={!hasSelection}
              onClick={() => {
                void copy();
                setMenu(undefined);
                terminal.current?.focus();
              }}
            >
              <Copy size={15} />
              复制
            </button>
            <button
              role="menuitem"
              disabled={!ready}
              onClick={() => {
                void paste();
                setMenu(undefined);
              }}
            >
              <ClipboardPaste size={15} />
              粘贴
            </button>
            <button
              role="menuitem"
              disabled={!ready}
              onClick={() => {
                terminal.current?.selectAll();
                setMenu(undefined);
                terminal.current?.focus();
              }}
            >
              <TextSelect size={15} />
              全选
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}

export function TerminalPage({ state, act, active, target }: { state: Snapshot; act: Act; active: boolean; target?: { id: string } }) {
  const list = useSavedPanelWidth(state.settings, act, 'terminalList', 230);
  const tree = useSavedPanelWidth(state.settings, act, 'terminalTree', 230, {
    min: 160,
    max: 420,
    fraction: 0.25,
  });
  const [revealCount, setRevealCount] = useState(0);
  const [sessionMenu, setSessionMenu] = useState<SessionMenuTarget>();
  const [renaming, setRenaming] = useState<{ id: string; document?: boolean }>();
  const [name, setName] = useState('');
  const showMenu = (e: React.MouseEvent, record: TerminalRecord) => {
    e.preventDefault();
    setSessionMenu({
      record,
      x: Math.max(4, Math.min(e.clientX, innerWidth - 180)),
      y: Math.max(4, Math.min(e.clientY, innerHeight - 258)),
    });
  };
  const [projectForm, setProjectForm] = useState<boolean | TerminalProject>(false);
  const [focusedProject, setFocusedProject] = useState('');
  const [picker, setPicker] = useState<TerminalProject>();
  const [restore, setRestore] = useState<{ project: TerminalProject; engine: WorkEngine }>();
  const [resumeId, setResumeId] = useState('');
  const [resumeError, setResumeError] = useState('');
  const [visited, setVisited] = useState(active);
  const drafts = useRef(new Map<string, ChatDraftEntry>());
  const positions = useRef(new Map<string, { acp?: number; terminal?: number }>());
  const selected = state.settings.terminalTabs?.selected;
  const [openDocuments, setOpenDocuments] = useState<WorkDocument[]>([]);
  const [documentKey, setDocumentKey] = useState('');
  const activeDocument = openDocuments.find(
    (tab) => tab.key === documentKey && state.terminals.some((t) => t.id === tab.owner),
  );
  const record = state.terminals.find((t) => t.id === selected);
  const panelRecord =
    (activeDocument && state.terminals.find((t) => t.id === activeDocument.owner)) || record;
  function inspect(request: WorkDocumentRequest, owner = panelRecord?.id) {
    if (!owner) return;
    const key = JSON.stringify([
      owner,
      request.source,
      request.operationId,
      request.repo,
      request.commit,
      request.path,
      !!request.staged,
    ]);
    const file = request.path?.split(/[\\/]/).pop();
    const label = file ? file + (request.staged ? ' · 已暂存' : '') : request.title;
    setOpenDocuments((tabs) =>
      tabs.some((tab) => tab.key === key)
        ? tabs.map((tab) => (tab.key === key ? { ...tab, ...request } : tab))
        : [...tabs, { ...request, key, owner, label }],
    );
    setDocumentKey(key);
  }
  const projects = state.terminalProjects.slice().sort(compareListOrder);
  const project = projects.find((p) => p.id === (panelRecord?.projectId ?? focusedProject)) ?? projects[0];
  const tabs = (state.settings.terminalTabs?.ids ?? []).flatMap(
    (id) => state.terminals.find((t) => t.id === id) ?? [],
  );
  const documents = openDocuments.filter((tab) => state.terminals.some((t) => t.id === tab.owner));
  const documentTab = (document: WorkDocument): WorkTab => ({
    key: document.key,
    title: document.title,
    label: document.label + (document.modified ? ' •' : ''),
    document,
  });
  const workTabs: WorkTab[] = tabs.flatMap((record) => [
    { key: record.id, label: record.name, title: record.workspace + ' · ' + record.name, record },
    ...documents.filter((d) => d.owner === record.id).map(documentTab),
  ]);
  // A file can outlive its session tab. Keep it beside the same surviving
  // neighbours when a range of tabs (including the owner) is closed.
  const previousOrder = useRef<string[]>([]);
  const orphaned = documents.filter((d) => !tabs.some((t) => t.id === d.owner));
  for (const document of orphaned) {
    const at = previousOrder.current.indexOf(document.key);
    const next =
      at < 0
        ? undefined
        : previousOrder.current.slice(at + 1).find((key) => workTabs.some((t) => t.key === key));
    workTabs.splice(
      next ? workTabs.findIndex((t) => t.key === next) : workTabs.length,
      0,
      documentTab(document),
    );
  }
  useLayoutEffect(() => {
    previousOrder.current = workTabs.map((t) => t.key);
    for (const id of positions.current.keys()) if (!previousOrder.current.includes(id)) positions.current.delete(id);
  });
  function closeTabs(keys: string[], group = workTabs) {
    const closing = new Set(keys);
    const modified = documents.filter((tab) => closing.has(tab.key) && tab.modified);
    if (modified.length && !window.confirm('放弃未保存的修改并关闭 ' + modified.map((tab) => tab.label).join('、') + '？')) return;
    const current = activeDocument?.key ?? selected;
    const remainingInGroup = group.some(tab => !closing.has(tab.key));
    const ordered = remainingInGroup && group.some(tab => tab.key === current) ? group : workTabs;
    const at = ordered.findIndex((t) => t.key === current);
    const next =
      current && closing.has(current)
        ? (ordered
            .slice(0, at)
            .reverse()
            .find((t) => !closing.has(t.key)) ?? ordered.slice(at + 1).find((t) => !closing.has(t.key)))
        : ordered[at];
    const sessionIds = tabs.filter((t) => closing.has(t.id)).map((t) => t.id);
    setOpenDocuments((old) => old.filter((t) => !closing.has(t.key)));
    setDocumentKey(next?.document?.key ?? '');
    if (sessionIds.length || (next?.record && next.key !== selected))
      void act('terminal.tabs.close', { ids: sessionIds, select: next?.record?.id });
    if (sessionMenu && closing.has(sessionMenu.record.id)) setSessionMenu(undefined);
  }
  const [environment, setEnvironment] = useState<ToolEnvironment>();
  const [error, setError] = useState('');
  const [epochs, setEpochs] = useState<Record<string, number>>({});
  function reconnectView(id: string) {
    setEpochs(old => ({ ...old, [id]: (old[id] ?? 0) + 1 }));
  }
  const [checking, setChecking] = useState(false);
  const [remoteProject, setRemoteProject] = useState<TerminalProject>();
  const [remoteError, setRemoteError] = useState('');
  const [newSessionId, setNewSessionId] = useState<string>();
  const [setup, setSetup] = useState<{ engine: WorkEngine; env: AcpEnvironment; proceed: () => void }>();
  async function withAcp(engine: WorkEngine, proceed: () => void | Promise<void>) {
    setChecking(true);
    try {
      const env = await window.yispace.call<AcpEnvironment>('terminal.acp.check', engine);
      if (env.cli && env.adapter) await proceed();
      else setSetup({ engine, env, proceed });
    } catch (e) {
      setError(String(e));
    } finally {
      setChecking(false);
    }
  }
  function openTab(t: TerminalRecord) {
    setDocumentKey('');
    setError('');
    if (t.id === selected) {
      setRevealCount((n) => n + 1);
      const process = state.terminalProcesses.find(p => p.id === t.id);
      if (t.mode === 'acp' && (!process || process.status === 'exited')) reconnectView(t.id);
    } else {
      void act('terminal.tab', { action: 'open', id: t.id });
    }
  }
  useEffect(() => {
    if (!target) return;
    const session = state.terminals.find(t => t.id === target.id && t.mode === 'acp');
    if (session) openTab(session);
  }, [target]);
  async function createSession(project: TerminalProject, mode: WorkMode, engine: WorkEngine, sessionId?: string,
    remote?: {endpoint:string;apiKey:string}) {
    setChecking(true);
    try {
      const record = await window.yispace.call<TerminalRecord>('terminal.session.create', {
        projectId: project.id,
        engine,
        mode,
        sessionId,
        remote,
      });
      if (!sessionId && mode === 'terminal') setNewSessionId(record.id);
      setFocusedProject(record.projectId!);
      setDocumentKey('');
      setRestore(undefined);
      setRemoteProject(undefined);
      setError('');
    } catch (e) {
      if (remote) setRemoteError(String(e));
      else if (sessionId && restore) setResumeError(String(e));
      else setError(String(e));
    } finally {
      setChecking(false);
    }
  }
  function choose(project: TerminalProject, choice: SessionChoice, engine: WorkEngine) {
    setPicker(undefined);
    setFocusedProject(project.id);
    if (choice === 'remote') {
      setRemoteError('');
      setRemoteProject(project);
      return;
    }
    if (choice === 'resume') {
      setResumeId('');
      setResumeError('');
      setRestore({ project, engine });
      return;
    }
    void createSession(project, choice, engine);
  }
  const [transition, setTransition] = useState<{ id: string; to: WorkMode }>();
  const previous = useRef({ id: selected, mode: record?.mode ?? 'terminal' });
  const animationEnd = useRef<ReturnType<typeof setTimeout>>(undefined);
  useLayoutEffect(() => {
    const mode = record?.mode ?? 'terminal';
    if (previous.current.id === selected && selected && previous.current.mode !== mode) {
      clearTimeout(animationEnd.current);
      setTransition({ id: selected, to: mode });
      animationEnd.current = setTimeout(() => setTransition(undefined), 680);
    } else if (previous.current.id !== selected) {
      clearTimeout(animationEnd.current);
      setTransition(undefined);
    }
    previous.current = { id: selected, mode };
  }, [selected, record?.mode]);
  useEffect(() => () => clearTimeout(animationEnd.current), []);
  function changeMode(mode: WorkMode) {
    if (!record || ((record.mode ?? 'terminal') === mode && !process?.pendingMode)) return;
    const change = async () => {
      setChecking(true);
      clearTimeout(animationEnd.current);
      if (mode !== (record.mode ?? 'terminal')) setTransition({ id: record.id, to: mode });
      try {
        const result = await window.yispace.call<TerminalRecord>('terminal.switch', { id: record.id, mode });
        if ((result.mode ?? 'terminal') !== mode || mode === (record.mode ?? 'terminal'))
          setTransition(undefined);
        setError('');
      } catch (e) {
        setTransition(undefined);
        setError(String(e));
      } finally {
        setChecking(false);
      }
    };
    if (mode === 'acp') void withAcp(record.engine, change);
    else void change();
  }
  const [confirm, setConfirm] = useState<
    { action: 'stop' | 'delete'; target: TerminalRecord } | { action: 'deleteProject'; target: TerminalProject }
  >();
  const projectDeletion = confirm?.action === 'deleteProject';
  const affectedIds = new Set(projectDeletion
    ? state.terminals.filter(t => t.projectId === confirm.target.id).map(t => t.id)
    : confirm ? [confirm.target.id] : []);
  const unsaved = documents.filter(doc => affectedIds.has(doc.owner) && doc.modified);
  const [restart, setRestart] = useState<{ id: string; name: string }>();
  const [restarting, setRestarting] = useState(false);
  const refresh = () =>
    void window.yispace
      .call<ToolEnvironment>('tools.inspect', true)
      .then(setEnvironment)
      .catch((e) => setError(e.message));
  useEffect(() => {
    if (active) {
      setVisited(true);
      refresh();
    }
  }, [active]);
  const process = state.terminalProcesses.find((t) => t.id === selected);
  const running = process?.status === 'running';
  useEffect(() => {
    if (newSessionId && state.terminalProcesses.some(p => p.id === newSessionId && p.status !== 'starting'))
      setNewSessionId(undefined);
  }, [newSessionId, state.terminalProcesses]);
  const add = () => {
    if (project) setPicker(project);
    else setProjectForm(true);
  };
  return (
    <div className="workbench terminal-page" hidden={!active}>
      <aside className="workbench-list" style={{ width: list.width }}>
        <ProjectList
          showMenu={showMenu}
          revealCount={revealCount}
          projects={projects}
          selected={panelRecord}
          terminals={state.terminals}
          busy={checking}
          addProject={() => setProjectForm(true)}
          editProject={setProjectForm}
          deleteProject={target => setConfirm({ action: 'deleteProject', target })}
          choose={choose}
          open={openTab}
          act={act}
          processes={new Map(state.terminalProcesses.map((p) => [p.id, p]))}
        />
        <footer>
          <small>Windows · PowerShell</small>
          <button onClick={refresh}>检测环境</button>
        </footer>
      </aside>
      <Splitter {...list.splitter} label="调整终端列表宽度" />
      <section className="workbench-main">
        {(error || process?.error) && (
          <p role="alert" className="workbench-error">
            {error || process?.error}
            {error && <button onClick={() => setError('')}>关闭</button>}
          </p>
        )}
        <div className="terminal-body">
          <WorkspaceDock
            tabs={workTabs}
            selected={activeDocument?.key ?? selected}
            open={tab => tab.record ? openTab(tab.record) : setDocumentKey(tab.key)}
            close={closeTabs}
            deleteSession={target => setConfirm({ action: 'delete', target })}
            rename={tab => {
              setName(tab.document?.label ?? tab.label);
              setRenaming({ id: tab.key, document: !!tab.document });
            }}
            reorderSessions={(id, targetId) => void act('terminal.tab', { action: 'move', id, targetId })}
            sessionId={tab => (tab?.record ?? state.terminals.find(t => t.id === tab?.document?.owner))?.sessionId}
            empty={
              <Empty
                title={project ? '打开项目会话' : '创建第一个项目'}
                detail={project ? project.workspace : '为项目选择本地工作目录'}
              >
                <button className="primary" onClick={add}>
                  <Plus size={16} />
                  {project ? '新建会话' : '创建项目'}
                </button>
              </Empty>
            }
            render={(tab, shown) => {
              if (!visited) return null;
              const doc = tab.document;
              if (doc) return doc.source === 'file' ? (
                <FilePreview tab={doc} hidden={false}
                  onModified={modified => setOpenDocuments(old =>
                    old.map(item => item.key === doc.key ? { ...item, modified } : item))}
                />
              ) : <WorkspaceDiff tab={doc} />;
              const record = tab.record!;
              const position = positions.current.get(record.id) ?? {};
              positions.current.set(record.id, position);
              const visible = active && shown;
              if (!visible) { delete position.acp; delete position.terminal; }
              const canStart = !!(environment?.windows && environment.powershell && environment[workEngines[record.engine].cliPath]);
              const process = state.terminalProcesses.find(t => t.id === record.id);
              return (
                <div className="work-session-view">
                  {record.mode === 'acp' ? (
                    <AcpWorkspace
                      visible={visible}
                      position={position}
                      key={record.id}
                      reconnect={epochs[record.id] ?? 0}
                      record={record}
                      provider={state.provider}
                      inspect={request => inspect(request, record.id)}
                      drafts={drafts.current}
                      report={setError}
                    />
                  ) : canStart ? (
                    <TerminalView
                      visible={visible}
                      position={position}
                      key={epochs[record.id] ?? 0}
                      record={record}
                      fontSize={state.settings.terminalFontSize ?? 16}
                      report={setError}
                    />
                  ) : (
                    <EnvironmentGuide environment={environment} kind="terminal" engine={record.engine} refresh={refresh} act={act} />
                  )}
                  {newSessionId === record.id && record.mode !== 'acp' && (!process || process.status === 'starting') &&
                    (canStart || (!environment && !error)) && (
                      <ModeTransition to="terminal" phase="create" />
                    )}
                  {transition?.id === record.id && <ModeTransition to={transition.to} />}
                </div>
              );
            }}
          />
          {panelRecord && visited && <>
              <Splitter {...tree.splitter} reverse label="调整工作区文件宽度" />
              <Tree
                inspect={inspect}
                key={panelRecord.id}
                records={state.terminals}
                open={openTab}
                resume={async (id) => {
                  if (project) await createSession(project, 'terminal', 'codex', id);
                }}
                terminal={panelRecord}
                act={act}
                width={tree.width}
                configurationSaved={() => setRestart({ id: panelRecord.id, name: panelRecord.name })}
              />
          </>}
        </div>
        {!activeDocument && record && (
          <footer className="session-actions">
            <div className="session-modes" role="group" aria-label="会话模式">
              {record.remoteEndpoint ? <small>远程桌面端</small> : workEngines[record.engine].switchModes ? (['terminal', 'acp'] as const).map((mode) => (
                <button
                  key={mode}
                  disabled={checking}
                  aria-pressed={(record.mode ?? 'terminal') === mode}
                  aria-label={mode === 'acp' ? '切换到桌面端' : '切换到终端'}
                  onClick={() => changeMode(mode)}
                >
                  {mode === 'acp' ? '桌面端模式' : '终端模式'}
                </button>
              )) : <small>{record.mode === 'acp' ? '桌面端模式' : '终端模式'}</small>}
            </div>
            {process?.pendingMode && (
              <small role="status">
                执行完成后切换到{process.pendingMode === 'acp' ? '桌面端' : '终端'}
              </small>
            )}
            <IconButton
              title="重新连接终端"
              onClick={() => {
                setError('');
                reconnectView(record.id);
              }}
            >
              <RefreshCw size={15} />
            </IconButton>
            <IconButton title="停止终端" disabled={!running} onClick={() => setConfirm({ action: 'stop', target: record })}>
              <Square size={14} />
            </IconButton>
            <IconButton title="移除终端" onClick={() => setConfirm({ action: 'delete', target: record })}>
              <Trash2 size={15} />
            </IconButton>
          </footer>
        )}
      </section>
      {sessionMenu && (
        <SessionMenu
          target={sessionMenu}
          dismiss={() => setSessionMenu(undefined)}
          select={(action) => {
            const t = sessionMenu.record;
            setSessionMenu(undefined);
            if (action === 'rename') {
              setName(t.name);
              setRenaming(t);
            } else if (action === 'close') closeTabs([t.id]);
            else if (action === 'delete') setConfirm({ action: 'delete', target: t });
            else if (action === 'restart')
              void act('terminal.restart', t.id).then((ok) => {
                if (ok) reconnectView(t.id);
              });
            else void act('terminal.session.order', { id: t.id, position: action });
          }}
        />
      )}
      {renaming && (
        <Modal title={renaming.document ? '重命名标签' : '重命名会话'} onClose={() => setRenaming(undefined)}>
          <form
            className="workbench-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (renaming.document) {
                setOpenDocuments((old) =>
                  old.map((t) => (t.key === renaming.id ? { ...t, label: name.trim() } : t)),
                );
                setRenaming(undefined);
              } else if (await act('terminal.session.rename', { id: renaming.id, name }))
                setRenaming(undefined);
            }}
          >
            <label>
              {renaming.document ? '标签名称' : '会话名称'}
              <input
                autoFocus
                maxLength={80}
                value={name}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button className="primary" disabled={!name.trim()}>
              保存
            </button>
          </form>
        </Modal>
      )}
      {projectForm && (
        <ProjectForm
          project={typeof projectForm === 'object' ? projectForm : undefined}
          act={act}
          close={() => setProjectForm(false)}
          saved={(p) => {
            setFocusedProject(p.id);
            setProjectForm(false);
          }}
        />
      )}
      {picker && (
        <ModePicker
          project={picker}
          choose={(mode, engine) => choose(picker, mode, engine)}
          close={() => setPicker(undefined)}
        />
      )}
      {remoteProject && (
        <Modal title="连接远程桌面端" onClose={() => { if (!checking) setRemoteProject(undefined); }}>
          <form className="workbench-form" onSubmit={e => {
            e.preventDefault();
            if (checking) return;
            const data = new FormData(e.currentTarget);
            setRemoteError('');
            void createSession(remoteProject, 'acp', 'antigravity', undefined, {
              endpoint: String(data.get('endpoint')).trim(), apiKey: String(data.get('apiKey')).trim(),
            });
          }}>
            <label>完整请求路径<input autoFocus required type="url" name="endpoint" spellCheck={false}
              placeholder="https://example.com/api/sessions" disabled={checking} /></label>
            <label>API Key<input required type="password" name="apiKey" autoComplete="off" disabled={checking} /></label>
            {remoteError && <p role="alert">{remoteError}</p>}
            <button className="primary" disabled={checking}>{checking ? '正在连接…' : '连接并打开'}</button>
          </form>
        </Modal>
      )}
      {restore && (
        <Modal
          title={'恢复 ' + workEngines[restore.engine].name + ' 会话 · ' + restore.project.name}
          onClose={() => {
            if (!checking) setRestore(undefined);
          }}
        >
          <form
            className="workbench-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!checking) void createSession(restore.project, 'terminal', restore.engine, resumeId.trim());
            }}
          >
            <label>
              恢复会话 ID
              <input
                autoFocus
                required
                spellCheck={false}
                value={resumeId}
                onChange={(e) => {
                  setResumeId(e.target.value);
                  setResumeError('');
                }}
              />
            </label>
            {resumeError && <p role="alert">{resumeError}</p>}
            <button className="primary" disabled={checking || !resumeId.trim()}>
              恢复并打开
            </button>
          </form>
        </Modal>
      )}
      {setup && (
        <AcpSetup
          engine={setup.engine}
          initial={setup.env}
          close={() => setSetup(undefined)}
          ready={() => {
            setSetup(undefined);
            refresh();
            setup.proceed();
          }}
        />
      )}
      {confirm && (
        <ConfirmAction
          title={confirm.action === 'stop' ? '停止此终端？' : projectDeletion ? '删除项目？' : '删除会话？'}
          label={confirm.action === 'stop' ? '确认停止' : '确认删除'}
          onClose={() => setConfirm(undefined)}
          onConfirm={async () => {
            const method = projectDeletion ? 'terminal.project.delete' : confirm.action === 'stop' ? 'terminal.stop' : 'terminal.delete';
            const ok = await act(method, confirm.target.id);
            if (ok && confirm.action !== 'stop') {
              for (const id of affectedIds) drafts.current.delete(id);
              setOpenDocuments(tabs => tabs.filter(doc => !affectedIds.has(doc.owner)));
            }
            return ok;
          }}
        >
          {confirm.action === 'stop' ? (
            <p>将停止「{confirm.target.name}」及其正在运行的命令。已保存的会话可再次恢复。</p>
          ) : <>
            <p>{projectDeletion
              ? `将从 YiSpace 删除项目「${confirm.target.name}」及其全部 ${affectedIds.size} 个会话。`
              : `将删除「${confirm.target.name}」在 YiSpace 中的会话记录。`}
              正在运行的会话将停止。YiSpace 记录删除后不可恢复，工作目录中的文件和工具的原生历史会保留。</p>
            {unsaved.length > 0 && <p>删除也会放弃以下文件尚未保存的修改：{unsaved.map(doc => doc.label).join('、')}。</p>}
          </>}
        </ConfirmAction>
      )}
      {restart && (
        <Modal
          title="配置已保存"
          onClose={() => {
            if (!restarting) setRestart(undefined);
          }}
        >
          <div className="workbench-form">
            <p>是否立即重启「{restart.name}」使配置生效？</p>
            <small>重启会中断当前运行，随后恢复已记录的会话；其他终端下次启动时生效。</small>
            <div className="row">
              <button disabled={restarting} onClick={() => setRestart(undefined)}>
                稍后生效
              </button>
              <button
                className="primary"
                disabled={restarting}
                onClick={async () => {
                  setRestarting(true);
                  const value = await act('terminal.restart', restart.id);
                  setRestarting(false);
                  if (value) {
                    await act('terminal.tab', { action: 'open', id: restart.id });
                    reconnectView(restart.id);
                    setRestart(undefined);
                    refresh();
                  }
                }}
              >
                {restarting ? '正在重启…' : '立即重启'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
