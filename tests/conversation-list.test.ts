import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addMessage, Store } from '../src/main/store';
import {
  archiveAndNewConversation,
  archiveConversation,
  deleteArchivedConversations,
  markConversationRead,
  pinConversation,
} from '../src/main/conversation-list';
import {
  notificationCount,
  partitionConversations,
  summarizeConversations,
} from '../src/shared/conversation-list';

const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'yispace-chat-list-'));
  const store = new Store(root);
  stores.push(store);
  store.mutate((s) => {
    for (let i = 0; i < 7; i++)
      s.conversations.push({
        id: `c${i}`,
        kind: 'direct',
        name: `Chat ${i}`,
        avatar: '',
        members: [],
        leaderId: '',
        createdAt: i,
        updatedAt: i,
        readSeq: 0,
      });
  });
  return store;
}

describe('personal conversation preferences and unread state', () => {
  it('deletes archived conversation records atomically and preserves other chats and shared attachments across reopen', () => {
    const store = fixture();
    store.mutate((s) => {
      archiveConversation(s, 'c0', true);
      archiveConversation(s, 'c1', true);
      for (const cid of ['c0', 'c1', 'c2']) {
        const message = addMessage(s, {
          conversationId: cid,
          sender: 'user',
          senderId: 'user',
          senderName: '我',
          avatar: '',
          kind: 'text',
          text: cid,
          attachments: [cid + '-file', 'shared'],
          mentions: [],
        });
        s.tasks.push({
          id: cid + '-task',
          conversationId: cid,
          status: 'completed',
          artifacts: [],
          sourceMessageId: message.id,
          rootId: cid + '-task',
        } as any);
        s.runs.push({ id: cid + '-run', conversationId: cid, status: 'completed' } as any);
        s.traces.push({ id: cid + '-trace', runId: cid + '-run' } as any);
        s.interactions.push({ id: cid + '-interaction', runId: cid + '-run' } as any);
        s.deliveries.push({ id: cid + '-delivery', conversationId: cid, state: 'accepted' } as any);
        s.mappings.push({ id: cid + ':agent', conversationId: cid } as any);
        s.queues.push({ id: cid + ':agent', paused: true });
        s.memories.push({ id: cid + '-memory', conversationId: cid } as any);
        s.handoffs.push({
          id: cid + '-handoff',
          sourceMessageId: message.id,
          rootTaskId: cid + '-task',
          parentTaskId: cid + '-task',
        } as any);
        s.attachments.push({ id: cid + '-file', conversationId: cid, messageId: message.id } as any);
      }
      s.attachments.push({ id: 'shared', conversationId: 'c0', messageId: s.messages[0].id } as any);
      s.memories.push({ id: 'global-memory' } as any);
    });
    const before = structuredClone(store.state);
    expect(() => store.mutate((s) => deleteArchivedConversations(s, ['c0', 'c2']))).toThrow('已归档');
    expect(store.state).toEqual(before);
    store.mutate((s) => {
      s.runs[0].status = 'working';
    });
    expect(() => store.mutate((s) => deleteArchivedConversations(s, ['c0', 'c1']))).toThrow('仍在执行');
    expect(store.state.conversations).toHaveLength(7);
    store.mutate((s) => {
      s.runs[0].status = 'completed';
    });
    expect(store.mutate((s) => deleteArchivedConversations(s, ['c0', 'c1', 'c0']))).toEqual({ deleted: 2 });
    expect(store.state.conversations).toHaveLength(5);
    for (const table of [
      'messages',
      'tasks',
      'runs',
      'traces',
      'interactions',
      'deliveries',
      'mappings',
      'queues',
      'handoffs',
    ] as const)
      expect(store.state[table]).toHaveLength(1);
    expect(store.state.memories.map((m) => m.id)).toEqual(['c2-memory', 'global-memory']);
    expect(store.state.attachments.map((a) => a.id)).toEqual(['c2-file', 'shared']);
    expect(store.state.attachments[1].conversationId).toBeUndefined();
    const reopened = new Store(store.root);
    stores.push(reopened);
    expect(reopened.state.conversations.some((c) => ['c0', 'c1'].includes(c.id))).toBe(false);
    expect(reopened.state.messages[0].conversationId).toBe('c2');
  });
  it.each(['group', 'direct'] as const)(
    'archives a %s and starts isolated history while transferring preferences',
    (kind) => {
      const store = fixture();
      store.mutate((s) => {
        s.agents.push({ id: 'a', deleted: false, permissionMode: 'full' } as any);
        Object.assign(s.conversations[0], {
          kind,
          members: ['a'],
          leaderId: 'a',
          announcement: '公告',
          nickname: '我的昵称',
          muted: true,
          pinnedAt: 10,
          readSeq: 19,
        });
        for (let i = 1; i < 5; i++) s.conversations[i].pinnedAt = i;
        addMessage(s, {
          conversationId: 'c0',
          sender: 'user',
          senderId: 'user',
          senderName: '我',
          avatar: '',
          kind: 'text',
          text: '旧消息',
          attachments: [],
          mentions: [],
        });
        s.mappings.push({ id: 'old', conversationId: 'c0', agentId: 'a', threadId: 'old-thread' } as any);
        s.deliveries.push({ id: 'pending', conversationId: 'c0', agentId: 'a', state: 'queued' } as any);
      });
      const fresh = store.mutate((s) => archiveAndNewConversation(s, 'c0'));
      expect(fresh).toMatchObject({
        kind,
        members: ['a'],
        leaderId: 'a',
        readSeq: 0,
        announcement: '公告',
        nickname: '我的昵称',
        muted: true,
        pinnedAt: 10,
      });
      expect(fresh.id).not.toBe('c0');
      expect(store.state.conversations[0].archivedAt).toBeTruthy();
      expect(store.state.messages.filter((m) => m.conversationId === 'c0')).toHaveLength(1);
      expect(store.state.messages.filter((m) => m.conversationId === fresh.id)).toHaveLength(0);
      expect(store.state.mappings.filter((m) => m.conversationId === fresh.id)).toHaveLength(0);
      expect(store.state.deliveries[0].state).toBe('discarded');
      expect(partitionConversations(store.state.conversations, '').pinned).toHaveLength(5);
      expect(() => store.mutate((s) => archiveAndNewConversation(s, 'c0'))).toThrow('已归档');
      store.mutate((s) => archiveConversation(s, 'c0', false));
      expect(store.state.messages[0].text).toBe('旧消息');
      expect(store.state.conversations[0].pinnedAt).toBeUndefined();
    },
  );

  it('leaves the original conversation intact if no member is available', () => {
    const store = fixture();
    expect(() => store.mutate((s) => archiveAndNewConversation(s, 'c0'))).toThrow('可用联系人');
    expect(store.state.conversations[0].archivedAt).toBeUndefined();
    expect(store.state.conversations).toHaveLength(7);
  });
  it('limits pins transactionally, accepts repeated requests and frees an archived slot', () => {
    const store = fixture();
    for (let i = 0; i < 5; i++) store.mutate((s) => pinConversation(s, `c${i}`, true));
    const timestamp = store.state.conversations[0].pinnedAt;
    store.mutate((s) => pinConversation(s, 'c0', true));
    expect(store.state.conversations[0].pinnedAt).toBe(timestamp);
    expect(() => store.mutate((s) => pinConversation(s, 'c5', true))).toThrow('最多置顶 5 个');
    expect(store.state.conversations[5].pinnedAt).toBeUndefined();
    store.mutate((s) => archiveConversation(s, 'c0', true));
    expect(() => store.mutate((s) => pinConversation(s, 'c0', true))).toThrow('已归档');
    store.mutate((s) => pinConversation(s, 'c5', true));
    store.mutate((s) => archiveConversation(s, 'c0', false));
    expect(store.state.conversations[0].pinnedAt).toBeUndefined();
    expect(partitionConversations(store.state.conversations, '').pinned).toHaveLength(5);
    store.mutate((s) => pinConversation(s, 'c5', false));
    store.mutate((s) => pinConversation(s, 'c0', true));
    expect(partitionConversations(store.state.conversations, '').pinned).toHaveLength(5);
  });

  it('keeps pinned ordering stable when messages arrive and searches pinned names', () => {
    const store = fixture();
    store.mutate((s) => {
      s.conversations[0].pinnedAt = 10;
      s.conversations[1].pinnedAt = 20;
      s.conversations[0].updatedAt = 1000;
      s.conversations[6].archivedAt = 30;
    });
    const sorted = partitionConversations(store.state.conversations, '');
    expect(sorted.pinned.map((c) => c.id)).toEqual(['c1', 'c0']);
    expect(sorted.regular.map((c) => c.id)).toEqual(['c5', 'c4', 'c3', 'c2']);
    expect(partitionConversations(store.state.conversations, ' CHAT 0 ').pinned.map((c) => c.id)).toEqual([
      'c0',
    ]);
  });

  it('counts agent messages once, keeps muted unread and excludes archived/muted aggregate alerts', () => {
    const store = fixture();
    store.mutate((s) => {
      for (const c of s.conversations)
        for (const sender of ['user', 'system', 'agent', 'agent'] as const)
          addMessage(s, {
            conversationId: c.id,
            sender,
            senderId: sender,
            senderName: sender,
            avatar: '',
            kind: 'text',
            text: 'message',
            attachments: [],
            mentions: [],
          });
      s.conversations[0].muted = true;
      s.conversations[1].archivedAt = 100;
      markConversationRead(s, 'c2', 3);
      // Streaming deltas update the existing message; they are not separate unread messages.
      s.messages.at(-1)!.text += ' another delta';
    });
    const summaries = summarizeConversations(
      store.state.conversations,
      store.state.messages.slice().reverse(),
    );
    expect(summaries.get('c0')?.unread).toBe(2);
    expect(summaries.get('c2')?.unread).toBe(1);
    expect(summaries.get('c6')?.last?.seq).toBe(4);
    expect(notificationCount(store.state.conversations, summaries)).toBe(9);
  });

  it('read receipts are monotonic and never consume messages that have not arrived', () => {
    const store = fixture();
    const message = {
      conversationId: 'c0',
      sender: 'agent' as const,
      senderId: 'a',
      senderName: 'A',
      avatar: '',
      kind: 'text' as const,
      text: 'hello',
      attachments: [],
      mentions: [],
    };
    store.mutate((s) => {
      addMessage(s, message);
      markConversationRead(s, 'c0', 999);
      markConversationRead(s, 'c0', 0);
      addMessage(s, message);
    });
    expect(store.state.conversations[0].readSeq).toBe(1);
    expect(summarizeConversations(store.state.conversations, store.state.messages).get('c0')?.unread).toBe(1);
  });

  it('persists pin, mute, collapse and read preferences without publishing group messages', () => {
    const store = fixture();
    store.mutate((s) => {
      pinConversation(s, 'c0', true);
      s.conversations[0].muted = true;
      s.settings.pinnedCollapsed = true;
    });
    const reloaded = new Store(store.root);
    stores.push(reloaded);
    expect(reloaded.state.conversations[0]).toMatchObject({ pinnedAt: expect.any(Number), muted: true });
    expect(reloaded.state.settings.pinnedCollapsed).toBe(true);
    expect(reloaded.state.messages).toHaveLength(0);
  });
});
