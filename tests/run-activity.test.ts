import { expect, it } from 'vitest';
import { needsRunPlaceholder } from '../src/shared/run-activity';
import type { Run, Message, Trace, Interaction } from '../src/shared/types';

it('shows one initial placeholder, then removes it as soon as this run has visible output', () => {
  const run = { id: 'current', status: 'thinking' } as Run;
  const message = {
    id: 'm',
    conversationId: 'c',
    seq: 1,
    senderId: 'a',
    senderName: 'AI',
    avatar: '',
    createdAt: 1,
    kind: 'text',
    mentions: [],
    runId: 'current',
    sender: 'agent',
    text: '回答的第一段',
    attachments: [],
  } as Message;
  expect(needsRunPlaceholder(run, [], [], [])).toBe(true);
  expect(needsRunPlaceholder(run, [{ ...message, runId: 'previous' }], [], [])).toBe(true);
  expect(needsRunPlaceholder(run, [message], [], [])).toBe(false);
  // A late reasoning/status event must not add a duplicate thinking bubble.
  expect(needsRunPlaceholder({ ...run, status: 'thinking' }, [message], [], [])).toBe(false);
  expect(
    needsRunPlaceholder(
      run,
      [],
      [{ runId: run.id, kind: 'tool', status: 'started', detail: '' } as Trace],
      [],
    ),
  ).toBe(false);
  expect(
    needsRunPlaceholder(run, [], [{ runId: run.id, kind: 'reasoning', detail: '核对内容' } as Trace], []),
  ).toBe(false);
  expect(needsRunPlaceholder(run, [], [], [{ runId: run.id, state: 'pending' } as Interaction])).toBe(false);
});
