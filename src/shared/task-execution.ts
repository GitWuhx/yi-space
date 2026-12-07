import type { AppState, Task } from './types';

export function executionMode(task: Task) {
  return (
    task.executionMode ??
    (/斗地主|轮流|依次|串行|turn.by.turn|sequential/i.test(task.goal) ? 'serial' : 'parallel')
  );
}

export function taskRoot(s: Readonly<AppState>, taskId?: string) {
  const task = s.tasks.find((t) => t.id === taskId);
  return task && (s.tasks.find((t) => t.id === task.rootId) ?? task);
}

export function serialPredecessors(s: Readonly<AppState>, task: Task) {
  if (!task.parentId) return [];
  const siblings = s.tasks.filter((t) => t.parentId === task.parentId);
  return siblings.slice(
    0,
    siblings.findIndex((t) => t.id === task.id),
  );
}

export function serialDependencyBlocked(s: Readonly<AppState>, taskId?: string) {
  let task = s.tasks.find((t) => t.id === taskId);
  const root = taskRoot(s, taskId);
  if (!task || !root || executionMode(root) !== 'serial') return false;
  const visited = new Set<string>();
  while (task && !visited.has(task.id)) {
    visited.add(task.id);
    if (serialPredecessors(s, task).some((t) => !['completed', 'review'].includes(t.status))) return true;
    task = s.tasks.find((t) => t.id === task!.parentId);
  }
  return false;
}
