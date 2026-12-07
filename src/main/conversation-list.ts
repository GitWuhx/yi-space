import type { AppState, Conversation } from '../shared/types';
import { liveStatuses } from '../shared/types';
import { randomUUID } from 'node:crypto';
import { MAX_PINNED_CONVERSATIONS } from '../shared/conversation-list';

export function pinConversation(s: AppState, id: string, pinned: boolean) {
  const c = s.conversations.find((c) => c.id === id && !c.archivedAt);
  if (!c) throw new Error('会话不存在或已归档');
  if (pinned && !c.pinnedAt) {
    if (s.conversations.filter((item) => item.scheduleId === c.scheduleId && !item.archivedAt && item.pinnedAt).length >= MAX_PINNED_CONVERSATIONS)
      throw new Error(`最多置顶 ${MAX_PINNED_CONVERSATIONS} 个会话，请先取消一个置顶`);
    c.pinnedAt = Date.now();
    delete c.listOrder;
  } else if (!pinned && c.pinnedAt) {
    delete c.pinnedAt;
    delete c.listOrder;
  }
}

export function archiveConversation(s: AppState, id: string, archived: boolean) {
  const c = s.conversations.find((c) => c.id === id);
  if (!c) throw new Error('会话不存在');
  c.archivedAt = archived ? Date.now() : undefined;
  delete c.listOrder;
  if (archived) c.pinnedAt = undefined;
  else c.updatedAt = Date.now();
}

export function deleteArchivedConversations(s: AppState, ids: string[]) {
  if (!ids.length) throw new Error('请选择要删除的归档会话');
  if (ids.some(id => !s.conversations.find(c => c.id === id)?.archivedAt))
    throw new Error('仅支持删除已归档的会话，请刷新后重试');
  return deleteConversations(s, ids);
}

export function deleteConversations(s: AppState, ids: string[]) {
  const selected = new Set(ids);
  if (ids.some(id => !s.conversations.some(c => c.id === id))) throw new Error('会话不存在');
  if (s.runs.some((r) => selected.has(r.conversationId) && liveStatuses.includes(r.status)))
    throw new Error('所选会话仍在执行，请先停止任务后再删除');
  const messages = new Set(s.messages.filter((m) => selected.has(m.conversationId)).map((m) => m.id));
  const tasks = new Set(s.tasks.filter((t) => selected.has(t.conversationId)).map((t) => t.id));
  const runs = new Set(s.runs.filter((r) => selected.has(r.conversationId)).map((r) => r.id));
  const attachments = new Set([
    ...s.messages.filter((m) => messages.has(m.id)).flatMap((m) => m.attachments),
    ...s.tasks.filter((t) => tasks.has(t.id)).flatMap((t) => t.artifacts),
    ...s.attachments.filter((a) => a.conversationId && selected.has(a.conversationId)).map((a) => a.id),
  ]);
  s.conversations = s.conversations.filter((c) => !selected.has(c.id));
  s.messages = s.messages.filter((m) => !selected.has(m.conversationId));
  s.tasks = s.tasks.filter((t) => !selected.has(t.conversationId));
  s.runs = s.runs.filter((r) => !selected.has(r.conversationId));
  s.deliveries = s.deliveries.filter((d) => !selected.has(d.conversationId));
  s.traces = s.traces.filter((t) => !runs.has(t.runId));
  s.interactions = s.interactions.filter((i) => !runs.has(i.runId));
  s.mappings = s.mappings.filter((m) => !selected.has(m.conversationId));
  s.memories = s.memories.filter((m) => !m.conversationId || !selected.has(m.conversationId));
  s.queues = s.queues.filter((q) => !selected.has(q.id.slice(0, q.id.lastIndexOf(':'))));
  s.handoffs = s.handoffs.filter(
    (h) => !messages.has(h.sourceMessageId) && !tasks.has(h.rootTaskId) && !tasks.has(h.parentTaskId),
  );
  const retainedAttachments = new Set([
    ...s.messages.flatMap((m) => m.attachments),
    ...s.tasks.flatMap((t) => t.artifacts),
  ]);
  s.attachments = s.attachments.filter((a) => !attachments.has(a.id) || retainedAttachments.has(a.id));
  for (const attachment of s.attachments) {
    if (attachment.conversationId && selected.has(attachment.conversationId))
      delete attachment.conversationId;
    if (attachment.messageId && messages.has(attachment.messageId)) delete attachment.messageId;
  }
  for (const message of s.messages)
    if (message.quote && messages.has(message.quote.messageId)) delete message.quote;
  for (const conversation of s.conversations)
    if (conversation.successorId && selected.has(conversation.successorId)) delete conversation.successorId;
  for (const job of s.schedules) {
    if (job.sharedConversationId && selected.has(job.sharedConversationId)) delete job.sharedConversationId;
    for (const entry of job.history) {
      if (!entry.conversationId || !selected.has(entry.conversationId)) continue;
      delete entry.conversationId;
      delete entry.messageId;
      if (liveStatuses.includes(entry.status)) entry.status = 'cancelled';
    }
  }
  return { deleted: selected.size };
}

