import Markdown, { defaultUrlTransform, type Options } from 'react-markdown';
import { messageLinkUrl } from '../shared/message-link';
import { MessageLink } from './message-link';

export function MessageMarkdown({ components, ...props }: Options) {
  return (
    <Markdown
      {...props}
      urlTransform={(url, key) => (key === 'href' ? messageLinkUrl(url) : defaultUrlTransform(url))}
      components={{ ...components, a: MessageLink }}
    />
  );
}
