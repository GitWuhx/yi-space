import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AppState, Conversation, Message } from '../shared/types';
import type { ScheduledJob, ScheduleEntry } from '../shared/schedules';
import type { Store } from './store';

const scheduleInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    agentId: z.string().min(1),
    prompt: z.string().trim().min(1).max(32000),
    nextAt: z.number().int().positive().max(8640000000000000),
    intervalMinutes: z.number().int().min(0).max(525600),
    maxRuns: z.number().int().min(1).max(10000),
    mode: z.enum(['separate', 'shared']),
  })
  .strict();

export function createSchedule(state: AppState, raw: unknown) {
  const input = scheduleInput.parse(raw);
  if (!state.agents.some((a) => a.id === input.agentId && !a.deleted))
    throw new Error('请选择可用的执行联系人');
  const job: ScheduledJob = {
    ...input,
    maxRuns: input.intervalMinutes ? input.maxRuns : 1,
    id: randomUUID(),
    paused: false,
    history: [],
  };
  state.schedules.push(job);
  return job;
}

function recordAttempt(job: ScheduledJob, entry: ScheduleEntry) {
  job.history.push(entry);
  const period = job.intervalMinutes * 60000;
  if (period) {
    entry.dueAt = job.nextAt + Math.floor((entry.at - job.nextAt) / period) * period;
    job.nextAt = entry.dueAt + period;
  }
}

export function dispatchDueSchedules(
  store: Store,
  now: number,
  enqueue: (s: AppState, conversationId: string, text: string) => Message,
) {
  for (const job of store.state.schedules) {
    if (job.paused || job.history.length >= job.maxRuns || job.nextAt > now) continue;
    store.mutate((s) => {
      const current = s.schedules.find((row) => row.id === job.id)!;
      const entry: ScheduleEntry = { id: randomUUID(), dueAt: current.nextAt, at: now, status: 'queued' };
      const agent = s.agents.find((a) => a.id === current.agentId && !a.deleted);
      if (!agent) {
        current.paused = true;
        entry.status = 'failed';
        entry.error = '执行联系人已删除';
      } else {
        let chat = s.conversations.find((c) => c.id === current.sharedConversationId && !c.archivedAt);
        if (!chat) {
          const name =
            current.mode === 'shared'
              ? current.name
              : `${current.name} · 第 ${current.history.length + 1} 次`;
          chat = {
            id: randomUUID(),
            kind: 'direct',
            name,
            avatar: agent.avatar,
            leaderId: agent.id,
            members: [agent.id],
            scheduleId: current.id,
            readSeq: 0,
            createdAt: now,
            updatedAt: now,
          } satisfies Conversation;
          s.conversations.push(chat);
          if (current.mode === 'shared') current.sharedConversationId = chat.id;
        }
        entry.conversationId = chat.id;
        entry.messageId = enqueue(s, chat.id, current.prompt).id;
      }
      recordAttempt(current, entry);
    });
  }
}

// Preserve the last execution result even after its conversation is archived or removed.
export function syncScheduleHistory(s: AppState) {
  for (const job of s.schedules)
    for (const entry of job.history) {
      if (!entry.messageId || ['completed', 'cancelled'].includes(entry.status)) continue;
      const delivery = s.deliveries.find((d) => d.messageId === entry.messageId);
      if (!delivery) {
        if (!['failed', 'interrupted'].includes(entry.status)) entry.status = 'cancelled';
        continue;
      }
      const run = delivery.runId && s.runs.find((r) => r.id === delivery.runId);
      if (delivery.state === 'discarded') entry.status = 'cancelled';
      else if (delivery.state === 'failed') entry.status = 'failed';
      else if (delivery.state === 'uncertain') entry.status = 'interrupted';
      else entry.status = run ? run.status : 'queued';
      entry.error = delivery.error ?? (run ? run.error : undefined);
    }
}
