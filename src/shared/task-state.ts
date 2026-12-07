import { serialDependencyBlocked } from './task-execution';
import type { AppState, Task } from './types';
import { liveStatuses } from './types';

export function taskTree(s: Readonly<AppState>, taskId: string) {
  const ids = new Set([taskId]);
  for (let pass = 0; pass < s.tasks.length; pass++) {
    const before = ids.size;
    for (const t of s.tasks) if (t.parentId && ids.has(t.parentId)) ids.add(t.id);
    if (ids.size === before) break;
  }
  return ids;
}

export function runnableDelivery(
  s: Readonly<AppState>,
  conversationId: string,
  agentId: string,
  taskId?: string,
) {
  return (
    !serialDependencyBlocked(s, taskId) &&
    !s.queues.some((q) => q.id === `${conversationId}:${agentId}` && q.paused)
  );
}

export function taskHasWork(s: Readonly<AppState>, ids: Set<string>) {
  return (
    s.runs.some((r) => r.taskId && ids.has(r.taskId) && liveStatuses.includes(r.status)) ||
    s.deliveries.some(
      (d) =>
        d.taskId &&
        ids.has(d.taskId) &&
        (d.state === 'sending' ||
          (d.state === 'queued' && runnableDelivery(s, d.conversationId, d.agentId, d.taskId))),
    )
  );
}

export function canDeleteTask(s: Readonly<AppState>, task: Task) {
  return !task.parentId && !taskHasWork(s, taskTree(s, task.id));
}

export function conversationActivity(s: Readonly<AppState>, conversationId: string) {
  const runs = s.runs.filter((r) => r.conversationId === conversationId && liveStatuses.includes(r.status));
  if (runs.some((r) => r.status === 'waiting_user'))
    return { kind: 'reply', label: '待回复', title: '等待你回复' } as const;
  if (runs.length) return { kind: 'running', label: '进行中', title: '任务进行中' } as const;
  const deliveries = s.deliveries.filter((d) => d.conversationId === conversationId);
  if (
    deliveries.some(
      (d) =>
        d.state === 'sending' ||
        (d.state === 'queued' && runnableDelivery(s, d.conversationId, d.agentId, d.taskId)),
    )
  )
    return { kind: 'queued', label: '排队中', title: '消息等待执行' } as const;
  const tasks = s.tasks.filter((t) => t.conversationId === conversationId);
  if (
    tasks.some((t) => t.status === 'blocked') ||
    deliveries.some((d) => ['queued', 'failed', 'uncertain'].includes(d.state))
  )
    return { kind: 'blocked', label: '待处理', title: '执行已暂停，请查看任务或待投递消息' } as const;
  if (tasks.some((t) => t.status === 'waiting_children'))
    return { kind: 'blocked', label: '待处理', title: '等待成员结果，请查看任务进展' } as const;
  return undefined;
}
