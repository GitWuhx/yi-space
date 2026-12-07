import { useLayoutEffect, useState } from 'react';
import { MessageMarkdown as Markdown } from './message-markdown';
import remarkGfm from 'remark-gfm';
import type { Message } from '../shared/types';
import { CopyableCode, CopyButton } from './copy-button';
import { missingMentions } from '../shared/mentions';

export function TurnHistory({
  messages,
  mentionName,
  reveal,
}: {
  messages: Message[];
  mentionName: (id: string) => string;
  reveal: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    if (reveal) setExpanded(true);
  }, [reveal]);
  if (!messages.length) return null;
  return (
    <details className="turn-history" open={expanded || reveal}
      onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>
        本轮过程 <span>{messages.length}</span>
      </summary>
      {(expanded || reveal) && <div className="turn-history-content">
        {messages.map((message) => (
          <section key={message.id} id={`message-${message.id}`}>
            <div className="turn-history-heading">
              <span>{message.kind === 'task' ? '协作记录' : '过程发言'}</span>
              <time>{new Date(message.createdAt).toLocaleTimeString('zh-CN', { hour12: false })}</time>
              <CopyButton value={message.text} label="复制本轮过程" />
            </div>
            {!!missingMentions(message.text, message.mentions, mentionName).length && (
              <div className="turn-history-mentions">
                {missingMentions(message.text, message.mentions, mentionName)
                  .map((id) => `@${mentionName(id)}`)
                  .join(' ')}
              </div>
            )}
            <Markdown
              remarkPlugins={[remarkGfm]}
              components={{
                pre: CopyableCode,
                img: ({ alt }) => <span>[图片：{alt || '未加载'}]</span>,
              }}
            >
              {message.text}
            </Markdown>
          </section>
        ))}
      </div>}
    </details>
  );
}
