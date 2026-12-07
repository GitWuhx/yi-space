import { expect, it } from 'vitest';
import { addMessage, emptyState, newTask } from '../src/main/store';
import { rewindConversation } from '../src/main/rewind-conversation';
import { compareListOrder, moveListEntry } from '../src/shared/list-order';
import { terminalLaunchArguments, terminalResumeArguments } from '../src/shared/terminal-command';

function fixture() {
  const state = emptyState('fixture');
  const conversation = {
    id: 'chat',
    kind: 'group' as const,
    name: '',
    avatar: '',
    members: ['agent'],
    leaderId: 'agent',
    createdAt: 0,
    updatedAt: 0,
    readSeq: 3,
  };
  state.conversations.push(conversation);
  const add = (text: string) =>
    addMessage(state, {
      conversationId: 'chat',
      sender: 'user',
      senderId: 'user',
      senderName: '我',
      avatar: '',
      text,
      kind: 'text',
      mentions: [],
      attachments: [],
    });
  const first = add('保留');
  const target = add('重新编辑');
  target.quote = { messageId: first.id, summary: first.text };
  target.mentions = ['agent'];
  target.attachments.push('file');
  state.attachments.push({
    id: 'file',
    name: 'note',
    mime: 'text/plain',
    path: 'note.txt',
    size: 1,
    kind: 'text',
    messageId: target.id,
    conversationId: 'chat',
  });
  newTask(state, conversation, target, 'agent');
  const answer = add('后续回复');
  answer.sender = 'agent';
  state.mappings.push({
    id: 'mapping',
    conversationId: 'chat',
    agentId: 'agent',
    threadId: 'old',
    fingerprint: '',
    lastSeq: 3,
  });
  return { state, target, first, answer };
}

it('restores the original draft and invalidates the deleted timeline and runtime context', () => {
  const { state, target, first } = fixture();
  expect(rewindConversation(state, 'chat', target.id, 3)).toMatchObject({
    text: target.text,
    mentions: ['agent'],
    publishTask: true,
    quote: first,
    attachments: [{ id: 'file' }],
  });
  expect(state.messages).toEqual([first]);
  expect(state.tasks).toHaveLength(0);
  expect(state.mappings).toHaveLength(0);
  expect(state.attachments[0].messageId).toBeUndefined();
  expect(state.conversations[0].readSeq).toBe(1);
});

it('rejects a stale confirmation or an agent target before deleting any messages', () => {
  const { state, target, answer } = fixture();
  expect(() => rewindConversation(state, 'chat', target.id, 2)).toThrow('新消息');
  expect(() => rewindConversation(state, 'chat', answer.id, 3)).toThrow('用户消息');
  expect(state.messages).toHaveLength(3);
});

it('retains an earlier task when rewinding a later supplement and drops its obsolete result', () => {
  const { state, target, first, answer } = fixture();
  const task = state.tasks[0];
  task.sourceMessageId = first.id;
  task.result = answer.text;
  first.taskId = target.taskId = answer.taskId = task.id;
  const draft = rewindConversation(state, 'chat', target.id, answer.seq);
  expect(draft.publishTask).toBe(false);
  expect(state.tasks).toHaveLength(1);
  expect(state.tasks[0]).toMatchObject({ status: 'interrupted', goal: first.text });
  expect(state.tasks[0].result).toBeUndefined();
  expect(state.messages[0].taskId).toBe(task.id);
});

it('moves a row in either direction and rejects missing targets', () => {
  const records = ['first', 'second', 'third'].map((id) => ({ id }));
  moveListEntry(records, 'first', 'third');
  expect(
    records
      .slice()
      .sort(compareListOrder)
      .map((entry) => entry.id),
  ).toEqual(['second', 'third', 'first']);
  moveListEntry(records.slice().sort(compareListOrder), 'first', 'second');
  expect(records.slice().sort(compareListOrder)).toEqual(records);
  expect(() => moveListEntry(records, 'first', 'archived')).toThrow();
});

it('uses the native Codex picker until an explicit session is saved and applies each option once', () => {
  expect(terminalResumeArguments({ resumePicker: true })).toEqual(['resume', '--all']);
  expect(terminalResumeArguments({ resumePicker: true, sessionId: 'picked' })).toEqual(['resume', 'picked']);
  expect(terminalLaunchArguments({ resumePicker: true })).toEqual(['resume','--all','--yolo','--no-daemon']);
  expect(terminalLaunchArguments({ sessionId: 'picked' })).toEqual(['resume','picked','--yolo','--no-daemon']);
});
