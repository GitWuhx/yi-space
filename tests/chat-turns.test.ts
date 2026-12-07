import { describe, expect, it } from 'vitest';
import { chatTurns } from '../src/shared/chat-turns';
import { summarizeConversations } from '../src/shared/conversation-list';
import type { Conversation, Message } from '../src/shared/types';

const conversation: Conversation = {
  id: 'group',
  kind: 'group',
  name: '牌局',
  avatar: '',
  members: ['a', 'b'],
  leaderId: 'a',
  createdAt: 1,
  updatedAt: 1,
  readSeq: 0,
};
const message = (seq: number, extra: Partial<Message> = {}): Message => ({
  id: `m${seq}`,
  conversationId: 'group',
  seq,
  createdAt: seq,
  sender: 'agent',
  senderId: 'a',
  senderName: '老板',
  avatar: '',
  text: '不出',
  kind: 'text',
  runId: 'r1',
  runtimeItemId: `item${seq}`,
  attachments: [],
  mentions: ['b'],
  ...extra,
});

describe('collaboration reply presentation', () => {
  it('keeps the actual result when an action is followed by an empty or whitespace final message', () => {
    const records = [
      message(1, { text: '开始核对出牌' }),
      message(2, {
        kind: 'task',
        runtimeItemId: undefined,
        text: '出炸弹：5、5、5、5，剩12张。',
        attachments: ['cards'],
      }),
      message(3, { text: '' }),
      message(4, { text: ' \n\t' }),
    ];
    const before = JSON.stringify(records);
    const [turn] = chatTurns(records, 'group');
    expect(turn.message).toMatchObject({
      id: 'm2',
      text: '出炸弹：5、5、5、5，剩12张。',
      attachments: ['cards'],
    });
    expect(turn.earlier.map((m) => m.id)).toEqual(['m1']);
    expect(JSON.stringify(records)).toBe(before);
  });
  it('shows the first real streaming text without empty bubbles, while keeping attachments and requests', () => {
    const empty = message(1, { text: '' });
    expect(chatTurns([empty], 'group')).toEqual([]);
    expect(chatTurns([empty], 'direct')).toEqual([]);
    empty.text = '正';
    expect(chatTurns([empty], 'group')[0].message.text).toBe('正');
    const records = [
      message(2, { text: '', attachments: ['file'] }),
      message(3, { text: '', interactionId: 'request' }),
    ];
    expect(chatTurns(records, 'group').map((t) => t.message.id)).toEqual(['m2', 'm3']);
  });
  it('does not replace the conversation preview or add unread alerts for empty runtime endings', () => {
    const records = [message(1, { kind: 'task', text: '出三带一：444Q' }), message(2, { text: '' })];
    expect(summarizeConversations([conversation], records).get('group')).toMatchObject({
      unread: 1,
      last: { id: 'm1', text: '出三带一：444Q' },
    });
    expect(summarizeConversations([{ ...conversation, readSeq: 1 }], records).get('group')?.unread).toBe(0);
    records[1].text = '补充：剩16张';
    expect(summarizeConversations([{ ...conversation, readSeq: 1 }], records).get('group')).toMatchObject({
      unread: 1,
      last: { id: 'm2' },
    });
  });
  it('shows one live reply for commentary, structured result and final without modifying sources', () => {
    const original = [
      message(1, { text: '我首出顺子3到9' }),
      message(2, {
        kind: 'task',
        runtimeItemId: undefined,
        text: '实际出牌3 4 5 6 7 8 9，剩13张',
        taskId: 't1',
        attachments: ['file'],
      }),
      message(3, { text: '出顺子，剩13张' }),
    ];
    const before = JSON.stringify(original);
    const [turn] = chatTurns(original, 'group');
    expect(chatTurns(original, 'group')).toHaveLength(1);
    expect(turn.message).toMatchObject({
      id: 'm3',
      text: '出顺子，剩13张',
      attachments: ['file'],
      taskId: 't1',
    });
    expect(turn.earlier.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(JSON.stringify(original)).toBe(before);
    expect(chatTurns(original.slice(0, 2), 'group')[0].key).toBe(turn.key);
    original[2].text += '，轮到产品';
    expect(chatTurns(original, 'group')[0].message.text).toContain('轮到产品');
  });
  it('does not merge separate turns, members, conversations, approvals, or explicit notifications', () => {
    const records = [
      message(1),
      message(2, { kind: 'task', runtimeItemId: undefined }),
      message(3, { interactionId: 'approval', runtimeItemId: undefined }),
      message(4, { text: '通知另一位成员', runtimeItemId: undefined }),
      message(5, { runId: 'r2', kind: 'task' }),
      message(6, { senderId: 'b', kind: 'task' }),
      message(7, { conversationId: 'other', kind: 'task' }),
    ];
    expect(chatTurns(records, 'group').map((t) => t.message.id)).toEqual([
      'm2',
      'm3',
      'm4',
      'm5',
      'm6',
      'm7',
    ]);
    expect(chatTurns(records, 'direct')).toHaveLength(7);
    expect(chatTurns([message(1), message(2)], 'group')).toHaveLength(2);
  });
  it('keeps every earlier record and each attachment when multiple reports occur in one run', () => {
    const records = [
      message(1, { kind: 'task', attachments: ['a'] }),
      message(2, { kind: 'task', attachments: ['a', 'b'] }),
      message(3),
      message(4),
    ];
    const [turn] = chatTurns(records, 'group');
    expect(turn.earlier).toEqual(records.slice(0, 3));
    expect(turn.message.attachments).toEqual(['a', 'b']);
  });
  it('places the current reply after intervening approval replies instead of moving it into the past', () => {
    const records = [
      message(1),
      message(2, { interactionId: 'approval' }),
      message(3, { sender: 'user', runtimeItemId: undefined }),
      message(4, { kind: 'task' }),
      message(5),
    ];
    expect(chatTurns(records, 'group').map((t) => t.message.id)).toEqual(['m2', 'm3', 'm5']);
  });
  it('counts each unread collaboration turn once while keeping later updates and approvals unread', () => {
    const records = [
      message(1),
      message(2, { kind: 'task' }),
      message(3),
      message(4, { interactionId: 'approval' }),
      message(5, { runId: 'r2', kind: 'task' }),
    ];
    expect(summarizeConversations([conversation], records.slice().reverse()).get('group')?.unread).toBe(3);
    expect(summarizeConversations([{ ...conversation, readSeq: 2 }], records).get('group')?.unread).toBe(3);
    expect(summarizeConversations([{ ...conversation, readSeq: 3 }], records).get('group')?.unread).toBe(2);
    expect(summarizeConversations([{ ...conversation, kind: 'direct' }], records).get('group')?.unread).toBe(
      5,
    );
  });
});
