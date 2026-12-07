import type { Conversation, Message } from './types';
import { compareListOrder } from './list-order';
import { collaborationRuns, isEmptyRuntimeMessage, turnKey } from './chat-turns';

export const MAX_PINNED_CONVERSATIONS = 5;
export const PIN_COLLAPSE_THRESHOLD = 3;

export interface ConversationSummary {
  unread: number;
  last?: Message;
}

export function summarizeConversations(conversations: Conversation[], messages: Message[]) {
  const summaries = new Map<string, ConversationSummary>();
  const readSequences = new Map(conversations.map((c) => [c.id, c.readSeq]));
  const groups = new Set(conversations.filter((c) => c.kind === 'group').map((c) => c.id));
  const groupedRuns = collaborationRuns(messages.filter((m) => groups.has(m.conversationId)));
  const unreadTurns = new Set<string>();
  for (const c of conversations) summaries.set(c.id, { unread: 0 });
  for (const message of messages) {
    if (isEmptyRuntimeMessage(message)) continue;
    const summary = summaries.get(message.conversationId);
    if (!summary) continue;
    if (!summary.last || message.seq > summary.last.seq) summary.last = message;
    if (message.sender === 'agent' && message.seq > readSequences.get(message.conversationId)!) {
      const key = turnKey(message, groupedRuns) ?? message.id;
      if (!unreadTurns.has(key)) summary.unread++;
      unreadTurns.add(key);
    }
  }
  return summaries;
}

export function notificationCount(
  conversations: Conversation[],
  summaries: Map<string, ConversationSummary>,
) {
  return conversations.reduce(
    (count, c) => count + (!c.archivedAt && !c.muted ? (summaries.get(c.id)?.unread ?? 0) : 0),
    0,
  );
}

export function partitionConversations(conversations: Conversation[], query: string) {
  const visible = conversations.filter(
    (c) => !c.archivedAt && c.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return {
    pinned: visible
      .filter((c) => c.pinnedAt)
      .sort((a, b) => compareListOrder(a, b) || b.pinnedAt! - a.pinnedAt! || a.id.localeCompare(b.id)),
    regular: visible
      .filter((c) => !c.pinnedAt)
      .sort((a, b) => compareListOrder(a, b) || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)),
  };
}
