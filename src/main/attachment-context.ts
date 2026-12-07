import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, extname } from 'node:path';
import type { Attachment, AppState } from '../shared/types';
import type { ParsedDocument } from './document-parser';
import { folderContext } from './folder-attachment';

export async function prepareAttachment(attachment: Attachment): Promise<NonNullable<Attachment['context']>> {
  const unavailable = (notice: string): NonNullable<Attachment['context']> => ({
    version: 1,
    status: 'unavailable',
    notice,
    characters: 0,
  });
  if (
    attachment.context?.version === 1 &&
    ((attachment.kind !== 'image' && attachment.kind !== 'folder') || existsSync(attachment.path)) &&
    (!attachment.context.textPath || existsSync(attachment.context.textPath)) &&
    (attachment.context.images ?? []).every((i) => existsSync(i.path))
  )
    return attachment.context;
  if (!existsSync(attachment.path)) return unavailable('附件副本已不存在，请重新添加文件');
  if (attachment.kind === 'image')
    return { version: 1, status: 'ready', notice: '发送时将图片内容提供给模型', characters: 0 };
  let result: ParsedDocument;
  if (
    attachment.kind === 'file' &&
    !['.pdf', '.docx', '.xlsx', '.pptx'].includes(extname(attachment.name).toLowerCase())
  )
    return {
      version: 1,
      status: 'unavailable',
      notice: '此格式仅保存文件，尚不支持自动读取正文',
      characters: 0,
    };
  if (attachment.kind === 'folder') {
    result = await folderContext(attachment);
  } else if (attachment.kind === 'text') {
    let text: string;
    try {
      text = readFileSync(attachment.path, 'utf8');
    } catch {
      return unavailable('附件正文无法读取，请检查文件访问权限');
    }
    result = {
      text: text.slice(0, 64000),
      images: [],
      status: text.length > 64000 ? 'partial' : 'ready',
      notice: text.length > 64000 ? '正文前 64000 字符将进入上下文，超出部分未包含' : '正文将直接进入上下文',
    };
  } else {
    const { utilityProcess } = await import('electron');
    result = await new Promise<ParsedDocument>((resolve) => {
      const worker = utilityProcess.fork(join(__dirname, 'document-worker.js'), [], {
        stdio: 'pipe',
        serviceName: 'YiSpace 文档读取',
        execArgv: ['--max-old-space-size=256'],
      });
      worker.stdout?.resume();
      let processError = '';
      worker.stderr?.on('data', (chunk) => {
        processError = (processError + String(chunk)).slice(-1000);
      });
      let done = false;
      const finish = (value: ParsedDocument) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        worker.kill();
        resolve(value);
      };
      const failed = (notice: string): ParsedDocument => ({
        text: '',
        images: [],
        status: 'unavailable',
        notice,
      });
      const timer = setTimeout(() => finish(failed('正文读取超时，请拆分文件后重试')), 30000);
      worker.once('message', finish);
      worker.once('exit', (code) =>
        finish(
          failed(`正文解析进程已结束（${code}）：${processError.trim().slice(0, 300) || '请重新导入文件'}`),
        ),
      );
      worker.once('spawn', () => worker.postMessage({ path: attachment.path }));
    }).catch(
      (error): ParsedDocument => ({
        text: '',
        images: [],
        status: 'unavailable',
        notice: `正文读取未能启动：${String(error).slice(0, 180)}`,
      }),
    );
  }
  const textPath = result.text ? attachment.path + '.context.txt' : undefined;
  const images: { page: number; path: string }[] = [];
  const generated: string[] = [];
  try {
    if (textPath) {
      generated.push(textPath);
      writeFileSync(textPath, result.text, 'utf8');
    }
    for (const image of result.images) {
      const path = `${attachment.path}.page-${image.page}.png`;
      generated.push(path);
      writeFileSync(path, image.data);
      images.push({ page: image.page, path });
    }
  } catch {
    for (const path of generated) {
      try {
        rmSync(path, { force: true });
      } catch {
        /* Preserve the original failure. */
      }
    }
    return unavailable('正文缓存保存失败，请检查磁盘空间和文件访问权限后重新添加');
  }
  return {
    version: 1,
    status: result.status,
    notice: result.notice,
    characters: result.text.length,
    textPath,
    images,
    pages: result.pages,
  };
}

export function recentAttachments(
  state: Readonly<AppState>,
  conversationId: string,
  maxSeq = Infinity,
  extraIds: string[] = [],
) {
  const ids = [
    ...extraIds,
    ...state.messages
      .filter((m) => m.conversationId === conversationId && m.seq <= maxSeq)
      .sort((a, b) => b.seq - a.seq)
      .flatMap((m) => m.attachments),
  ];
  return [...new Set(ids)]
    .slice(0, 10)
    .map((id) => state.attachments.find((a) => a.id === id))
    .filter((a): a is Attachment => !!a);
}

export function attachmentInput(attachments: Attachment[], images: string[]) {
  let remaining = 128000;
  return attachments.map((a) => {
    const context = a.context;
    const raw =
      context?.textPath && existsSync(context.textPath)
        ? readFileSync(context.textPath, 'utf8')
        : a.kind === 'text' && existsSync(a.path)
          ? readFileSync(a.path, 'utf8')
          : '';
    const content = raw.slice(0, Math.min(remaining, 64000));
    remaining -= content.length;
    const selectedImages: number[] = [];
    if (a.kind === 'image' && existsSync(a.path) && images.length < 12) images.push(a.path);
    for (const image of context?.images ?? [])
      if (images.length < 12 && existsSync(image.path)) {
        images.push(image.path);
        selectedImages.push(image.page);
      }
    return {
      id: a.id,
      name: a.name,
      kind: a.kind,
      path: a.path,
      content: content || undefined,
      status: content.length < raw.length ? 'partial' : context?.status,
      notice: context?.notice ?? (a.kind === 'image' ? '图片内容随本次请求提供' : '尚未取得正文'),
      truncated: content.length < raw.length,
      includedImagePages: selectedImages,
      imageLimitReached:
        a.kind === 'image'
          ? !images.includes(a.path)
          : selectedImages.length < (context?.images?.length ?? 0),
    };
  });
}
