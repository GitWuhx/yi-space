import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { messageLinkTarget, messageLinkUrl } from '../src/shared/message-link';
import { MessageMarkdown } from '../src/renderer/message-markdown';

it.each([
  ['C:/Users/test/report.pdf', 'C:\\Users\\test\\report.pdf'],
  ['D:\\work\\结果.txt', 'D:\\work\\结果.txt'],
  ['/D:/work/report.md:12:3', 'D:\\work\\report.md'],
  ['D:/work/report.md#L12-L20', 'D:\\work\\report.md'],
  ['file:///C:/Test%20Folder/%E6%96%87%E4%BB%B6.pdf', 'C:\\Test Folder\\文件.pdf'],
  ['file://localhost/D:/work/report.pdf', 'D:\\work\\report.pdf'],
  ['file://server/share/report.pdf', '\\\\server\\share\\report.pdf'],
  ['\\\\server\\share\\report.pdf', '\\\\server\\share\\report.pdf'],
  ['C:/work/100%25.txt', 'C:\\work\\100%.txt'],
  ['C:/work/has%2520text.txt', 'C:\\work\\has%20text.txt'],
  ['C:/work/with%23L12.txt', 'C:\\work\\with#L12.txt'],
])('recognizes file link %s', (href, value) => {
  expect(messageLinkTarget(href)).toEqual({ kind: 'file', value });
  expect(messageLinkUrl(href)).toBe(href);
});

it.each([
  'javascript:alert(1)',
  'data:text/html,test',
  'vbscript:foo',
  'ftp://example.com/a',
  'C:relative.txt',
  '../secret',
  '\\\\?\\C:\\file',
  '\\\\.\\pipe\\name',
  'C:/work/file.txt:secret',
  'file:///C:/file?query=1',
  'C:/a%00b.txt',
  'C:/a\nb.txt',
  'https://',
  '//example.com',
])('does not activate unsupported links: %s', (href) => {
  expect(messageLinkTarget(href)).toBeUndefined();
  expect(messageLinkUrl(href)).toBe('');
});

it('keeps web query strings and fragments', () => {
  expect(messageLinkTarget('https://example.com/a?q=1#part')).toEqual({
    kind: 'web',
    value: 'https://example.com/a?q=1#part',
  });
});

it('preserves Windows paths through Markdown while rejecting executable URL schemes', () => {
  const html = renderToStaticMarkup(
    createElement(MessageMarkdown, {
      children:
        '[结果](<C:/Test Folder/结果.pdf>) [引用](/D:/work/result.txt:5) [网页](https://example.com) [危险](javascript:alert%281%29)',
    }),
  );
  expect(html.match(/class="markdown-link"/g)).toHaveLength(3);
  expect(html).toContain('C:/Test%20Folder/');
  expect(html).not.toContain('href="javascript:');
  expect(html).toContain('<span>危险</span>');
});
