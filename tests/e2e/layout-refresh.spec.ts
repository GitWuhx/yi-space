import { launchTestElectron } from './launch-electron';
import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Store, addMessage, newTask } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';

const snapshot = (page: Page) => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
async function drag(page: Page, label: string, delta: number) {
  const handle = page.getByRole('separator', { name: label, exact: true });
  await handle.hover();
  const box = (await handle.boundingBox())!;
  const start = Number(await handle.getAttribute('aria-valuenow'));
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(50, box.height / 2));
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + delta, box.y + Math.min(50, box.height / 2), { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Number(await handle.getAttribute('aria-valuenow'))).not.toBe(start);
  return Number(await handle.getAttribute('aria-valuenow'));
}

test('attachment space, fixed command icons, scrollable tasks, saved pane widths and fresh archive sessions', async () => {
  test.setTimeout(100000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace layout refresh '));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  execFileSync('git', ['init', workspace], { windowsHide: true, stdio: 'ignore' });
  writeFileSync(join(workspace, 'note.txt'), 'layout fixture');
  const store = new Store(join(root, 'data'));
  store.mutate((s) => {
    s.settings.onboarded = true;
    s.agents.push({
      id: 'a',
      name: '布局伙伴',
      avatar: 'builtin:engineer',
      description: '',
      personality: '',
      model: 'gpt-6.1-sol',
      workspace,
      memoryEnabled: true,
      permissionMode: 'full',
      revision: 1,
      modelPending: false,
      deleted: false,
      createdAt: 1,
    });
    const c = {
      id: 'group',
      kind: 'group' as const,
      name: '布局测试',
      avatar: '',
      members: ['a'],
      leaderId: 'a',
      createdAt: 1,
      updatedAt: 1,
      readSeq: 0,
      pinnedAt: 10,
      announcement: '保留群资料',
    };
    s.conversations.push(c, { ...c, id: 'direct', kind: 'direct', name: '布局伙伴', pinnedAt: undefined });
    const message = addMessage(s, {
      conversationId: c.id,
      sender: 'user',
      senderId: 'user',
      senderName: '我',
      avatar: '',
      kind: 'text',
      text: '旧对话记录',
      attachments: [],
      mentions: [],
    });
    const task = newTask(s, c, message, 'a');
    task.goal = '这是需要保持紧凑并允许滚动查看的长任务说明。'.repeat(80);
    task.status = 'completed';
    s.runs.push({
      id: 'run',
      conversationId: c.id,
      agentId: 'a',
      status: 'completed',
      model: 'fixture',
      workspace,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      activeTools: [],
    });
    s.traces.push({
      id: 'trace',
      runId: 'run',
      at: Date.now(),
      afterMessageSeq: message.seq,
      kind: 'tool',
      title: 'commandExecution',
      detail: 'line 1\nline 2\nline 3\nline 4',
      status: 'completed',
      toolInfo: {
        kind: 'command',
        command: 'Get-Content ' + 'long-path/'.repeat(80) + 'file.ts',
        exitCode: 0,
      },
    });
    s.terminals.push({
      id: 'terminal',
      name: '布局终端',
      engine: 'codex',
      workspace,
      extraArgs: '--version',
      createdAt: 1,
      updatedAt: 1,
    });
    s.repositories.push({ id: 'repo', name: '布局仓库', path: workspace, createdAt: 1 });
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const packaged = process.env.YISPACE_TEST_EXECUTABLE;
  const launch = () =>
    launchTestElectron(
      packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
    );
  let app = await launch();
  const errors: string[] = [];
  try {
    let page = await app.firstWindow();
    page.on('pageerror', (e) => errors.push(e.message));
    await app.evaluate(({ BrowserWindow, dialog }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1200, height: 800 });
      dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as any;
    });
    await page.locator('[data-conversation-id="group"]').click();
    const icon = page.locator('.chat-tool summary > svg');
    await expect(icon).toBeVisible();
    expect((await icon.boundingBox())!.width).toBe(15);
    expect((await icon.boundingBox())!.height).toBe(15);
    await expect(page.getByRole('button', { name: '复制工具输出' })).toBeVisible();
    await expect(page.getByRole('button', { name: '复制输入内容' })).toHaveCount(0);
    await expect(page.getByText('Enter 发送', { exact: false })).toHaveCount(0);
    const toggle = page.locator('.composer-tools .publish-task-toggle');
    await expect(toggle).toBeVisible();
    expect((await toggle.boundingBox())!.x).toBeGreaterThan(
      (await page.getByRole('button', { name: '@成员', exact: true }).boundingBox())!.x,
    );
    const textarea = page.locator('.composer > textarea');
    const before = (await textarea.boundingBox())!.height;
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as any;
    }, resolve('assets/icon.png'));
    await page.getByRole('button', { name: '添加图片或文件' }).click();
    await expect(page.locator('.draft-file-image')).toBeVisible();
    expect((await textarea.boundingBox())!.height).toBeGreaterThanOrEqual(before - 1);
    expect(await page.locator('.draft-files').evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(
      true,
    );
    await textarea.fill('添加图片后，输入区保持原来的高度。');
    await page.screenshot({ path: 'docs/verification/composer-layout-0.1.26.png' });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 940, height: 620 }),
    );
    await page.evaluate(async () => {
      const { settings: s } = await window.yispace.call<Snapshot>('snapshot');
      await window.yispace.call('settings.save', {
        workspaceRoot: s.workspaceRoot,
        concurrency: s.concurrency,
        theme: 'light',
        fontSize: s.fontSize,
      });
    });
    expect((await textarea.boundingBox())!.height).toBeGreaterThanOrEqual(before - 1);
    expect(
      await page.locator('.composer').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
    ).toBe(true);
    expect((await icon.boundingBox())!.width).toBe(15);
    await page.screenshot({ path: 'docs/verification/composer-layout-small-0.1.26.png' });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1200, height: 800 }),
    );
    await page.getByRole('button', { name: '成员与会话详情' }).click();
    await expect(page.locator('#conversation-members')).toBeVisible();
    const members = await drag(page, '调整会话详情宽度', -35);
    await textarea.click();
    await expect(page.locator('#conversation-members')).toBeHidden();
    await page.getByRole('button', { name: '任务', exact: true }).click();
    const card = page.locator('.task-card');
    expect((await card.boundingBox())!.height).toBeLessThanOrEqual(260);
    expect(await card.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const terminalList = await drag(page, '调整终端列表宽度', 40);
    await page.getByRole('button', { name: /布局终端/ }).click();
    await expect(page.locator('.terminal-tree')).toBeVisible();
    await expect(page.locator('.xterm-host')).toBeVisible({ timeout: 15000 });
    const terminalTree = await drag(page, '调整工作区文件宽度', -25);
    expect(
      await page
        .locator('.terminal-tree')
        .evaluate((el) => Math.abs(el.getBoundingClientRect().right - innerWidth) < 2),
    ).toBe(true);
    await page.screenshot({ path: 'docs/verification/resizable-terminal-0.1.26.png' });
    await page.getByRole('button', { name: 'Git', exact: true }).click();
    const gitList = await drag(page, '调整仓库列表宽度', 25);
    await page.getByRole('button', { name: /布局仓库/ }).click();
    await expect(page.locator('.git-change-list')).toBeVisible();
    const gitChanges = await drag(page, '调整 Git 文件列表宽度', -35);
    await page.getByRole('button', { name: '连接', exact: true }).click();
    const connectionsList = await drag(page, '调整连接列表宽度', 30);
    const widths = { members, terminalList, terminalTree, gitList, gitChanges, connectionsList };
    await expect.poll(async () => (await snapshot(page)).settings.panelWidths).toEqual(widths);
    await page.getByRole('button', { name: '聊天', exact: true }).click();
    await page.locator('[data-conversation-id="group"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '归档并开启新会话', exact: true }).click();
    await expect(page.getByText('旧对话记录', { exact: true })).toHaveCount(0);
    const fresh = (await snapshot(page)).conversations.find((c) => c.kind === 'group' && !c.archivedAt)!;
    await expect(page.locator(`[data-conversation-id="${fresh.id}"]`)).toHaveClass(/selected/);
    expect(fresh.id).not.toBe('group');
    expect(fresh.announcement).toBe('保留群资料');
    const direct = await page.evaluate(async () => {
      const fresh = await window.yispace.call<any>('conversation.archiveAndNew', 'direct');
      const opened = await window.yispace.call<any>('conversation.direct', 'a');
      return { fresh: fresh.id, opened: opened.id };
    });
    expect(direct.fresh).toBe(direct.opened);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await expect(page.getByRole('button', { name: '聊天', exact: true })).toBeVisible();
    expect((await snapshot(page)).settings.panelWidths).toEqual(widths);
    expect((await snapshot(page)).conversations.find((c) => c.id === 'group')?.archivedAt).toBeTruthy();
    expect((await snapshot(page)).provider.defaultModel).toBe('gpt-6.2-sol');
    expect(errors).toEqual([]);
    writeFileSync(
      'docs/verification/layout-refresh-0.1.26.json',
      JSON.stringify(
        {
          widths,
          packaged: !!packaged,
          fixedCommandIcon: true,
          attachmentKeepsTextareaHeight: true,
          freshConversationIsolated: true,
          errors,
        },
        null,
        2,
      ),
    );
  } finally {
    await app.close().catch(() => {});
  }
});
