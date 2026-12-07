import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Pin,
  Pencil,
  ArrowUpToLine,
  ArrowDownToLine,
  Plus,
  LoaderCircle,
  CircleCheck,
  Circle,
  CircleAlert,
  CirclePause,
  CircleStop,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type { TerminalProcess, TerminalProject, TerminalRecord, WorkMode } from '../shared/workbench';
import { compareListOrder } from '../shared/list-order';
import { listDrag } from './list-drag';
import { IconButton, Modal, type Act } from './ui';
import { engineIds, workEngines, type WorkEngine } from '../shared/work-engines';
import { AcpTag, EngineMark } from './codex-mark';

export type SessionChoice = WorkMode | 'resume' | 'remote';
const choiceLabels = { terminal: '终端', acp: '桌面端', remote: '远程桌面端', resume: '从终端恢复' } as const;

function engineChoiceLabel(engine: WorkEngine) {
  return engine === 'codex' ? 'Codex Cli' : workEngines[engine].name;
}

export type SessionMenuTarget = { record: TerminalRecord; x: number; y: number };
export type ShowSessionMenu = (event: React.MouseEvent, record: TerminalRecord) => void;

function ProjectPath({ path }: { path: string }) {
  const middle = Math.ceil(path.length / 2);
  return (
    <div className="project-path" title={path} aria-label={path}>
      <span>{path.slice(0, middle)}</span>
      <span>{path.slice(middle)}</span>
    </div>
  );
}

export function SessionMenu({
  target,
  dismiss,
  select,
}: {
  target: SessionMenuTarget;
  dismiss: () => void;
  select: (action: string) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    menu.current?.showPopover();
    menu.current?.querySelector('button')?.focus();
  }, [target]);
  const items = [
    ['rename', '重命名', Pencil],
    ['restart', '重新启动', RotateCcw],
    ['pin', target.record.pinned ? '取消置顶' : '置顶', Pin],
    ['first', '移动至最上', ArrowUpToLine],
    ['last', '移动至最下', ArrowDownToLine],
    ['close', '关闭', X],
    ['delete', '删除', Trash2],
  ] as const;
  return createPortal(
    <div
      ref={menu}
      popover="auto"
      role="menu"
      aria-label="会话操作"
      className="project-menu session-menu"
      style={{ left: target.x, top: target.y }}
      onToggle={(e) => {
        if (e.newState === 'closed') dismiss();
      }}
    >
      {items.map(([action, label, Icon]) => (
        <button key={action} role="menuitem" className={action === 'delete' ? 'danger' : undefined} onClick={() => select(action)}>
          <Icon size={15} />
          {label}
        </button>
      ))}
    </div>,
    document.body,
  );
}

const sessionProgress = {
  starting: [LoaderCircle, '启动中'],
  working: [LoaderCircle, '进行中'],
  blocked: [LoaderCircle, '等待确认'],
  completed: [CircleCheck, '已完成'],
  failed: [CircleAlert, '意外终止'],
  cancelled: [CirclePause, '已取消'],
  idle: [Circle, '等待输入'],
  stopped: [CircleStop, '未运行'],
} as const;

function SessionProgress({ process }: { process?: TerminalProcess }) {
  let state: keyof typeof sessionProgress = 'stopped';
  if (process?.status === 'running') state = process.turnStatus;
  else if (process?.status === 'starting') state = 'starting';
  else if (process?.error || process?.exitCode) state = 'failed';
  const [Icon, label] = sessionProgress[state];
  return (
    <span className={'session-progress ' + state} role="img" aria-label={label} title={label}>
      <Icon size={14} aria-hidden="true" />
    </span>
  );
}

