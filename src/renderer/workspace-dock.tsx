import { useLayoutEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent, type ReactNode } from 'react';
import { AppWindow, PanelBottom, PanelLeft, PanelRight, PanelTop } from 'lucide-react';
import { createPortal } from 'react-dom';
import type { TerminalRecord } from '../shared/workbench';
import { WorkspaceTabs, type WorkTab } from './workspace-tabs';
import { dockTab, emptyLayout, groups, resizeSplit, syncLayout, type DockLayout, type DockNode, type DockSide } from './workspace-layout';

const tabType = 'application/x-yispace-tabs';
const storageKey = 'yispace.workspace.tab-layout.v1';

function savedLayout(): DockLayout | undefined {
  try {
    const saved: DockLayout = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (saved && groups(saved.root).every(group => typeof group.id === 'string' && Array.isArray(group.tabs)))
      return saved;
  } catch { /* Start with the standard tab strip when there is no usable saved layout. */ }
}

type DropTarget = { group?: string; side: DockSide };
const guides = {
  left: PanelLeft, right: PanelRight, top: PanelTop, bottom: PanelBottom, center: AppWindow,
};
const guideLabels = { left: '向左分屏', right: '向右分屏', top: '向上分屏', bottom: '向下分屏', center: '合并标签' };

function DockGuides({ group, active, canSplit }: { group?: string; active?: DockSide; canSplit: boolean }) {
  const scope = group === undefined ? 'workspace' : 'pane';
  return <div className={'dock-guides dock-guides-' + scope} aria-hidden="true">
    {(Object.keys(guides) as DockSide[]).map(side => {
      if (side === 'center' ? group === undefined : !canSplit) return null;
      const Icon = guides[side];
      return <div key={side} data-dock-side={side} data-group={group} data-active={active === side}
        title={(group === undefined ? '整个工作区 · ' : '') + guideLabels[side]}>
        <Icon size={18} />
      </div>;
    })}
  </div>;
}

function targetAt(event: DragEvent) {
  const guide = (event.target as Element).closest<HTMLElement>('[data-dock-side]');
  if (guide) return { group: guide.dataset.group, side: guide.dataset.dockSide as DockSide };
}

function DockSplit({ node, resize, first, second }: {
  node: Exclude<DockNode, { tabs: string[] }>;
  resize: (ratio: number) => void;
  first: ReactNode;
  second: ReactNode;
}) {
  const horizontal = node.axis === 'row';
  const grabOffset = useRef(0);
  const [dragRatio, setDragRatio] = useState<number>();
  const ratio = dragRatio ?? node.ratio;

  function pointerRatio(event: PointerEvent<HTMLDivElement>) {
    const divider = event.currentTarget.getBoundingClientRect();
    const split = event.currentTarget.parentElement!.getBoundingClientRect();
    const distance = horizontal ? event.clientX - split.left : event.clientY - split.top;
    const size = horizontal ? split.width - divider.width : split.height - divider.height;
    return size > 0 ? Math.max(0.12, Math.min(0.88, (distance - grabOffset.current) / size)) : node.ratio;
  }

  return <div className="dock-split" data-axis={node.axis}>
    <div className="dock-child" style={{ flexGrow: ratio }}>{first}</div>
    <div className="dock-divider" role="separator" aria-label="调整分屏大小"
      data-resizing={dragRatio !== undefined} aria-orientation={horizontal ? 'vertical' : 'horizontal'} tabIndex={0}
      aria-valuenow={Math.round(ratio * 100)} aria-valuemin={12} aria-valuemax={88}
      onKeyDown={e => {
        const [decrease, increase] = horizontal ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
        if (e.key !== decrease && e.key !== increase) return;
        e.preventDefault();
        resize(ratio + (e.key === decrease ? -0.05 : 0.05));
      }}
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.preventDefault();
        const rect = e.currentTarget.getBoundingClientRect();
        grabOffset.current = horizontal ? e.clientX - rect.left : e.clientY - rect.top;
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragRatio(node.ratio);
      }}
      onPointerMove={e => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) setDragRatio(pointerRatio(e));
      }}
      onPointerUp={e => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        resize(pointerRatio(e));
        e.currentTarget.releasePointerCapture(e.pointerId);
        setDragRatio(undefined);
      }}
      onLostPointerCapture={() => setDragRatio(undefined)}
    />
    <div className="dock-child" style={{ flexGrow: 1 - ratio }}>{second}</div>
  </div>;
}

// Moving this host between groups keeps the same React subtree, file draft and terminal connection.
function PaneContent({ host }: { host?: HTMLDivElement }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!host || !slot.current) return;
    const node = slot.current;
    node.appendChild(host);
    return () => { if (host.parentNode === node) host.remove(); };
  }, [host]);
  return <div className="dock-content" ref={slot} />;
}

