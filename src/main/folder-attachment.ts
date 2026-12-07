import { copyFile, mkdir, opendir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import type { Attachment } from '../shared/types';
import type { ParsedDocument } from './document-parser';

const maxBytes = 25 * 1024 * 1024;
const maxEntries = 4096;
const maxCharacters = 64000;

export const textTypes = new Set([
  '.txt',
  '.md',
  '.json',
  '.csv',
  '.tsv',
  '.log',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.css',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.sql',
  '.toml',
  '.ini',
  '.c',
  '.cpp',
  '.h',
  '.rs',
  '.go',
  '.java',
]);

async function* walk(root: string): AsyncGenerator<{ name: string; type: 'folder' | 'file' | 'other' }> {
  const pending = [''];
  let count = 0;
  while (pending.length) {
    const parent = pending.pop()!;
    const directory = await opendir(join(root, parent));
    for await (const entry of directory) {
      if (++count > maxEntries) throw new Error(`单个文件夹最多可添加 ${maxEntries} 个文件和子目录`);
      const name = parent ? parent + '/' + entry.name : entry.name;
      if (entry.isDirectory()) pending.push(name);
      yield { name, type: entry.isDirectory() ? 'folder' : entry.isFile() ? 'file' : 'other' };
    }
  }
}

/** The destination is a fresh, caller-owned directory in the attachment store. */
export async function copyFolder(source: string, destination: string) {
  const root = await realpath(source);
  const offset = relative(root, await realpath(dirname(destination)));
  if (offset !== '..' && !offset.startsWith('..' + sep) && !isAbsolute(offset))
    throw new Error('所选文件夹包含 YiSpace 附件目录，请选择其中需要发送的文件或子目录');
  let size = 0;
  let skippedEntries = 0;
  for await (const entry of walk(root)) {
    const from = join(root, entry.name);
    const to = join(destination, entry.name);
    if (entry.type === 'folder') await mkdir(to);
    else if (entry.type === 'file') {
      if (size + (await stat(from)).size > maxBytes)
        throw new Error(`${basename(source)} 超过 25 MB 文件夹大小限制`);
      await copyFile(from, to);
      size += (await stat(to)).size;
      if (size > maxBytes) throw new Error(`${basename(source)} 超过 25 MB 文件夹大小限制`);
    } else skippedEntries++;
  }
  return { size, skippedEntries };
}

export async function folderContext(attachment: Attachment): Promise<ParsedDocument> {
  const paths: string[] = [];
  const texts: string[] = [];
  let files = 0;
  for await (const entry of walk(attachment.path)) {
    if (entry.type === 'other') continue;
    paths.push(entry.name + (entry.type === 'folder' ? '/' : ''));
    if (entry.type === 'file') {
      files++;
      if (textTypes.has(extname(entry.name).toLowerCase())) texts.push(entry.name);
    }
  }
  let text = '目录清单\n' + (paths.sort().join('\n') || '（空文件夹）');
  let partial = text.length > maxCharacters;
  text = text.slice(0, maxCharacters);
  for (const name of texts.sort()) {
    if (text.length >= maxCharacters) {
      partial = true;
      break;
    }
    const path = join(attachment.path, name);
    if ((await stat(path)).size > 1024 * 1024) {
      partial = true;
      continue;
    }
    const bytes = await readFile(path);
    let body: string;
    try {
      if (bytes.includes(0)) throw new Error('binary');
      body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      partial = true;
      continue;
    }
    const section = `\n\n--- ${name} ---\n${body}`;
    const remaining = maxCharacters - text.length;
    partial ||= section.length > remaining;
    text += section.slice(0, remaining);
  }
  const skipped = attachment.skippedEntries ?? 0;
  const notice = [
    `文件夹 · ${files} 个文件`,
    partial ? '部分目录或文本可从副本中查看' : '目录清单已就绪',
    skipped ? `已跳过 ${skipped} 个链接或特殊条目` : '',
  ]
    .filter(Boolean)
    .join('，');
  return { text, status: partial || skipped ? 'partial' : 'ready', images: [], notice };
}
