import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  Copy,
  MessageCirclePlus,
  Bell,
  BellOff,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  LoaderCircle,
  MessageCircle,
  Pin,
  PinOff,
  Trash2,
} from 'lucide-react';
import type { Conversation, Snapshot } from '../shared/types';
import { liveStatuses } from '../shared/types';
import {
  notificationCount,
  partitionConversations,
  PIN_COLLAPSE_THRESHOLD,
  type ConversationSummary,
} from '../shared/conversation-list';
import { ConversationAvatar } from './conversation-avatar';
import { ConfirmAction, type Act } from './ui';
import { conversationActivity } from '../shared/task-state';

export function UnreadBadge({ count, muted = false }: { count: number; muted?: boolean }) {
  if (!count) return null;
  return (
    <i
      className={`unread ${muted ? 'unread-dot' : ''}`}
      aria-label={`${count} 条未读消息${muted ? '，已免打扰' : ''}`}
    >
      {!muted && (count > 99 ? '99+' : count)}
    </i>
  );
}

type MenuAnchor = { id: string; x: number; y: number; trigger: HTMLButtonElement };

function ConversationMenu({
  chat,
  anchor,
  close,
  act,
  onSelect,
  onDelete,
}: {
  chat: Conversation;
  anchor: MenuAnchor;
  close: () => void;
  act: Act;
  onSelect: (chat: Conversation) => void;
  onDelete: (chat: Conversation) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: anchor.x, top: anchor.y });
  useLayoutEffect(() => {
    const menu = ref.current!;
    const rect = menu.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(anchor.x, window.innerWidth - rect.width - 8)),
      top: Math.max(38, Math.min(anchor.y, window.innerHeight - rect.height - 8)),
    });
    menu.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }, [anchor]);
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const scroll = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          anchor.trigger.focus({ preventScroll: true });
        }
        close();
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [anchor, close]);
  const run = (method: string, input: unknown) => {
    close();
    anchor.trigger.focus({ preventScroll: true });
    void act(method, input);
  };
  return createPortal(
    <div
      ref={ref}
      className="conversation-menu"
      role="menu"
      aria-label={`${chat.name}的会话菜单`}
      style={position}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        role="menuitem"
        onClick={() => run('conversation.pin', { id: chat.id, pinned: !chat.pinnedAt })}
      >
        {chat.pinnedAt ? <PinOff size={17} /> : <Pin size={17} />}
        {chat.pinnedAt ? '取消置顶' : '置顶会话'}
      </button>
      <button role="menuitem" onClick={() => run('conversation.mute', { id: chat.id, muted: !chat.muted })}>
        {chat.muted ? <Bell size={17} /> : <BellOff size={17} />}
        {chat.muted ? '允许消息提醒' : '消息免打扰'}
      </button>
      <div role="separator" />
      <button role="menuitem" onClick={() => {
        close();
        void act('conversation.duplicate', chat.id).then((fresh) => { if (fresh) onSelect(fresh); });
      }}>
        <Copy size={17} />
        复制为新会话
      </button>
      <button
        role="menuitem"
        onClick={() => run('conversation.archive', chat.id)}
        title="归档后可在设置 → 数据管理中恢复"
      >
        <Archive size={17} />
        归档会话
      </button>
      <button
        role="menuitem"
        onClick={() => {
          close();
          void act('conversation.archiveAndNew', chat.id).then((fresh) => {
            if (fresh) onSelect(fresh);
          });
        }}
        title="保留历史记录，用相同成员开启全新会话"
      >
        <MessageCirclePlus size={17} />
        归档并开启新会话
      </button>
      <div role="separator" />
      <button role="menuitem" className="danger" onClick={() => { close(); onDelete(chat); }}>
        <Trash2 size={17} />
        直接删除
      </button>
    </div>,
    document.body,
  );
}

