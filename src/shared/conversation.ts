import type { AppState, Conversation, UserProfile } from './types';

export const limitName = (name: string) => Array.from(name).slice(0, 20).join('');
export const defaultGroupName = (names: string[], profile?: UserProfile) =>
  limitName([profile?.name || '我', ...names].join('、'));
export const userName = (c: Conversation, profile?: UserProfile) =>
  c.nickname?.trim() || profile?.name || '我';
export function publicConversation(s: Readonly<AppState>, c: Conversation) {
  return {
    id: c.id,
    kind: c.kind,
    name: c.name,
    announcement: c.announcement || '',
    remark: c.remark || '',
    user: {
      id: 'user',
      name: userName(c, s.settings.userProfile),
      description: s.settings.userProfile?.description || '',
    },
    leaderId: c.leaderId,
    members: c.members.map((id) => ({ id, name: s.agents.find((a) => a.id === id)?.name })),
  };
}
