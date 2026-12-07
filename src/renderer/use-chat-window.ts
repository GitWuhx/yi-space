import { useLayoutEffect, useRef, useState } from 'react';
import type { groupChatTimeline } from '../shared/chat-turns';

const pageSize = 48;
const step = pageSize / 2;

export function useChatWindow(
  timeline: ReturnType<typeof groupChatTimeline>,
  targetId: string | undefined,
  finishLocate: () => void,
) {
  const list = useRef<HTMLDivElement>(null);
  // A null start tracks the tail. Pin the window as soon as the reader scrolls away.
  const [pinned, setPinned] = useState<number | null>(null);
  const lastStart = Math.max(0, timeline.length - pageSize);
  const start = Math.min(pinned ?? lastStart, lastStart);
  const atLatest = start === lastStart;
  const anchor = useRef<{ element: Element; top: number } | null>(null);

  function page(direction: -1 | 1) {
    const next = Math.max(0, Math.min(lastStart, start + direction * step));
    if (next === start || !list.current) return;
    const rows = list.current.querySelectorAll(':scope > [data-timeline-row]');
    const element = direction < 0 ? rows[0] : rows[rows.length - 1];
    if (element) anchor.current = { element, top: element.getBoundingClientRect().top };
    setPinned(next);
  }

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (targetId) {
      anchor.current = null;
      const target = document.getElementById(`message-${targetId}`);
      if (target && el.contains(target)) {
        setPinned(start);
        target.scrollIntoView({ block: 'center' });
      } else {
        const index = timeline.findIndex(entry => 'turn' in entry && (
          entry.turn.message.id === targetId || entry.turn.earlier.some(m => m.id === targetId)
        ));
        if (index >= 0 && (index < start || index >= start + pageSize)) {
          setPinned(Math.max(0, Math.min(lastStart, index - step)));
          return;
        }
      }
      finishLocate();
    } else if (anchor.current) {
      const { element, top } = anchor.current;
      if (element.isConnected) el.scrollTop += element.getBoundingClientRect().top - top;
      anchor.current = null;
    } else if (pinned === null) {
      el.scrollTop = el.scrollHeight;
    }
  }, [timeline, start, lastStart, pinned, targetId, finishLocate]);

  function onScroll() {
    const el = list.current;
    if (!el || targetId || anchor.current) return;
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (el.scrollTop < 12 && start > 0 && remaining > 90) page(-1);
    else if (remaining < 12 && !atLatest && el.scrollTop > 90) page(1);
    else setPinned(atLatest && remaining < 90 ? null : start);
  }

  function scrollBottom() {
    anchor.current = null;
    setPinned(null);
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }

  return {
    list, start, atLatest, following: pinned === null, entries: timeline.slice(start, start + pageSize),
    page, onScroll, scrollBottom,
  };
}
