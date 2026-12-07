import type { Interaction, Message, Run, Trace } from './types';

export function needsRunPlaceholder(
  run: Run,
  messages: Message[],
  traces: Trace[],
  interactions: Interaction[],
) {
  if (interactions.some((i) => i.runId === run.id && i.state === 'pending')) return false;
  if (
    messages.some(
      (m) =>
        m.runId === run.id &&
        m.sender === 'agent' &&
        !m.interactionId &&
        (m.text.trim() || m.attachments.length),
    )
  )
    return false;
  return !traces.some(
    (t) =>
      t.runId === run.id &&
      ['tool', 'reasoning'].includes(t.kind) &&
      (t.detail.trim() || t.status === 'started'),
  );
}
