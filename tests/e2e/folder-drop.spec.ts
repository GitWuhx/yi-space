import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, readFile, readdir, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { attachmentInput } from '../../src/main/attachment-context';
import type { Attachment } from '../../src/shared/types';
import { launchTestElectron } from './launch-electron';

test('Explorer drops a folder and file together and keeps an independent snapshot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'YiSpace mixed drop '));
  const data = join(root, 'data');
  const folder = join(root, '资料.txt');
  const note = join(root, '说明.md');
  const outside = join(root, 'outside');
  await mkdir(outside);
  await mkdir(join(folder, '甲'), { recursive: true });
  await mkdir(join(folder, '乙'));
  await mkdir(join(folder, '空目录'));
  await writeFile(join(folder, '甲', 'notes.txt'), '第一份记录');
  await writeFile(join(folder, '乙', 'notes.txt'), '第二份记录');
  await writeFile(note, '单独拖入的文件');
  await symlink(outside, join(folder, '外部链接'), 'junction');
  const env = { ...process.env, YISPACE_DATA_DIR: data };
  delete (env as NodeJS.ProcessEnv).ELECTRON_RUN_AS_NODE;
  const executablePath = process.env.YISPACE_TEST_EXECUTABLE;
  const app = await launchTestElectron({ executablePath, args: executablePath ? [] : [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    await page.getByText('跳过登录，直接进入').click();
    await page.evaluate(async () => {
      const agent = await window.yispace.call<{ id: string }>('agent.save', { name: '拖放测试' });
      await window.yispace.call('conversation.direct', agent.id);
    });
    await page.locator('.sidebar-list .list-item').first().click();
    const input = page.getByLabel('消息输入');
    await expect(input).toBeVisible();
    const bounds = (await input.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const drag = {
      x: bounds.x + 10,
      y: bounds.y + 10,
      data: { items: [], files: [note, folder], dragOperationsMask: 1 },
    };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const)
      await cdp.send('Input.dispatchDragEvent', { type, ...drag });
    await expect(page.locator('.draft-file-card')).toHaveCount(2);
    await expect(page.locator('.draft-files')).toContainText('文件夹 · 2 个文件');
    const items = await page.evaluate(
      async () => (await window.yispace.call<{ attachments: Attachment[] }>('snapshot')).attachments,
    );
    const imported = items.find((a) => a.kind === 'folder')!;
    expect(imported.name).toBe('资料.txt');
    expect(imported.skippedEntries).toBe(1);
    expect(await readdir(imported.path)).not.toContain('外部链接');
    await writeFile(join(folder, '甲', 'notes.txt'), '原内容已更改');
    expect(await readFile(join(imported.path, '甲', 'notes.txt'), 'utf8')).toBe('第一份记录');
    expect((await stat(join(imported.path, '空目录'))).isDirectory()).toBe(true);
    const context = attachmentInput(items, []).find((a) => a.kind === 'folder')!.content;
    for (const part of ['甲/notes.txt', '乙/notes.txt', '空目录/', '第一份记录', '第二份记录'])
      expect(context).toContain(part);
    expect(attachmentInput(items, []).find((a) => a.kind === 'text')!.content).toContain('单独拖入的文件');

    const originalCopies = (await readdir(join(data, 'attachments'))).sort();
    const large = join(outside, 'large.bin');
    await writeFile(large, '');
    await truncate(large, 26 * 1024 * 1024);
    for (const [source, error] of [
      [outside, /25 MB/],
      [root, /包含 YiSpace 附件目录/],
    ] as const)
      await expect(
        page.evaluate(
          (paths) =>
            window.yispace.call(
              'attachment.import',
              paths.map((path) => ({ path })),
            ),
          [note, source],
        ),
      ).rejects.toThrow(error);
    expect((await readdir(join(data, 'attachments'))).sort()).toEqual(originalCopies);
    await page.getByRole('button', { name: '移除附件 资料.txt' }).click();
    await expect(page.locator('.draft-file-card')).toHaveCount(1);
  } finally {
    await app.close();
  }
});