export function ProjectList({
  projects,
  terminals,
  selected,
  busy,
  addProject,
  editProject,
  deleteProject,
  choose,
  open,
  act,
  processes,
  showMenu,
  revealCount,
}: {
  projects: TerminalProject[];
  terminals: TerminalRecord[];
  selected?: TerminalRecord;
  busy: boolean;
  addProject: () => void;
  editProject: (project: TerminalProject) => void;
  deleteProject: (project: TerminalProject) => void;
  choose: (project: TerminalProject, choice: SessionChoice, engine: WorkEngine) => void;
  open: (record: TerminalRecord) => void;
  act: Act;
  processes: Map<string, TerminalProcess>;
  showMenu: ShowSessionMenu;
  revealCount: number;
}) {
  const [expandedIds, setExpandedIds] = useState<string[]>([]);
  const [drag, setDrag] = useState<{ id: string; height: number; target?: string }>();
  const from = projects.findIndex((p) => p.id === drag?.id);
  const to = projects.findIndex((p) => p.id === drag?.target);
  const preview = drag && from >= 0 && to >= 0;
  const [menu, setMenu] = useState<{ project: TerminalProject; actions: boolean; x: number; y: number }>();
  const menuRef = useRef<HTMLDivElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    if (!el) return;
    el.showPopover();
    el.style.left = Math.max(4, Math.min(menu.x, innerWidth - el.offsetWidth - 4)) + 'px';
    el.style.top = Math.max(4, Math.min(menu.y, innerHeight - el.offsetHeight - 4)) + 'px';
    el.querySelector('button')?.focus();
    const close = () => setMenu(undefined);
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [menu]);
  const lastSelection = useRef({ id: selected?.id, revealCount });
  useEffect(() => {
    const previous = lastSelection.current;
    lastSelection.current = { id: selected?.id, revealCount };
    if (previous.id === selected?.id && previous.revealCount === revealCount) return;
    const id = selected?.projectId;
    if (!id) return;
    setExpandedIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
    const frame = requestAnimationFrame(() => selectedRow.current?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [selected?.id, selected?.projectId, revealCount]);
  return (
    <>
      <header>
        <h2>终端与桌面端</h2>
        <div className="work-new-actions">
          <IconButton title="新增项目" onClick={addProject}>
            <Plus size={18} />
          </IconButton>
        </div>
      </header>
      <div className="workbench-items project-list" data-reordering={drag ? 'true' : undefined}>
        {projects.map((project, index) => {
          const entries = terminals
            .filter((t) => t.projectId === project.id)
            .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || compareListOrder(a, b));
          const expanded = expandedIds.includes(project.id);
          const binding = listDrag('projects', project.id, (id, targetId) =>
            void act('terminal.project.reorder', { id, targetId }),
          );
          const shift =
            preview && index > from && index <= to ? -drag.height :
            preview && index >= to && index < from ? drag.height : 0;
          return (
            <div
              key={project.id}
              className="project-drag-slot"
              onDragOver={(event) => {
                if (!drag) return;
                binding.onDragOver(event);
                if (event.defaultPrevented && drag.target !== project.id)
                  setDrag({ ...drag, target: project.id });
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setDrag((current) =>
                    current?.target === project.id ? { ...current, target: undefined } : current,
                  );
                }
              }}
              onDrop={(event) => {
                if (!drag) return;
                binding.onDrop(event);
                setDrag(undefined);
              }}
              onDragEnd={() => setDrag(undefined)}
            >
              {preview && index === to && (
                <div
                  className="project-drop-preview"
                  aria-hidden="true"
                  style={{ height: drag.height, ...(to > from ? { bottom: 0 } : { top: 0 }) }}
                >
                  <span>{projects[from].name}</span>
                </div>
              )}
              <section
                className="work-folder"
                style={
                  preview
                    ? { transform: `translateY(${shift}px)`, opacity: index === from ? 0 : undefined }
                    : undefined
                }
              >
                <div
                  className="project-heading"
                  onContextMenu={e => {
                    e.preventDefault();
                    setMenu({ project, actions: true, x: e.clientX, y: e.clientY });
                  }}
                  draggable
                  onDragStart={(event) => {
                    binding.onDragStart(event);
                    const slot = event.currentTarget.closest('.project-drag-slot')!;
                    setDrag({ id: project.id, height: slot.getBoundingClientRect().height });
                  }}
                >
                  <button
                    className="project-toggle"
                    title={project.workspace}
                    aria-haspopup="menu"
                    aria-expanded={expanded}
                    onClick={() =>
                      setExpandedIds((items) =>
                        expanded ? items.filter((id) => id !== project.id) : [...items, project.id],
                      )
                    }
                  >
                    {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    {expanded ? (
                      <FolderOpen className="project-glyph" size={16} />
                    ) : (
                      <Folder className="project-glyph" size={16} />
                    )}
                    <strong>{project.name}</strong>
                    <small>{entries.length}</small>
                  </button>
                  <button
                    className="project-add"
                    aria-label={'在' + project.name + '中新增'}
                    title="新增或恢复会话"
                    disabled={busy}
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      setMenu({
                        project,
                        actions: false,
                        x: rect.left,
                        y: rect.bottom + 3,
                      });
                    }}
                  >
                    <Plus size={15} />
                  </button>
                </div>
                {expanded && <ProjectPath path={project.workspace} />}
                {expanded &&
                  entries.map((t) => (
                    <button
                      key={t.id}
                      ref={selected?.id === t.id ? selectedRow : undefined}
                      className={'workbench-item project-session ' + (selected?.id === t.id ? 'selected' : '')}
                      title={t.name}
                      {...listDrag(
                        'sessions-' + project.id + (t.pinned ? '-pinned' : ''),
                        t.id,
                        (id, targetId) => void act('terminal.reorder', { id, targetId }),
                      )}
                      onContextMenu={(e) => showMenu(e, t)}
                      onClick={() => open(t)}
                    >
                      <EngineMark engine={t.engine} />
                      <strong>{t.name}</strong>
                      {t.pinned && <Pin size={11} aria-label="已置顶" />}
                      {t.mode === 'acp' && <AcpTag remote={!!t.remoteEndpoint} />}
                      <SessionProgress process={processes.get(t.id)} />
                    </button>
                  ))}
              </section>
            </div>
          );
        })}
      </div>
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            popover="auto"
            role="menu"
            aria-label={menu.actions ? '项目操作' : '项目会话'}
            className={menu.actions ? 'project-menu' : 'project-menu project-session-menu'}
            style={{ left: menu.x, top: menu.y }}
            onToggle={(e) => {
              if (e.newState === 'closed') setMenu(undefined);
            }}
          >
            {menu.actions ? <>
              <button role="menuitem" onClick={() => { setMenu(undefined); editProject(menu.project); }}>
                <Pencil size={15} />编辑项目
              </button>
              <button role="menuitem" className="danger" onClick={() => { setMenu(undefined); deleteProject(menu.project); }}>
                <Trash2 size={15} />删除项目
              </button>
            </> : (['terminal', 'acp', 'remote', 'resume'] as const).map((choice) => (
              <div
                key={choice}
                role="group"
                aria-label={choiceLabels[choice]}
              >
                <small>{choiceLabels[choice]}</small>
                {(choice === 'remote' ? ['antigravity'] as const : engineIds).map(engine => (
                  <button key={engine} role="menuitem" onClick={() => {
                    setMenu(undefined);
                    choose(menu.project, choice, engine);
                  }}>
                    <EngineMark engine={engine} />
                    {engineChoiceLabel(engine)} {(choice === 'acp' || choice === 'remote') && <AcpTag remote={choice === 'remote'} />}
                  </button>
                ))}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

export function ProjectForm({
  project,
  act,
  close,
  saved,
}: {
  project?: TerminalProject;
  act: Act;
  close: () => void;
  saved: (p: TerminalProject) => void;
}) {
  const [name, setName] = useState(project?.name ?? '');
  const [workspace, setWorkspace] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal
      title={project ? '编辑项目' : '新增项目'}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        className="workbench-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError('');
          try {
            saved(project
              ? await window.yispace.call<TerminalProject>('terminal.project.rename', { id: project.id, name })
              : await window.yispace.call<TerminalProject>('terminal.project.create', { name, workspace }));
          } catch (e) {
            setError(String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          项目名称
          <input autoFocus required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {!project && <label>
          工作目录
          <div className="path-picker">
            <input
              aria-label="工作目录"
              required
              value={workspace}
              onChange={(e) => setWorkspace(e.target.value)}
            />
            <button
              type="button"
              onClick={async () => {
                const path = await act('directory.pick');
                if (path) setWorkspace(path);
              }}
            >
              <FolderOpen size={16} />
              选择文件夹
            </button>
          </div>
        </label>}
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy || !name.trim() || (!project && !workspace.trim())}>
          {project ? '保存' : '创建项目'}
        </button>
      </form>
    </Modal>
  );
}

export function ModePicker({
  project,
  choose,
  close,
}: {
  project: TerminalProject;
  choose: (mode: WorkMode | 'remote', engine: WorkEngine) => void;
  close: () => void;
}) {
  return (
    <Modal title={'新增会话 · ' + project.name} onClose={close}>
      <div className="mode-options">
        {engineIds.flatMap(engine => (['terminal', 'acp'] as const).map((mode) => (
          <button key={engine + mode} onClick={() => choose(mode, engine)}>
            <span className="mode-card-heading">
              <EngineMark engine={engine} size={28} />
              {mode === 'acp' && <AcpTag />}
            </span>
            <strong>{mode === 'terminal' ? '终端模式' : '桌面端模式'}</strong>
            <small>{engineChoiceLabel(engine)}</small>
          </button>
        )))}
        <button onClick={() => choose('remote', 'antigravity')}>
          <span className="mode-card-heading"><EngineMark engine="antigravity" size={28} /><AcpTag remote /></span>
          <strong>远程桌面端</strong><small>Antigravity CLI</small>
        </button>
      </div>
    </Modal>
  );
}