export function WorkspaceDock({ tabs, selected, open, close, rename, deleteSession, reorderSessions, sessionId, render, empty }: {
  tabs: WorkTab[];
  selected?: string;
  open: (tab: WorkTab) => void;
  close: (keys: string[], group: WorkTab[]) => void;
  rename: (tab: WorkTab) => void;
  deleteSession: (record: TerminalRecord) => void;
  reorderSessions: (key: string, target: string) => void;
  sessionId: (tab?: WorkTab) => string | undefined;
  render: (tab: WorkTab, visible: boolean) => ReactNode;
  empty: ReactNode;
}) {
  const [saved, setSaved] = useState(savedLayout);
  const [dragged, setDragged] = useState('');
  const [hoverGroup, setHoverGroup] = useState<string>();
  const [target, setTarget] = useState<DropTarget>();
  const keys = JSON.stringify(tabs.map(t => t.key));
  const layout = useMemo(() => syncLayout(saved ?? emptyLayout(), JSON.parse(keys), selected), [saved, keys, selected]);
  const panes = groups(layout.root);
  const byKey = new Map(tabs.map(t => [t.key, t]));
  const hosts = useRef(new Map<string, HTMLDivElement>());
  const shown = new Set(panes.map(g => g.active));
  const mounted = tabs.filter(t => shown.has(t.key) || t.document?.modified || (t.record && hosts.current.has(t.key)));
  for (const tab of mounted) {
    if (!hosts.current.has(tab.key)) {
      const host = document.createElement('div');
      host.className = 'dock-tab-content';
      hosts.current.set(tab.key, host);
    }
  }
  useLayoutEffect(() => {
    for (const key of hosts.current.keys()) if (!byKey.has(key)) hosts.current.delete(key);
    if (!saved) return;
    if (JSON.stringify(saved) !== JSON.stringify(layout)) setSaved(layout);
    const sessions = tabs.filter(t => t.record).map(t => t.key);
    try { localStorage.setItem(storageKey, JSON.stringify(syncLayout(layout, sessions))); } catch { /* Storage is optional. */ }
  }, [layout]);

  function drag(key: string) {
    setDragged(key);
    setHoverGroup(undefined);
    setTarget(undefined);
  }

  function updateDropTarget(e: DragEvent<HTMLDivElement>) {
    if (!dragged || !e.dataTransfer.types.includes(tabType)) return;
    e.preventDefault();
    const next = targetAt(e);
    const element = e.target as Element;
    setHoverGroup(element.closest('.dock-surface')?.closest<HTMLElement>('.dock-group')?.dataset.group);
    if (target?.group !== next?.group || target?.side !== next?.side) setTarget(next);
    e.dataTransfer.dropEffect = next || element.closest('.session-strip') ? 'move' : 'none';
  }

  function move(key: string, groupId: string | undefined, side: DockSide, before?: string) {
    drag('');
    const tab = byKey.get(key);
    if (!tab) return;
    const next = dockTab(layout, key, groupId, side, before);
    if (next === layout) return;
    if (before && tab.record && byKey.get(before)?.record) reorderSessions(key, before);
    setSaved(next);
    open(tab);
  }

  function pane(node: DockNode): ReactNode {
    if (!('tabs' in node)) {
      return <DockSplit key={node.id} node={node}
        resize={ratio => setSaved({ ...layout, root: resizeSplit(layout.root, node.id, ratio) })}
        first={pane(node.first)} second={pane(node.second)} />;
    }
    const groupTabs = node.tabs.flatMap(key => byKey.get(key) ?? []);
    const activeTab = byKey.get(node.active ?? '');
    const activeGroup = node.id === layout.focus;
    return (
      <section key={node.id} className="dock-group" data-group={node.id} data-active={activeGroup} aria-label="标签组">
        <WorkspaceTabs tabs={groupTabs} selected={node.active} open={open} rename={rename}
          close={keys => close(keys, groupTabs)} sessionId={sessionId(activeTab)} deleteSession={deleteSession}
          move={(key, at) => move(key, node.id, 'center', at)}
          split={(key, side) => move(key, node.id, side)}
          drag={drag}
        />
        <div className="dock-surface">
          {activeTab ? <PaneContent host={hosts.current.get(activeTab.key)} /> : empty}
          {dragged && <div aria-hidden="true" className="dock-drag-surface" />}
          {dragged && hoverGroup === node.id && <DockGuides group={node.id}
            canSplit={node.tabs.length > 1 || !node.tabs.includes(dragged)}
            active={target?.group === node.id ? target.side : undefined} />}
        </div>
        {dragged && target?.group === node.id && <div aria-hidden="true" className={'dock-preview ' + target.side} />}
      </section>
    );
  }

  return (
    <div className="workspace-dock" data-split={panes.length > 1}
      onDragEnter={updateDropTarget}
      onDragOver={updateDropTarget}
      onDragLeave={e => {
        // Chromium can omit relatedTarget when a newly shown guide replaces the surface under the pointer.
        const destination = e.relatedTarget as Node | null ?? document.elementFromPoint(e.clientX, e.clientY);
        if (e.currentTarget.contains(destination)) return;
        setHoverGroup(undefined);
        setTarget(undefined);
      }}
      onDrop={e => {
        const key = e.dataTransfer.getData(tabType);
        if (!key) return;
        e.preventDefault();
        const next = targetAt(e);
        if (next) move(key, next.group, next.side);
        else drag('');
      }}
    >
      {pane(layout.root)}
      {dragged && tabs.length > 1 && <>
        {target && !target.group && <div aria-hidden="true" className={'dock-preview ' + target.side} />}
        <DockGuides canSplit active={target?.group === undefined ? target?.side : undefined} />
      </>}
      {mounted.map(tab => {
        const activate = () => {
          if (shown.has(tab.key) && tab.key !== selected) open(tab);
        };
        return createPortal(
          <div className="dock-tab-content" onPointerDownCapture={activate} onFocusCapture={activate}>{render(tab, shown.has(tab.key))}</div>,
          hosts.current.get(tab.key)!, tab.key,
        );
      })}
    </div>
  );
}
