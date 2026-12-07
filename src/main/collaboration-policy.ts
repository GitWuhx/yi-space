import { executionMode } from '../shared/task-execution';
import type { AppState, Conversation, Message, Run, Task } from '../shared/types';

export function messageParticipants(c: Conversation, mentions: string[]): string[] {
  if (c.kind === 'direct') return c.members.slice(0, 1);
  const selected = mentions.flatMap((target) =>
    target === 'all' ? [c.leaderId, ...c.members.filter((id) => id !== c.leaderId)] : [target],
  );
  const fallback = c.replyMode === 'mentions' ? [] : c.replyMode === 'all' ? c.members : [c.leaderId];
  return [...new Set(selected.length ? selected : fallback)].filter((id) => c.members.includes(id));
}

export function initializeCollaboration(task: Task, c: Conversation, source: Message) {
  const members = messageParticipants(c, source.mentions);
  task.executionMode ??= executionMode(task);
  task.collaboration = {
    leaderId: task.agentId,
    members: [...new Set([task.agentId, ...members])],
    confirmed: true,
    scope: task.goal,
    grants: [],
  };
}

export function collaborationRoot(s: Readonly<AppState>, run: Run) {
  const task = s.tasks.find((t) => t.id === run.taskId);
  return task && (s.tasks.find((t) => t.id === task.rootId) ?? task);
}