function newFromConversation(s: AppState, old: Conversation, name: string): Conversation {
  const members = old.members.filter((id) => s.agents.some((a) => a.id === id && !a.deleted));
  if (!members.length) throw new Error('会话已无可用联系人，请先添加成员');
  const now = Date.now();
  const fresh: Conversation = {
    id: randomUUID(),
    kind: old.kind,
    name,
    avatar: old.avatar,
    members,
    leaderId: members.includes(old.leaderId) ? old.leaderId : members[0],
    announcement: old.announcement,
    remark: old.remark,
    nickname: old.nickname,
    workspace: old.workspace,
    muted: old.muted,
    foldToolCalls: old.foldToolCalls,
    modelOverride: old.modelOverride,
    scheduleId: old.scheduleId,
    createdAt: now,
    updatedAt: now,
    readSeq: 0,
  };
  s.conversations.push(fresh);
  return fresh;
}

export function duplicateConversation(s: AppState, id: string) {
  const old = s.conversations.find((c) => c.id === id && !c.archivedAt);
  if (!old) throw new Error('会话不存在或已归档');
  const base = old.name.replace(/（复制\d+）$/, '');
  const prefix = `${base}（复制`;
  let next = 1n;
  for (const conversation of s.conversations) {
    if (!conversation.name.startsWith(prefix)) continue;
    const suffix = /^(\d+)）$/.exec(conversation.name.slice(prefix.length));
    if (suffix && BigInt(suffix[1]) >= next) next = BigInt(suffix[1]) + 1n;
  }
  return newFromConversation(s, old, `${prefix}${next}）`);
}

export function successorConversation(s: AppState, old: Conversation) {
  const existing = s.conversations.find((c) => c.id === old.successorId && !c.archivedAt);
  if (existing) return existing;
  const fresh = newFromConversation(s, old, old.name);
  old.successorId = fresh.id;
  const job = s.schedules.find(job => job.sharedConversationId === old.id);
  if (job) job.sharedConversationId = fresh.id;
  return fresh;
}

export function archiveAndNewConversation(s: AppState, id: string): Conversation {
  const old = s.conversations.find((c) => c.id === id && !c.archivedAt);
  if (!old) throw new Error('会话不存在或已归档');
  const fresh = newFromConversation(s, old, old.name);
  old.successorId = fresh.id;
  const job = s.schedules.find(job => job.sharedConversationId === old.id);
  if (job) job.sharedConversationId = fresh.id;
  fresh.pinnedAt = old.pinnedAt;
  archiveConversation(s, old.id, true);
  // Leave history and runtime mappings on the archived conversation; never replay its queue.
  for (const delivery of s.deliveries)
    if (delivery.conversationId === old.id && ['queued', 'failed', 'uncertain'].includes(delivery.state))
      delivery.state = 'discarded';
  return fresh;
}

export function markConversationRead(s: AppState, id: string, seq: number) {
  const c = s.conversations.find((c) => c.id === id && !c.archivedAt);
  if (!c) return;
  // A stale or out-of-range renderer request must not hide future incoming messages.
  const lastSeq = s.messages.reduce((last, m) => (m.conversationId === id ? Math.max(last, m.seq) : last), 0);
  c.readSeq = Math.max(c.readSeq, Math.min(seq, lastSeq));
}
