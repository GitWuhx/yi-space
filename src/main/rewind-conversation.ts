import { liveStatuses, type AppState } from '../shared/types';

export function rewindConversation(
  state: AppState,
  conversationId: string,
  messageId: string,
  lastSeq: number,
) {
  const conversation = state.conversations.find((entry) => entry.id === conversationId && !entry.archivedAt);
  const history = state.messages.filter((message) => message.conversationId === conversationId);
  const target = history.find((message) => message.id === messageId && message.sender === 'user');
  if (!conversation || !target) throw new Error('只能从当前会话的用户消息撤回');
  if (history.some((message) => message.seq > lastSeq)) throw new Error('会话已有新消息，请重新选择撤回位置');
  if (state.runs.some((run) => run.conversationId === conversationId && liveStatuses.includes(run.status)))
    throw new Error('请先停止当前会话的执行，再撤回消息');

  const removed = history.filter((message) => message.seq >= target.seq);
  const messages = new Set(removed.map((message) => message.id));
  const prior = history.filter((message) => message.seq < target.seq);
  const publishTask = state.tasks.some((task) => !task.parentId && task.sourceMessageId === target.id);
  const keptRuns = new Set(prior.map((message) => message.runId).filter(Boolean));
  const affectedRuns = new Set(removed.map((message) => message.runId).filter(Boolean));
  for (const delivery of state.deliveries) {
    if (delivery.conversationId !== conversationId || !delivery.runId) continue;
    (messages.has(delivery.messageId) ? affectedRuns : keptRuns).add(delivery.runId);
  }
  const runs = new Set(
    state.runs
      .filter(
        (run) =>
          run.conversationId === conversationId &&
          !keptRuns.has(run.id) &&
          (affectedRuns.has(run.id) || run.startedAt >= target.createdAt),
      )
      .map((run) => run.id),
  );
  const affectedTasks = new Set(removed.flatMap((message) => (message.taskId ? [message.taskId] : [])));
  const tasks = new Set<string>();
  const priorMessages = new Map(prior.map((message) => [message.id, message]));
  for (const task of state.tasks.filter((task) => task.conversationId === conversationId)) {
    if (messages.has(task.sourceMessageId) || (task.parentId && tasks.has(task.parentId))) {
      tasks.add(task.id);
    } else if (affectedTasks.has(task.id) || (task.resultRunId && runs.has(task.resultRunId))) {
      task.status = 'interrupted';
      task.goal = priorMessages.get(task.sourceMessageId)?.text ?? task.goal;
      task.changes = task.changes.filter((change) => change.at < target.createdAt);
      task.plan = [];
      task.artifacts = [];
      task.updatedAt = Date.now();
      delete task.result;
      delete task.resultRunId;
      delete task.verification;
      delete task.unresolved;
      delete task.waitReason;
      if (task.collaboration) {
        task.collaboration.scope = task.goal;
        task.collaboration.confirmed = false;
        task.collaboration.grants = [];
      }
    }
  }

  state.messages = state.messages.filter((message) => !messages.has(message.id));
  state.tasks = state.tasks.filter((task) => !tasks.has(task.id));
  state.deliveries = state.deliveries.filter(
    (delivery) => !messages.has(delivery.messageId) && !(delivery.taskId && tasks.has(delivery.taskId)),
  );
  state.runs = state.runs.filter((run) => !runs.has(run.id));
  state.traces = state.traces.filter(
    (trace) =>
      !runs.has(trace.runId) &&
      !(
        affectedRuns.has(trace.runId) &&
        (trace.afterMessageSeq !== undefined
          ? trace.afterMessageSeq >= target.seq
          : trace.at >= target.createdAt)
      ),
  );
  const removedInteractions = new Set(removed.map((message) => message.interactionId));
  state.interactions = state.interactions.filter(
    (item) => !runs.has(item.runId) && !removedInteractions.has(item.id),
  );
  state.handoffs = state.handoffs.filter(
    (item) =>
      !messages.has(item.sourceMessageId) && !tasks.has(item.parentTaskId) && !tasks.has(item.rootTaskId),
  );
  state.mappings = state.mappings.filter((mapping) => mapping.conversationId !== conversationId);
  const waitingQueues = new Set(
    state.deliveries
      .filter(
        (delivery) =>
          delivery.conversationId === conversationId &&
          ['queued', 'sending', 'failed', 'uncertain'].includes(delivery.state),
      )
      .map((delivery) => `${conversationId}:${delivery.agentId}`),
  );
  state.queues = state.queues.filter(
    (queue) => !queue.id.startsWith(`${conversationId}:`) || waitingQueues.has(queue.id),
  );
  for (const message of state.messages) {
    if (message.taskId && tasks.has(message.taskId)) delete message.taskId;
    if (message.quote && messages.has(message.quote.messageId)) delete message.quote;
  }
  for (const run of state.runs) if (run.taskId && tasks.has(run.taskId)) delete run.taskId;
  for (const file of state.attachments) {
    if (file.messageId && messages.has(file.messageId)) {
      delete file.messageId;
      delete file.conversationId;
    }
  }
  conversation.readSeq = Math.min(conversation.readSeq, target.seq - 1);
  conversation.updatedAt = Date.now();
  return {
    text: target.text,
    mentions: target.mentions.filter((id) => id === 'all' || conversation.members.includes(id)),
    attachments: state.attachments.filter((file) => target.attachments.includes(file.id)),
    quote: prior.find((message) => message.id === target.quote?.messageId),
    publishTask,
  };
}
