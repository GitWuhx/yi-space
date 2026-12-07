import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Store } from '../../src/main/store';
import { seedPresetAgents } from '../../src/main/preset-agents';

test('local and web links show addresses and support file actions and Ctrl-click', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace links '));
  const files = join(root, '示例 文件');
  mkdirSync(files);
  const file = join(files, '测试结果.txt');
  const percentFile = join(files, 'with%20literal.txt');
  const codeFile = join(files, 'fixture.ps1');
  writeFileSync(file, 'fictional demo');
  writeFileSync(percentFile, 'literal percent filename');
  writeFileSync(codeFile, '# must not execute');
  const missing = join(files, 'missing.txt');
  const href = file.replaceAll('\\', '/');
  const data = join(root, 'data');
  const store = new Store(data);
  seedPresetAgents(store);
  store.mutate((s) => {
    s.settings.onboarded = true;
    const agent = s.agents[0];
    s.conversations.push({
      id: 'links',
      kind: 'direct',
      name: '链接测试',
      avatar: agent.avatar,
      members: [agent.id],
      leaderId: agent.id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      readSeq: 0,
    });
    s.messages.push({
      id: 'link-message',
      conversationId: 'links',
      seq: 1,
      sender: 'agent',
      senderId: agent.id,
      senderName: agent.name,
      avatar: agent.avatar,
      createdAt: Date.now(),
      kind: 'text',
      attachments: [],
      mentions: [],
      text: `已生成：[测试结果](<${href}>)\n\n[文件 URI](${pathToFileURL(file).href}) · [代码引用](</${href}:12:3>) · [特殊名称](${pathToFileURL(percentFile).href})\n\n[网页示例](https://example.com/demo?q=1#section) · [缺失文件](<${missing.replaceAll('\\', '/')}>) · [脚本文件](${pathToFileURL(codeFile).href})\n\n[无效协议](javascript:alert%281%29)`,
    });
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const packaged = process.env.YISPACE_TEST_EXECUTABLE;
  const app = await launchTestElectron(
    packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
  );
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await app.evaluate(({ shell, clipboard, BrowserWindow }) => {
      (globalThis as any).linkActions = [];
      shell.openPath = async (path) => {
        (globalThis as any).linkActions.push({ action: 'open', path });
        return '';
      };
      shell.showItemInFolder = (path) => {
        (globalThis as any).linkActions.push({ action: 'reveal', path });
      };
      shell.openExternal = async (path) => {
        (globalThis as any).linkActions.push({ action: 'web', path });
      };
      clipboard.writeText = async (value) => {
        (globalThis as any).linkCopy = value;
      };
      BrowserWindow.getAllWindows()[0].setSize(1000, 700);
    });
    await page.locator('.sidebar-list .list-item').filter({ hasText: '链接测试' }).click();
    const link = page.getByRole('link', { name: '测试结果', exact: true });
    const menu = page.getByRole('dialog', { name: '文件链接', exact: true });
    const actions = () => app.evaluate(() => (globalThis as any).linkActions);
    await link.click();
    await expect(menu).toBeVisible();
    await expect(menu.getByLabel('完整路径')).toHaveText(file);
    expect(await actions()).toEqual([]);
    await menu.getByRole('button', { name: '复制路径' }).click();
    expect(await app.evaluate(() => (globalThis as any).linkCopy)).toBe(file);
    await menu.getByRole('button', { name: '打开文件', exact: true }).click();
    await expect(menu).toHaveCount(0);
    expect((await actions()).at(-1)).toEqual({ action: 'open', path: file });
    await link.click();
    await menu.getByRole('button', { name: '打开所在文件夹' }).click();
    expect((await actions()).at(-1)).toEqual({ action: 'reveal', path: file });
    for (const name of ['测试结果', '文件 URI', '代码引用', '特殊名称']) {
      await page.getByRole('link', { name, exact: true }).click({ modifiers: ['Control'] });
      expect((await actions()).at(-1)).toEqual({
        action: 'open',
        path: name === '特殊名称' ? percentFile : file,
      });
      await expect(menu).toHaveCount(0);
    }
    const web = page.getByRole('link', { name: '网页示例' });
    await web.click();
    const webMenu = page.getByRole('dialog', { name: '网页链接' });
    await expect(webMenu.getByLabel('完整网址')).toHaveText('https://example.com/demo?q=1#section');
    await webMenu.getByRole('button', { name: '打开网页' }).click();
    await web.click({ modifiers: ['Control'] });
    expect((await actions()).at(-1)).toEqual({ action: 'web', path: 'https://example.com/demo?q=1#section' });
    await page.getByRole('link', { name: '缺失文件' }).click({ modifiers: ['Control'] });
    await expect(menu.getByRole('alert')).toContainText('不存在');
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await page.getByRole('link', { name: '脚本文件' }).click({ modifiers: ['Control'] });
    expect((await actions()).at(-1)).toEqual({ action: 'reveal', path: codeFile });
    await expect(menu.getByRole('alert')).toContainText('已定位文件');
    await page.getByLabel('消息输入').click();
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole('link', { name: '无效协议' })).toHaveCount(0);
    for (const method of ['fileLink.open', 'fileLink.reveal']) {
      expect(
        await page.evaluate(
          async (method) =>
            window.yispace.call(method, 'https://example.com').then(
              () => false,
              () => true,
            ),
          method,
        ),
      ).toBe(true);
    }
    for (const theme of ['dark', 'light']) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      await link.click();
      await expect(menu).toBeVisible();
      const box = (await menu.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(34);
      expect(box.x + box.width).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));
      expect(box.y + box.height).toBeLessThanOrEqual(await page.evaluate(() => innerHeight));
      await page.screenshot({ path: `docs/verification/message-links-${theme}.png`, animations: 'disabled' });
      await page.keyboard.press('Escape');
    }
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
