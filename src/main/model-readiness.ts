import type { AppState } from '../shared/types';

const modelPauseReasons = new Set([
  '联系人模型待配置',
  '联系人或模型不可用',
  '供应商变更后请重新确认联系人模型',
]);

// A configured model is ready to try. Provider validation happens at runtime;
// saving a key must not introduce a separate per-contact confirmation gate.
export function repairModelReadiness(s: AppState): Set<string> {
  for (const agent of s.agents) {
    if (agent.deleted) continue;
    if (!agent.model?.trim() && agent.presetId && s.provider.defaultModel.trim()) {
      agent.model = s.provider.defaultModel;
      agent.revision++;
    }
    agent.modelPending = !agent.model?.trim();
  }
  const recovered = new Set<string>();
  for (const queue of s.queues) {
    if (!queue.paused || !modelPauseReasons.has(queue.reason ?? '')) continue;
    const items = s.deliveries.filter(
      (d) =>
        `${d.conversationId}:${d.agentId}` === queue.id &&
        ['queued', 'failed', 'uncertain', 'sending'].includes(d.state),
    );
    if (!items.length || items.some((d) => d.state !== 'failed' || d.runId)) continue;
    const { conversationId, agentId } = items[0];
    const conversation = s.conversations.find((c) => c.id === conversationId && !c.archivedAt);
    const agent = s.agents.find((a) => a.id === agentId && !a.deleted);
    // Recover only fresh sessions that have never started any execution. Real
    // failures, uncertain deliveries, user stops and archived work stay paused.
    if (
      !conversation?.members.includes(agentId) ||
      !agent?.model.trim() ||
      agent.modelPending ||
      s.runs.some((r) => r.conversationId === conversationId) ||
      s.mappings.some((m) => m.conversationId === conversationId) ||
      items.some(
        (d) =>
          d.taskId &&
          s.tasks.some((t) => t.id === d.taskId && ['completed', 'cancelled', 'failed'].includes(t.status)),
      )
    )
      continue;
    for (const delivery of items) {
      delivery.state = 'queued';
      delivery.error = undefined;
      const task = s.tasks.find((t) => t.id === delivery.taskId);
      if (task) {
        task.status = 'pending';
        task.waitReason = undefined;
      }
    }
    queue.paused = false;
    queue.reason = undefined;
    recovered.add(queue.id);
  }
  return recovered;
}
