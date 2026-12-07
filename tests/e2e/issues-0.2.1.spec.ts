import { launchTestElectron } from './launch-electron';
import { createProject, projectChoice } from './terminal-project-helpers';
import { test, expect } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, delimiter } from 'node:path';
import { Store, addMessage } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';
import { version } from '../../package.json';

test('terminal recovery and reveal, archived deletion, and GitHub feedback work in an isolated app', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace issues 0.2.1 '));
  const workspace = join(root, '示例 项目');
  const bin = join(root, 'bin');
  const data = join(root, 'data');
  mkdirSync(workspace);
  mkdirSync(bin);
  const file = join(workspace, '说明.txt');
  writeFileSync(file, '测试文件');
  writeFileSync(join(bin, 'codex.cmd'), '@echo off\r\necho CODEX_ISSUE_FIXTURE %*\r\n');
  const store = new Store(data);
  store.mutate((s) => {
    s.settings.onboarded = true;
    for (const [id, name, archived] of [
      ['archive-a', '示例归档 A', true],
      ['archive-b', '示例归档 B', true],
      ['keep', '保留会话', false],
    ] as const) {
      s.conversations.push({
        id,
        name,
        kind: 'group',
        avatar: '',
        members: [],
        leaderId: '',
        createdAt: 1,
        updatedAt: 1,
        readSeq: 0,
        archivedAt: archived ? 1 : undefined,
      });
      addMessage(s, {
        conversationId: id,
        sender: 'user',
        senderId: 'user',
        senderName: '我',
        avatar: '',
        text: `示例 ${id}`,
        kind: 'text',
        attachments: [],
        mentions: [],
      });
    }
  });
  store.close();
  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(
    bootstrap,
    `const {app,shell,clipboard}=require('electron'); app.setAsDefaultProtocolClient=()=>false; app.getVersion=()=>${JSON.stringify(version)};
global.fixture={}; shell.openExternal=async url=>{global.fixture.external=url;}; shell.openPath=async path=>{global.fixture.folder=path;return '';}; shell.showItemInFolder=path=>{global.fixture.reveal=path;}; clipboard.writeText=text=>{global.fixture.clipboard=text;};
require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => key.toUpperCase() !== 'PATH' && key !== 'ELECTRON_RUN_AS_NODE',
    ),
  ) as Record<string, string>;
  env.Path = bin + delimiter + (process.env.Path || process.env.PATH || '');
  env.YISPACE_DATA_DIR = data;
  const app = await launchTestElectron({ args: [bootstrap], env });
  try {
    const page = await app.firstWindow();
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1100, height: 800 }),
    );
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await createProject(page, '恢复示例', workspace);
    await projectChoice(page, '恢复示例', '从终端恢复');
    await page.getByLabel('恢复会话 ID').fill('invalid-session');
    await page.getByRole('button', { name: '恢复并打开' }).click();
    await expect(page.getByRole('alert')).toContainText('会话 ID 格式无效');
    const sessionId = '01900000-0000-7000-8000-000000000001';
    await page.getByLabel('恢复会话 ID').fill(sessionId);
    await mkdirSync('.local/issues-0.2.1', { recursive: true });
    await page
      .getByRole('dialog', { name: '恢复 Codex 会话 · 恢复示例' })
      .screenshot({ path: '.local/issues-0.2.1/terminal-new.png' });
    await page.getByRole('button', { name: '恢复并打开' }).click();
    await expect
      .poll(async () => (await snapshot()).terminalProcesses[0]?.command)
      .toBe(`codex resume ${sessionId} --yolo --no-daemon`);
    const terminalId = (await snapshot()).terminals[0].id;
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(
              (id) => window.yispace.call<{ data: string }>('terminal.buffer', id),
              terminalId,
            )
          ).data,
      )
      .toContain('CODEX_ISSUE_FIXTURE');
    await page.locator('.tree-entry').filter({ hasText: '说明.txt' }).click({ button: 'right' });
    await expect(page.getByRole('menu', { name: '工作区文件菜单' })).toBeVisible();
    await page.screenshot({ path: '.local/issues-0.2.1/terminal-menu.png' });
    await page.getByRole('menuitem', { name: '打开所在文件夹' }).click();
    await expect.poll(() => app.evaluate(() => (globalThis as any).fixture.reveal)).toBe(file);
    await page.locator('.tree-entry').filter({ hasText: '说明.txt' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '复制路径' }).click();
    await expect.poll(() => app.evaluate(() => (globalThis as any).fixture.clipboard)).toBe(file);
    await page.getByRole('button', { name: '打开工作区文件夹' }).click();
    await expect.poll(() => app.evaluate(() => (globalThis as any).fixture.folder)).toBe(workspace);
    await page.evaluate((id) => window.yispace.call('terminal.stop', id), terminalId);

    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '问题与反馈', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    await expect(settings.getByRole('heading', { name: '问题与反馈' })).toBeVisible();
    await settings.getByRole('button', { name: '提交反馈', exact: true }).click();
    const feedback = new URL(await app.evaluate(() => (globalThis as any).fixture.external));
    expect(feedback.origin + feedback.pathname).toBe('https://github.com/ccnetcore/yi-space/issues/new');
    expect(feedback.searchParams.get('body')).toContain(`YiSpace ${version}`);
    await settings.getByRole('button', { name: '查看反馈与回复' }).click();
    expect(await app.evaluate(() => (globalThis as any).fixture.external)).toBe(
      'https://github.com/ccnetcore/yi-space/issues',
    );
    await settings.screenshot({ path: '.local/issues-0.2.1/feedback.png' });
    await settings.getByRole('button', { name: '数据管理', exact: true }).click();
    await settings.locator('.archive-data summary').click();
    await settings.getByLabel('选择归档会话 示例归档 A').check();
    await settings.getByLabel('选择归档会话 示例归档 B').check();
    await settings.getByRole('button', { name: '删除所选会话' }).click();
    const confirm = page.getByRole('dialog', { name: '删除归档会话？' });
    await expect(confirm).toContainText('这 2 个会话');
    await confirm.getByRole('button', { name: '取消', exact: true }).click();
    expect((await snapshot()).conversations).toHaveLength(3);
    await settings.getByRole('button', { name: '删除所选会话' }).click();
    await page.screenshot({ path: '.local/issues-0.2.1/archive-delete.png' });
    await confirm.getByRole('button', { name: '确认删除', exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(settings.getByText('已删除 2 个归档会话')).toBeVisible();
    expect((await snapshot()).conversations.map((c) => c.id)).toEqual(['keep']);
    expect((await snapshot()).messages.map((m) => m.conversationId)).toEqual(['keep']);
    expect(existsSync(file)).toBe(true);
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 940, height: 620 }),
    );
    await settings.getByRole('button', { name: '问题与反馈', exact: true }).click();
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
    });
    await settings.getByRole('button', { name: '提交反馈', exact: true }).scrollIntoViewIfNeeded();
    await settings.screenshot({
      path: '.local/issues-0.2.1/feedback-small-light.png',
      animations: 'disabled',
    });
    expect(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally {
    await app.close();
  }
  const reopened = new Store(data);
  try {
    expect(reopened.state.conversations.map((c) => c.id)).toEqual(['keep']);
    expect(reopened.state.terminals[0].sessionId).toBe('01900000-0000-7000-8000-000000000001');
  } finally {
    reopened.close();
  }
});
