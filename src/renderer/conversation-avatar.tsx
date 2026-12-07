import type { Agent, Conversation } from '../shared/types';
import { Avatar } from './ui';
import { defaultUserProfile } from '../shared/profile';

// WeChat-style rows: incomplete first rows are centered above complete rows.
const rowsByCount: Record<number, number[]> = {
  1: [1],
  2: [2],
  3: [1, 2],
  4: [2, 2],
  5: [2, 3],
  6: [3, 3],
  7: [1, 3, 3],
  8: [2, 3, 3],
  9: [3, 3, 3],
};
export function ConversationAvatar({
  conversation,
  agents,
  userAvatar = defaultUserProfile.avatar,
  size = 42,
}: {
  conversation: Conversation;
  agents: Agent[];
  userAvatar?: string;
  size?: number;
}) {
  if (conversation.kind !== 'group') return <Avatar value={conversation.avatar} size={size} />;
  const values = [
    userAvatar,
    ...conversation.members
      .map((id) => agents.find((a) => a.id === id && !a.deleted))
      .filter((a): a is Agent => !!a)
      .map((a) => a.avatar),
  ].slice(0, 9);
  const rows = rowsByCount[values.length];
  const gap = size * 0.035;
  const cell = (size - gap * (Math.max(...rows) + 1)) / Math.max(...rows);
  let offset = 0;
  return (
    <span
      className="conversation-avatar"
      role="img"
      aria-label={`${conversation.name}群头像`}
      data-count={values.length}
      style={{ width: size, height: size, gap, padding: gap, borderRadius: size * 0.18 }}
    >
      {rows.map((n, i) => {
        const row = values.slice(offset, (offset += n));
        return (
          <span className="conversation-avatar-row" key={i} style={{ gap }}>
            {row.map((value, j) => (
              <Avatar key={j} value={value} size={cell} />
            ))}
          </span>
        );
      })}
    </span>
  );
}
