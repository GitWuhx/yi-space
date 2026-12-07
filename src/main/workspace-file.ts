import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, readFileSync, realpathSync, renameSync, statSync } from 'node:fs';
import { open, realpath, rm } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { WorkspacePreview } from '../shared/workbench';

const textLimit = 1024 * 1024;
const imageTypes: Record<string, string> = {
  '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.gif': 'gif', '.webp': 'webp',
  '.ico': 'x-icon', '.bmp': 'bmp',
};

async function workspaceFile(root: string, path: string) {
  const target = await realpath(resolve(root, path));
  const rel = relative(root, target);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
    throw new Error('仅可访问当前工作区内的文件');
  return target;
}

function revision(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

function encoding(bytes: Buffer) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return 'utf-8';
}

function describe(target: string, bytes: Buffer): WorkspacePreview {
  const size = bytes.length;
  const image = imageTypes[extname(target).toLowerCase()];
  if (image) return { kind: 'image', size, content: 'data:image/' + image + ';base64,' + bytes.toString('base64') };
  try {
    const content = new TextDecoder(encoding(bytes), { fatal: true }).decode(bytes);
    if (!content.includes('\0')) return { kind: 'text', size, content, revision: revision(bytes) };
  } catch { /* Unsupported text encoding. */ }
  return { kind: 'binary', size };
}

async function readBytes(target: string, limit: number) {
  const file = await open(target, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('此项不是普通文件');
    if (stat.size > limit) return { stat };
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return { stat, bytes: bytes.subarray(0, offset) };
  } finally {
    await file.close();
  }
}

export async function previewWorkspaceFile(root: string, path: string): Promise<WorkspacePreview> {
  const target = await workspaceFile(root, path);
  const limit = imageTypes[extname(target).toLowerCase()] ? 8 * textLimit : textLimit;
  const { stat, bytes } = await readBytes(target, limit);
  return bytes ? describe(target, bytes) : { kind: 'large', size: stat.size };
}

export async function saveWorkspaceFile(root: string, path: string, content: string, expected: string) {
  const target = await workspaceFile(root, path);
  const { stat, bytes } = await readBytes(target, textLimit);
  const current = bytes && describe(target, bytes);
  if (!bytes || current?.kind !== 'text') throw new Error('仅支持编辑 1 MB 以内的文本文件');
  const conflict = '文件已在其他地方更改。请先复制需要保留的编辑，再刷新文件。';
  if (current.revision !== expected) throw new Error(conflict);
  if (content.includes('\0')) throw new Error('文本中不能包含空字符');

  // Textareas return LF. Restore the original line ending for files with a uniform convention.
  if (current.content.includes('\r\n') && !/[\r\n]/.test(current.content.replaceAll('\r\n', '')))
    content = content.replace(/\r\n|\r|\n/g, '\r\n');
  else if (current.content.includes('\r') && !current.content.includes('\n'))
    content = content.replace(/\r\n|\n/g, '\r');

  const charset = encoding(bytes);
  const bom = charset === 'utf-8'
    ? bytes.subarray(0, bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 3 : 0)
    : bytes.subarray(0, 2);
  const body = Buffer.from(content, charset === 'utf-8' ? 'utf8' : 'utf16le');
  const next = Buffer.concat([bom, charset === 'utf-16be' ? body.swap16() : body]);
  if (next.length > textLimit) throw new Error('文件内容超过 1 MB');
  accessSync(target, constants.W_OK);
  const temporary = join(dirname(target), '.yispace-' + randomUUID() + '.tmp');
  const file = await open(temporary, 'wx', stat.mode);
  try {
    try {
      await file.writeFile(next);
    } finally {
      await file.close();
    }
    // Keep the final check and rename together so concurrent saves in the app cannot interleave.
    if (realpathSync(resolve(root, path)) !== target || statSync(target).size !== bytes.length ||
        revision(readFileSync(target)) !== expected) throw new Error(conflict);
    renameSync(temporary, target);
    return describe(target, next);
  } finally {
    await rm(temporary, { force: true });
  }
}
