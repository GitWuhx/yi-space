import type { Conversation, Message, Trace } from './types';

export interface ChatTurn {
  key: string;
  message: Message;
  earlier: Message[];
}

type TimelineEntry = { turn: ChatTurn; order: number } | { trace: Trace; order: number; summaries?: Trace[] };

export function groupChatTimeline(entries: TimelineEntry[]) {
  const timeline: TimelineEntry[] = [];
  for (const entry of entries.sort((left, right) => left.order - right.order)) {
    if ('trace' in entry && entry.trace.kind === 'reasoning') {
      const previous = timeline.at(-1);
      if (
        previous &&
        'trace' in previous &&
        previous.summaries &&
        previous.trace.runId === entry.trace.runId &&
        previous.order === entry.order
      ) {
        previous.summaries.push(entry.trace);
      } else {
        timeline.push({ ...entry, summaries: [entry.trace] });
      }
    } else {
      timeline.push(entry);
    }
  }
  return timeline;
}

const executionKey = (m: Message) => JSON.stringify([m.conversationId, m.senderId, m.runId]);
// Codex can end an action-only turn with an empty final message. Keep that raw
// record in storage, but it must not replace an actual result or create a bubble.
export const isEmptyRuntimeMessage = (m: Message) =>
  m.sender === 'agent' && !!m.runtimeItemId && !m.interactionId && !m.text.trim() && !m.attachments.length;

// Questions, addressed replies and final deliverables are conversation even
// when the runtime produced them through an application tool.
export const isToolProcessMessage = (m: Message) =>
  m.sender === 'agent' &&
  !m.interactionId &&
  !!m.taskAction &&
  !['report_result', 'ask_user', 'mention'].includes(m.taskAction.action);
export const isTurnMessage = (m: Message) =>
  m.sender === 'agent' && !!m.runId && !m.interactionId && (!!m.runtimeItemId || m.kind === 'task');

// Group only structured collaboration executions. Never compare text: two different
// turns may legitimately say "pass", and requests/explicit notifications stay separate.
export function collaborationRuns(messages: Message[]) {
  return new Set(messages.filter((m) => isTurnMessage(m) && m.kind === 'task').map(executionKey));
}
export function turnKey(m: Message, groupedRuns: Set<string>) {
  return isTurnMessage(m) && groupedRuns.has(executionKey(m)) ? executionKey(m) : undefined;
}

export function chatTurns(messages: Message[], kind: Conversation['kind']): ChatTurn[] {
  const sorted = messages.filter((m) => !isEmptyRuntimeMessage(m)).sort((a, b) => a.seq - b.seq);
  const groupedRuns = kind === 'group' ? collaborationRuns(sorted) : new Set<string>();
  const turns: ChatTurn[] = [];
  const byRun = new Map<string, ChatTurn>();
  for (const message of sorted) {
    const key = turnKey(message, groupedRuns);
    const turn = key ? byRun.get(key) : undefined;
    if (turn) {
      turn.earlier.push(turn.message);
      turn.message = message;
    } else {
      const entry = {
        key: key ?? message.id,
        message,
        earlier: [],
      };
      turns.push(entry);
      if (key) byRun.set(key, entry);
    }
  }
  // The latest actual text stays live while the source records remain intact and
  // expandable. Carry earlier deliverables forward so a final summary cannot hide files.
  return turns
    .sort((a, b) => a.message.seq - b.message.seq)
    .map((turn) =>
      turn.earlier.length
        ? {
            ...turn,
            message: {
              ...turn.message,
              taskId: turn.message.taskId ?? turn.earlier.findLast((m) => m.taskId)?.taskId,
              attachments: [...new Set([...turn.earlier, turn.message].flatMap((m) => m.attachments))],
            },
          }
        : turn,
    );
}
