import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, FileText, GitCompareArrows, X } from 'lucide-react';
import type { TerminalRecord } from '../shared/workbench';
import { AcpTag, EngineMark } from './codex-mark';
import { CopyButton } from './copy-button';
import { listDrag } from './list-drag';
import type { WorkDocument } from './workspace-diff';

export type WorkTab = {
  key: string;
  label: string;
  title: string;
  record?: TerminalRecord;
  document?: WorkDocument;
};

function TabIcon({ tab }: { tab: WorkTab }) {
  if (tab.record) return <EngineMark engine={tab.record.engine} size={16} />;
  return tab.document?.source === 'file' ? <FileText size={15} /> : <GitCompareArrows size={15} />;
}

export function WorkspaceTabs({
  tabs,
  selected,
  open,
  close,
  rename,
  deleteSession,
  move,
  sessionId,
  drag,
  split,
}: {
  tabs: WorkTab[];
  selected?: string;
  open: (tab: WorkTab) => void;
  close: (keys: string[]) => void;
  rename: (tab: WorkTab) => void;
  deleteSession: (record: TerminalRecord) => void;
  move: (id: string, targetId: string) => void;
  sessionId?: string;
  drag: (key: string) => void;
  split: (key: string, side: 'right' | 'bottom') => void;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [menu, setMenu] = useState<{ key: string; x: number; y: number }>();
  const menuRef = useRef<HTMLDivElement>(null);
  const overflowId = useId();
  const overflow = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = rail.current!;
    setWidth(node.clientWidth);
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!menu || !element) return;
    element.showPopover();
    const rect = element.getBoundingClientRect();
    element.style.top = Math.max(3, Math.min(menu.y, innerHeight - rect.height - 3)) + 'px';
    element.style.left = Math.max(3, Math.min(menu.x, innerWidth - rect.width - 3)) + 'px';
    element.querySelector('button')?.focus();
  }, [menu]);
  const tabGap = 3;
  const minTabWidth = 156;
  const arrowWidth = 28;
  const capacity = Math.max(1, Math.floor((width + tabGap) / (minTabWidth + tabGap)));
  const size = tabs.length > capacity
    ? Math.max(1, Math.floor((width - arrowWidth) / (minTabWidth + tabGap)))
    : capacity;
  const start = Math.max(0, tabs.findIndex((t) => t.key === selected) - size + 1);
  const visible = tabs.slice(start, start + size);
  const hidden = tabs.filter((t) => !visible.includes(t));
  const index = tabs.findIndex((t) => t.key === menu?.key);
  function context(e: React.MouseEvent, tab: WorkTab) {
    e.preventDefault();
    overflow.current?.hidePopover();
    setMenu({
      key: tab.key,
      x: e.clientX,
      y: e.clientY,
    });
  }
  function draggable(tab: WorkTab) {
    const handlers = listDrag('tabs', tab.key, move);
    return {
      ...handlers,
      onDragStart(e: React.DragEvent) {
        handlers.onDragStart(e);
        drag(tab.key);
        requestAnimationFrame(() => overflow.current?.hidePopover());
      },
      onDrop(e: React.DragEvent) {
        e.stopPropagation();
        handlers.onDrop(e);
        drag('');
      },
      onDragEnd() { drag(''); },
    };
  }
  return (
    <header className="session-strip"
      onDragOver={e => {
        if (e.dataTransfer.types.includes('application/x-yispace-tabs')) e.preventDefault();
      }}
      onDrop={e => {
        const key = e.dataTransfer.getData('application/x-yispace-tabs');
        if (key) { e.preventDefault(); move(key, ''); }
      }}
    >
      <div className="session-tab-scroll" role="tablist" aria-label="已打开的会话" ref={rail}>
        {visible.map((t) => (
          <div
            key={t.key}
            className={'session-tab ' + (t.key === selected ? 'current' : '')}
            onContextMenu={(e) => context(e, t)}
            {...draggable(t)}
          >
            <button role="tab" aria-selected={t.key === selected} title={t.title} onClick={() => open(t)}>
              <TabIcon tab={t} />
              <span className="tab-label">{t.label}</span>
              {t.record?.mode === 'acp' && <AcpTag remote={!!t.record.remoteEndpoint} />}
            </button>
            <button
              aria-label={(t.document && t.document.source !== 'file' ? '关闭对比 ' : '关闭标签 ') + t.label}
              title="关闭标签"
              onClick={() => close([t.key])}
            >
              <X size={13} />
            </button>
          </div>
        ))}
        {!!hidden.length && (
          <>
            <button
              className="tab-overflow"
              title="更多窗口"
              aria-label="更多窗口"
              aria-haspopup="menu"
              popoverTarget={overflowId}
            >
              <ChevronDown size={16} />
            </button>
            <div
              ref={overflow}
              id={overflowId}
              popover="auto"
              role="menu"
              aria-label="其他打开的窗口"
              className="project-menu tab-overflow-list"
            >
              {hidden.map((t) => (
                <button
                  key={t.key}
                  role="menuitem"
                  {...draggable(t)}
                  title={t.title}
                  onContextMenu={(e) => context(e, t)}
                  onClick={() => {
                    overflow.current?.hidePopover();
                    open(t);
                  }}
                >
                  <TabIcon tab={t} />
                  <span>{t.label}</span>
                  {t.record?.mode === 'acp' && <AcpTag remote={!!t.record.remoteEndpoint} />}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      {sessionId && (
        <CopyButton key={sessionId} value={sessionId} label="复制会话ID" caption="会话ID" />
      )}
      {menu &&
        index >= 0 &&
        createPortal(
          <div
            key={menu.key}
            ref={menuRef}
            popover="auto"
            role="menu"
            aria-label="标签操作"
            className="project-menu"
            style={{ left: menu.x, top: menu.y }}
            onToggle={(e) => {
              if (e.newState === 'closed') setMenu(undefined);
            }}
          >
            <button
              role="menuitem"
              onClick={() => {
                setMenu(undefined);
                rename(tabs[index]);
              }}
            >
              重命名
            </button>
            {tabs.length > 1 && (['right', 'bottom'] as const).map(side => (
              <button key={side} role="menuitem" onClick={() => {
                setMenu(undefined);
                split(tabs[index].key, side);
              }}>{side === 'right' ? '向右分屏' : '向下分屏'}</button>
            ))}
            {(
              [
                ['全部关闭', tabs],
                ['关闭其他', tabs.filter((t) => t.key !== menu.key)],
                ['关闭左侧', tabs.slice(0, index)],
                ['关闭右侧', tabs.slice(index + 1)],
              ] as const
            ).map(([label, targets]) => (
              <button
                key={label}
                role="menuitem"
                disabled={!targets.length}
                onClick={() => {
                  setMenu(undefined);
                  close(targets.map((t) => t.key));
                }}
              >
                {label}
              </button>
            ))}
            {tabs[index].record && (
              <button role="menuitem" className="danger" onClick={() => {
                setMenu(undefined);
                deleteSession(tabs[index].record!);
              }}>删除</button>
            )}
          </div>,
          document.body,
        )}
    </header>
  );
}
