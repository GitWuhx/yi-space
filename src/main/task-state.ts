import type { AppState, Task } from '../shared/types';
import { liveStatuses } from '../shared/types';
import { taskHasWork, taskTree, runnableDelivery } from '../shared/task-state';
import { serialDependencyBlocked, taskRoot } from '../shared/task-execution';

export const MAX_RESULT_CONTINUATIONS = 50;
const terminal = ['completed', 'failed', 'cancelled', 'interrupted'];
export const taskSettled = (t: Task) => ['review', 'completed'].includes(t.status);

// Derive waiting from real executions/queues, never from a child awaiting manual acceptance.
// This also repairs idle ledgers from older releases without replaying any model/tool request.
export function reconcileTaskStates(s: AppState) {
  const ordered = s.tasks.slice().sort((a, b) => taskTree(s, a.id).size - taskTree(s, b.id).size);
  for (const task of ordered) {
    if (terminal.includes(task.status)) continue;
    if (s.runs.some((r) => r.taskId === task.id && liveStatuses.includes(r.status))) continue;
    let status: Task['status'];
    let reason: string | undefined;
    const own = s.deliveries.filter(
      (d) => d.taskId === task.id && ['queued', 'sending', 'failed', 'uncertain'].includes(d.state),
    );
    const children = s.tasks.filter((t) => t.parentId === task.id);
    if (
      own.some(
        (d) =>
          d.state === 'sending' ||
          (d.state === 'queued' && runnableDelivery(s, d.conversationId, d.agentId, d.taskId)),
      )
    )
      status = 'pending';
    else if (own.length) {
      const predecessor = own.some((d) => d.state === 'queued' && serialDependencyBlocked(s, d.taskId));
      const progressing =
        predecessor &&
        (s.runs.some((r) => taskRoot(s, r.taskId)?.id === task.rootId && liveStatuses.includes(r.status)) ||
          s.deliveries.some(
            (d) =>
              taskRoot(s, d.taskId)?.id === task.rootId &&
              d.state === 'queued' &&
              runnableDelivery(s, d.conversationId, d.agentId, d.taskId),
          ));
      status = progressing ? 'pending' : 'blocked';
      reason = predecessor
        ? progressing
          ? '串行任务：等待前序成员返回结果。'
          : '前序任务未完成，请先处理前序任务后继续。'
        : '消息投递已暂停或未确认，请先处理会话中的待投递消息。';
    } else if (taskHasWork(s, taskTree(s, task.id))) status = 'waiting_children';
    else if (children.some((t) => !taskSettled(t))) {
      status = 'blocked';
      reason = '没有正在执行的成员；子任务有失败、中断或待处理项，请查看子任务后继续。';
    } else if (
      task.status === 'blocked' &&
      (task.waitReason?.includes('自动协作已达到') || task.waitReason?.includes('原委托者已移除'))
    ) {
      status = 'blocked';
      reason = task.waitReason;
    } else if (task.plan.some((step) => step.status !== 'completed')) {
      status = 'blocked';
      reason = '计划仍有未完成步骤，请查看执行结果后继续。';
    } else {
      if (!task.agentId && children.length)
        task.result = children
          .map((c) => `${s.agents.find((a) => a.id === c.agentId)?.name ?? '成员'}：${c.result ?? ''}`)
          .join('\n');
      status = task.result || children.length ? 'completed' : 'blocked';
      reason = status === 'completed' ? undefined : '本轮已停止，但没有交付结果。请指定恢复点继续。';
    }
    if (task.status !== status || task.waitReason !== reason) {
      task.status = status;
      task.waitReason = reason;
      task.updatedAt = Date.now();
    }
  }
}