export function ConversationList({
  state,
  conversations,
  selected,
  query,
  summaries,
  onSelect,
  onAvatar,
  onContacts,
  act,
}: {
  state: Snapshot;
  conversations: Conversation[];
  selected: string;
  query: string;
  summaries: Map<string, ConversationSummary>;
  onSelect: (chat: Conversation) => void;
  onAvatar: (chat: Conversation, anchor: HTMLElement) => void;
  onContacts?: () => void;
  act: Act;
}) {
  const [menu, setMenu] = useState<MenuAnchor>();
  const [deleting, setDeleting] = useState<Conversation>();
  const [drag, setDrag] = useState<{ id: string; group: string; target?: string; height: number }>();
  const close = useCallback(() => setMenu(undefined), []);
  useEffect(close, [query, close]);
  const { pinned, regular } = partitionConversations(conversations, query);
  const canCollapse = pinned.length > PIN_COLLAPSE_THRESHOLD && !query.trim();
  const collapsed = canCollapse && !!state.settings.pinnedCollapsed;
  const menuChat = conversations.find((c) => c.id === menu?.id && !c.archivedAt);
  const pinnedUnread = notificationCount(pinned, summaries);
  const mutedUnread = pinned.reduce(
    (count, c) => count + (c.muted ? (summaries.get(c.id)?.unread ?? 0) : 0),
    0,
  );
  const pinnedActivities = pinned.map((c) => conversationActivity(state, c.id));
  const pinnedRunning = pinnedActivities.some((a) => a?.kind === 'running' || a?.kind === 'queued');
  const pinnedWaiting = pinnedActivities.some((a) => a?.kind === 'reply' || a?.kind === 'blocked');

  const dragRows = drag?.group === 'pinned' ? pinned : regular;
  const from = dragRows.findIndex((entry) => entry.id === drag?.id);
  const to = dragRows.findIndex((entry) => entry.id === drag?.target);
  const preview = from >= 0 && to >= 0 && from !== to;
  const clearTarget = () =>
    setDrag((current) => (current?.target ? { ...current, target: undefined } : current));

  function row(chat: Conversation, index: number) {
    const group = chat.pinnedAt ? 'pinned' : 'regular';
    const mime = `application/x-yispace-${group}`;
    const moving = drag?.group === group && preview;
    const shift =
      moving && index > from && index <= to
        ? -drag.height
        : moving && index >= to && index < from
          ? drag.height
          : 0;
    const { last, unread } = summaries.get(chat.id) ?? { unread: 0 };
    const active = state.runs.filter((x) => x.conversationId === chat.id && liveStatuses.includes(x.status));
    const activity = conversationActivity(state, chat.id);
    const needsReply = activity?.kind === 'reply';
    const openMenu = (trigger: HTMLButtonElement, x: number, y: number) =>
      setMenu({ id: chat.id, x, y, trigger });
    return (
      <div
        key={chat.id}
        className="conversation-drag-slot"
        draggable
        onDragStart={(event) => {
          close();
          event.dataTransfer.setData(mime, chat.id);
          event.dataTransfer.effectAllowed = 'move';
          setDrag({ id: chat.id, group, height: event.currentTarget.getBoundingClientRect().height });
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes(mime)) {
            clearTarget();
            return;
          }
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setDrag((current) =>
            current?.group === group && current.target !== chat.id
              ? { ...current, target: chat.id }
              : current,
          );
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setDrag((current) => (current?.target === chat.id ? { ...current, target: undefined } : current));
        }}
        onDrop={(event) => {
          const id = event.dataTransfer.getData(mime);
          setDrag(undefined);
          if (!id || drag?.id !== id || drag.group !== group) return;
          event.preventDefault();
          if (id !== chat.id) void act('conversation.reorder', { id, targetId: chat.id });
        }}
        onDragEnd={() => setDrag(undefined)}
      >
        {moving && index === to && (
          <div
            className="conversation-drop-preview"
            aria-hidden="true"
            style={{ height: drag.height, ...(to > from ? { bottom: 0 } : { top: 0 }) }}
          >
            <span>{dragRows[from].name}</span>
          </div>
        )}
        <div
          data-conversation-id={chat.id}
          style={
            moving
              ? { transform: `translateY(${shift}px)`, opacity: chat.id === drag.id ? 0 : undefined }
              : undefined
          }
          className={`list-item ${chat.id === selected ? 'selected' : ''} ${chat.pinnedAt ? 'pinned' : ''} ${menu?.id === chat.id ? 'context-active' : ''}`}
          onContextMenu={(e) => {
            e.preventDefault();
            openMenu(
              e.currentTarget.querySelector<HTMLButtonElement>('.conversation-open')!,
              e.clientX,
              e.clientY,
            );
          }}
          onKeyDown={(e) => {
            if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
              e.preventDefault();
              const rect = e.currentTarget.getBoundingClientRect();
              openMenu(
                e.currentTarget.querySelector<HTMLButtonElement>('.conversation-open')!,
                rect.x + rect.width / 2,
                rect.y + rect.height / 2,
              );
            }
          }}
        >
          <button
            type="button"
            className="avatar-wrap avatar-button"
            aria-label={chat.kind === 'group' ? `查看${chat.name}的群成员` : `查看${chat.name}的资料`}
            onClick={(e) => {
              close();
              onSelect(chat);
              onAvatar(chat, e.currentTarget);
            }}
          >
            <ConversationAvatar
              conversation={chat}
              agents={state.agents}
              userAvatar={state.settings.userProfile?.avatar}
            />
            <UnreadBadge count={unread} muted={chat.muted} />
          </button>
          <button
            type="button"
            className="conversation-open"
            aria-haspopup="menu"
            aria-expanded={menu?.id === chat.id}
            onClick={() => {
              close();
              onSelect(chat);
            }}
          >
            <span className="list-text">
              <strong>{chat.name}</strong>
              <small>
                {active.length
                  ? needsReply
                    ? '等待你回复'
                    : `${active.length} 位 Agent 执行中`
                  : last
                    ? `${chat.muted && unread ? `[${unread}条] ` : ''}${chat.kind === 'group' ? `${last.senderName}：` : ''}${last.text || '[附件]'}`
                    : '发送第一条消息'}
              </small>
            </span>
            <span className="conversation-state">
              <time>
                {last
                  ? new Date(last.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                  : ''}
              </time>
              <span className="conversation-flags">
                {!!chat.pinnedAt && <Pin size={12} aria-label="已置顶" />}
                {chat.muted && <BellOff size={13} aria-label="已免打扰" />}
                {activity && (
                  <span
                    className={`conversation-activity ${activity.kind === 'running' || activity.kind === 'queued' ? '' : 'needs-reply'}`}
                    role="status"
                    aria-label={activity.title}
                    title={activity.title}
                  >
                    {activity.kind === 'running' || activity.kind === 'queued' ? (
                      <LoaderCircle size={13} className="spin" />
                    ) : (
                      <CircleAlert size={13} />
                    )}
                    <span>{activity.label}</span>
                  </span>
                )}
              </span>
            </span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="sidebar-list conversation-list" data-reordering={drag ? 'true' : undefined}>
      {pinned.length > 0 && (
        <div className="pinned-conversations">
          {!collapsed && pinned.map(row)}
          {canCollapse && (
            <button
              className="pinned-toggle"
              aria-expanded={!collapsed}
              onClick={() => void act('layout.save', { pinnedCollapsed: !collapsed })}
            >
              <Pin size={15} />
              <span>
                {collapsed ? '展开置顶聊天' : '折叠置顶聊天'} <small>({pinned.length})</small>
              </span>
              {collapsed && (
                <>
                  {(pinnedRunning || pinnedWaiting) &&
                    (pinnedWaiting ? (
                      <CircleAlert
                        size={14}
                        className="pinned-needs-reply"
                        aria-label="置顶会话需要你查看或回复"
                      />
                    ) : (
                      <LoaderCircle size={13} className="spin" aria-label="置顶会话任务进行中" />
                    ))}
                  <UnreadBadge count={pinnedUnread || mutedUnread} muted={!pinnedUnread && mutedUnread > 0} />
                </>
              )}
              {collapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
            </button>
          )}
        </div>
      )}
      {regular.map(row)}
      {!pinned.length && !regular.length && (
        <div className="sidebar-hint">
          <MessageCircle size={30} />
          <p>{query.trim() ? '没有找到匹配的会话' : '还没有会话'}</p>
          {!query.trim() && onContacts && <button onClick={onContacts}>去通讯录添加伙伴</button>}
        </div>
      )}
      {menu && menuChat && (
        <ConversationMenu chat={menuChat} anchor={menu} close={close} act={act} onSelect={onSelect} onDelete={setDeleting} />
      )}
      {deleting && createPortal(
        <ConfirmAction title="直接删除会话？" label="确认删除" onClose={() => setDeleting(undefined)}
          onConfirm={() => act('conversation.delete', deleting.id)}>
          <p>将永久删除「{deleting.name}」的聊天记录、任务和会话记忆。删除后不可恢复。</p>
          {state.runs.some(r => r.conversationId === deleting.id && liveStatuses.includes(r.status)) &&
            <p>正在执行的任务将停止。</p>}
          {state.connections?.records.some(r => r.conversationId === deleting.id) &&
            <p>绑定此会话的连接将停用。</p>}
        </ConfirmAction>, document.body,
      )}
    </div>
  );
}
