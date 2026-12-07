import { launchTestElectron } from './launch-electron';
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

let cleanup: ElectronApplication | undefined;
async function restoreClipboard(app: ElectronApplication) {
  await app.evaluate(async ({ clipboard }) => {
    if ((globalThis as any).yispaceClipboardBackup) {
      await clipboard.write((globalThis as any).yispaceClipboardBackup);
      delete (globalThis as any).yispaceClipboardBackup;
    }
  });
}
test.afterEach(async () => {
  if (cleanup) {
    await restoreClipboard(cleanup).catch(() => {});
    await cleanup.close().catch(() => {});
  }
  cleanup = undefined;
});
const snapshot = (page: Page) => page.evaluate(() => window.yispace.call<any>('snapshot'));

test('two-person groups, member collages, drawers, native file paste, drag and archive recovery', async () => {
  test.setTimeout(120000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 文件归档 '));
  const env: Record<string, string> = Object.fromEntries(
    Object.entries({ ...process.env, YISPACE_DATA_DIR: root }).filter(
      (x): x is [string, string] => typeof x[1] === 'string',
    ),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  const packaged = process.env.YISPACE_TEST_EXECUTABLE;
  const launch = () =>
    launchTestElectron({
      ...(packaged ? { executablePath: resolve(packaged), args: [] } : { args: [resolve('.')] }),
      env,
    });
  let app = await launch();
  cleanup = app;
  let page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.getByText('跳过登录，直接进入').click();
  const agents = await page.evaluate(async () => {
    const result = [];
    for (const [i, name] of ['小意', '阿橙', '知知', '墨白', '星河', '小舟', '青禾', '林林'].entries())
      result.push(
        await window.yispace.call<any>('agent.save', {
          name,
          avatar: ['🤖', '🍊', '🦉', '🐼', '🌟', '⛵', '🌱', '🌲'][i],
        }),
      );
    return result;
  });
  await page.getByRole('button', { name: '创建群聊', exact: true }).click();
  await page.getByRole('button', { name: '小意', exact: true }).click();
  await page.getByRole('button', { name: '完成', exact: true }).click();
  await expect(page.getByRole('heading', { name: '我、小意', exact: true })).toBeVisible();
  const group = (await snapshot(page)).conversations[0];
  expect(group.kind).toBe('group');
  expect(group.members).toEqual([agents[0].id]);
  const selectedAvatar = page.locator('.sidebar-list .list-item.selected .conversation-avatar');
  await expect(selectedAvatar).toHaveAttribute('data-count', '2');

  await page.getByRole('button', { name: '成员与会话详情' }).click();
  await expect(page.getByRole('button', { name: '新增群成员', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '移除群成员', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '新增群成员', exact: true }).click();
  await expect(page.locator('.member-select-list .member-option')).toHaveCount(7);
  await page.getByRole('button', { name: '阿橙', exact: true }).click();
  await page.getByRole('button', { name: '添加成员', exact: true }).click();
  await expect(selectedAvatar).toHaveAttribute('data-count', '3');
  await page.getByRole('button', { name: '移除群成员', exact: true }).click();
  await expect(page.locator('.member-select-list .member-option')).toHaveCount(2);
  await page.getByRole('button', { name: '阿橙', exact: true }).click();
  await page.getByRole('button', { name: '移除成员', exact: true }).click();
  await expect(selectedAvatar).toHaveAttribute('data-count', '2');
  await page.getByRole('button', { name: '移除群成员', exact: true }).click();
  await page.getByRole('button', { name: '小意', exact: true }).click();
  await expect(page.getByRole('button', { name: '移除成员', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByLabel('消息输入').click();
  await expect(page.locator('.members-panel')).toBeHidden();
  await page.getByRole('button', { name: '成员与会话详情' }).click();
  await page.locator('.message-list').click({ position: { x: 20, y: 20 } });
  await expect(page.locator('.members-panel')).toBeHidden();

  // Native clipboard data is eagerly copied, then restored before exit, including custom formats.
  await app.evaluate(async ({ clipboard, ClipboardItem }) => {
    const original = await clipboard.read();
    (globalThis as any).yispaceClipboardBackup = await Promise.all(
      original.map(
        async (item) =>
          new ClipboardItem(
            Object.fromEntries(
              await Promise.all(item.types.map(async (type) => [type, await item.getType(type)])),
            ),
          ),
      ),
    );
  });
  const files = ['文档.txt', '方案.docx', '报表.xlsx', '汇报.pptx'].map((name) => join(root, name));
  // Office fixtures are opaque bytes: this test validates transport and cards, not document parsing.
  files.forEach((path, i) =>
    writeFileSync(path, i === 0 ? '原文件内容 preserved' : Buffer.from([0x50, 0x4b, i, 0, 1, 2])),
  );
  const script = `$ProgressPreference = 'SilentlyContinue'; Add-Type -AssemblyName System.Windows.Forms; $list = New-Object System.Collections.Specialized.StringCollection; ${files.map((path) => `[void]$list.Add('${path.replace(/'/g, "''")}')`).join('; ')}; [System.Windows.Forms.Clipboard]::SetFileDropList($list)`;
  execFileSync(
    join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-WindowStyle',
      'Hidden',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    { windowsHide: true },
  );
  let composer = page.getByLabel('消息输入');
  await composer.press('Control+v');
  await expect(page.locator('.draft-file-card')).toHaveCount(4);
  expect((await snapshot(page)).messages.filter((m: any) => m.sender === 'user')).toHaveLength(0);
  await page.screenshot({ path: 'docs/verification/files-pending-dark.png' });
  for (const file of files) unlinkSync(file);
  const imported = (await snapshot(page)).attachments;
  expect(readFileSync(imported.find((a: any) => a.name === '文档.txt').path, 'utf8')).toBe(
    '原文件内容 preserved',
  );
  await page.getByRole('button', { name: '移除附件 汇报.pptx', exact: true }).click();
  await expect(page.locator('.draft-file-card')).toHaveCount(3);

  // Chromium native drag uses filesystem paths and exercises preload webUtils.getPathForFile.
  const dragged = join(root, '拖入 文件.txt');
  writeFileSync(dragged, 'drop file contents');
  const cdp = await page.context().newCDPSession(page);
  const box = (await composer.boundingBox())!;
  const dragData = { items: [], files: [dragged], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver'] as const)
    await cdp.send('Input.dispatchDragEvent', { type, x: box.x + 50, y: box.y + 10, data: dragData });
  await expect(page.getByText('松开鼠标，添加文件')).toBeVisible();
  await cdp.send('Input.dispatchDragEvent', { type: 'drop', x: box.x + 50, y: box.y + 10, data: dragData });
  await expect(page.locator('.draft-file-card')).toHaveCount(4);
  await expect(page.getByText('松开鼠标，添加文件')).toBeHidden();
  await cdp.detach();

  await app.evaluate(async ({ clipboard }) => {
    await clipboard.writeText('粘贴');
  });
  await composer.fill('前中后');
  await composer.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, 2));
  await composer.press('Control+v');
  await expect(composer).toHaveValue('前粘贴后');
  const png = readFileSync(resolve('src/renderer/public/icon.png')).toString('base64');
  await app.evaluate(async ({ clipboard, ClipboardItem }, png) => {
    await clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([Buffer.from(png, 'base64')], { type: 'image/png' }) }),
    ]);
  }, png);
  await composer.press('Control+v');
  await expect(page.locator('.draft-file-card')).toHaveCount(5);
  await expect(page.locator('.draft-file-image')).toBeVisible();
  await restoreClipboard(app);
  const beforeInvalid = (await snapshot(page)).attachments.length;
  const invalid = await page.evaluate(async (root) => {
    const results = [];
    for (const sources of [
      [{ name: 'valid.txt', data: btoa('valid') }, { path: root }],
      [{ name: 'bad.txt', data: 'AAE=' }],
      [{ name: 'big.txt', data: btoa('x'.repeat(1024 * 1024 + 1)) }],
      Array.from({ length: 11 }, () => ({ name: 'x.txt', data: '' })),
    ]) {
      try {
        await window.yispace.call('attachment.import', sources);
        results.push(false);
      } catch {
        results.push(true);
      }
    }
    return results;
  }, root);
  expect(invalid).toEqual([true, true, true, true]);
  expect((await snapshot(page)).attachments).toHaveLength(beforeInvalid);
  await page.evaluate(async () => {
    await window.yispace.call('provider.save', {
      name: '意心 Ai',
      baseUrl: 'https://yxai.chat',
      apiKey: 'fixture-local-only',
      models: [],
      defaultModel: '',
    });
    const { onboarded, sidebarWidth, composerHeight, ...settings } = (
      await window.yispace.call<any>('snapshot')
    ).settings;
    await window.yispace.call('settings.save', { ...settings, theme: 'light' });
  });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.screenshot({ path: 'docs/verification/files-pending-light.png' });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 620));
  expect(await page.locator('.composer').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeInViewport();
  await page.screenshot({ path: 'docs/verification/files-small-window.png' });
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.locator('.draft-file-card')).toHaveCount(0);
  await expect(page.locator('.attachment-view')).toHaveCount(5);
  const sent = (await snapshot(page)).messages.find((m: any) => m.sender === 'user');
  expect(sent.attachments).toHaveLength(5);
  await page.getByRole('button', { name: '成员与会话详情' }).click();
  await page.getByRole('button', { name: '归档此会话', exact: true }).click();
  await expect(page.locator('.sidebar-list .list-item').filter({ hasText: group.name })).toHaveCount(0);
  expect((await snapshot(page)).messages.find((m: any) => m.id === sent.id)).toBeTruthy();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820));

  // All eight collage layouts, including the ceiling for larger groups.
  await page.evaluate(
    async (ids) => {
      for (let count = 3; count <= 9; count++)
        await window.yispace.call('conversation.saveGroup', {
          name: `${count} 人群`,
          members: ids.slice(0, count - 1),
          leaderId: ids[0],
        });
    },
    agents.map((a) => a.id),
  );
  const expectedRows: Record<number, number[]> = {
    3: [1, 2],
    4: [2, 2],
    5: [2, 3],
    6: [3, 3],
    7: [1, 3, 3],
    8: [2, 3, 3],
    9: [3, 3, 3],
  };
  for (const [count, rows] of Object.entries(expectedRows)) {
    const avatar = page.locator(`.sidebar-list .conversation-avatar[data-count="${count}"]`);
    await expect(avatar).toHaveCount(1);
    expect(
      await avatar
        .locator('.conversation-avatar-row')
        .evaluateAll((els) => els.map((e) => e.children.length)),
    ).toEqual(rows);
    expect(
      await avatar.evaluate((el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  }
  await page.screenshot({ path: 'docs/verification/group-collages.png' });
  await page.getByRole('button', { name: '通讯录', exact: true }).click();
  const heights = await page
    .locator('.contact-list .list-item')
    .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(heights).toHaveLength(8);
  expect(heights.every((h) => h <= 64)).toBe(true);
  await page.screenshot({ path: 'docs/verification/contacts-compact.png' });
  await page.getByRole('button', { name: '设置菜单' }).click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  expect(await page.locator('.provider-form').evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe(
    '0px',
  );
  await page.getByRole('button', { name: '关闭面板' }).click();
  const direct = await page.evaluate((id) => window.yispace.call<any>('conversation.direct', id), agents[0].id);
  await page.getByRole('button', { name: '聊天', exact: true }).click();
  await page
    .locator('.sidebar-list .list-item')
    .filter({ has: page.locator('strong', { hasText: /^小意$/ }) })
    .click();
  await page.getByRole('button', { name: '成员与会话详情' }).click();
  await page.getByLabel('消息输入').click();
  await expect(page.locator('.members-panel')).toBeHidden();
  await page.getByRole('button', { name: '成员与会话详情' }).click();
  await page.getByRole('button', { name: '归档此会话', exact: true }).click();
  expect(
    await page.evaluate(async (id) => {
      try {
        await window.yispace.call('conversation.direct', id);
        return false;
      } catch {
        return true;
      }
    }, agents[0].id),
  ).toBe(true);
  await page.evaluate(() => window.yispace.call('app.quit')).catch(() => {});
  app = await launch();
  cleanup = app;
  page = await app.firstWindow();
  await expect(page.locator('.sidebar-list .list-item').filter({ hasText: group.name })).toHaveCount(0);
  await page.locator('.sidebar-list .list-item').filter({ hasText: '9 人群' }).click();
  await expect(page.locator('.queue-banner')).toHaveCount(0);
  await page.getByRole('button', { name: '搜索聊天记录', exact: true }).click();
  await page.getByLabel('搜索范围').selectOption('');
  await page.getByRole('textbox', { name: '搜索聊天记录', exact: true }).fill('前粘贴后');
  await expect(page.locator('.search-results article')).toHaveCount(0);
  await expect(page.getByLabel('搜索范围').locator(`option[value="${group.id}"]`)).toHaveCount(0);
  await page.getByRole('button', { name: '关闭面板' }).click();
  const reopened = await snapshot(page);
  expect(reopened.conversations.find((c: any) => c.id === group.id).archivedAt).toBeGreaterThan(0);
  expect(reopened.messages.find((m: any) => m.id === sent.id).attachments).toEqual(sent.attachments);
  await page.getByRole('button', { name: '设置菜单' }).click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '数据管理', exact: true }).click();
  await page.locator('.archive-data summary').click();
  await page.getByRole('checkbox', { name: `选择归档会话 ${group.name}` }).check();
  await page.getByRole('checkbox', { name: '选择归档会话 小意', exact: true }).check();
  await page.screenshot({ path: 'docs/verification/archive-restore.png' });
  await page.getByRole('button', { name: '恢复所选会话', exact: true }).click();
  await expect(page.getByText('暂无归档会话')).toBeVisible();
  await page.getByRole('button', { name: '关闭面板' }).click();
  await page.locator('.sidebar-list .list-item').filter({ hasText: group.name }).click();
  await expect(page.locator('.attachment-view')).toHaveCount(5);
  await expect(page.getByText('前粘贴后', { exact: true })).toBeVisible();
  expect((await snapshot(page)).conversations.find((c: any) => c.id === group.id).archivedAt).toBeUndefined();
  expect(
    (await snapshot(page)).conversations.find((c: any) => c.id === direct.id).archivedAt,
  ).toBeUndefined();
  expect((await snapshot(page)).conversations.filter((c: any) => c.kind === 'direct')).toHaveLength(1);
  expect(errors).toEqual([]);
  writeFileSync(
    `docs/verification/${packaged ? 'packaged-' : ''}conversation-files.json`,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        packaged: !!packaged,
        twoPersonGroup: true,
        separateAddRemove: true,
        drawerClickCollapse: true,
        memberCollages2to9: true,
        nativeExplorerClipboard: true,
        nativeDragPaths: true,
        clipboardTextAndImage: true,
        managedCopiesSurviveSourceDeletion: true,
        invalidBatchAtomicity: true,
        archiveRestartRestore: true,
        compactContacts: true,
        providerOuterBorderRemoved: true,
        modelRequests: 0,
      },
      null,
      2,
    ),
  );
});
