import { launchTestElectron } from './launch-electron';
import { test, expect, type Locator } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { addMessage, Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';

test('publishes once, reorders lists, rewinds into the composer and offers native terminal recovery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-chat-editing-'));
  const data = join(root, 'data');
  const store = new Store(data);
  store.mutate((state) => {
    state.settings.onboarded = true;
    for (const id of ['alpha', 'beta']) {
      state.conversations.push({
        id,
        name: id,
        kind: 'group',
        avatar: '',
        members: [],
        leaderId: '',
        createdAt: 1,
        updatedAt: 1,
        readSeq: 0,
      });
      state.terminals.push({ id, name: id, engine: 'codex', workspace: root, createdAt: 1, updatedAt: 1 });
    }
    for (const text of ['保留此条', '放回输入框'])
      addMessage(state, {
        conversationId: 'alpha',
        sender: 'user',
        senderId: 'user',
        senderName: '我',
        text,
        avatar: '',
        kind: 'text',
        attachments: [],
        mentions: [],
      });
  });
  store.close();
  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(
    bootstrap,
    `const {app}=require('electron');app.setPath('userData',${JSON.stringify(join(root, 'profile'))});app.setAsDefaultProtocolClient=()=>false;require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = { ...process.env, YISPACE_DATA_DIR: data };
  delete (env as NodeJS.ProcessEnv).ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [bootstrap], env });
  try {
    const page = await app.firstWindow();
    await page.bringToFront();
    async function drag(source: Locator, target: Locator, beforeRelease?: () => Promise<void>) {
      await expect(source).toBeVisible();
      await expect(target).toBeVisible();
      const start = (await source.boundingBox())!;
      const end = (await target.boundingBox())!;
      await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
      await page.mouse.down();
      await page.mouse.move(start.x + start.width / 2 + 8, start.y + start.height / 2, { steps: 4 });
      await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 });
      await page.mouse.move(end.x + end.width / 2 + 2, end.y + end.height / 2);
      await beforeRelease?.();
      await page.mouse.up();
    }
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    const alpha = page.locator('[data-conversation-id="alpha"]');
    const beta = page.locator('[data-conversation-id="beta"]');
    const preview = page.locator('.conversation-drop-preview');
    const checkPreview = async () => {
      await expect(preview).toHaveText('alpha');
      await expect(preview).toBeVisible();
      await expect.poll(() => beta.evaluate((row) => getComputedStyle(row).transform)).not.toBe('none');
      expect((await snapshot()).conversations.every((chat) => chat.listOrder === undefined)).toBe(true);
    };
    await drag(alpha, beta, async () => {
      await checkPreview();
      await page.keyboard.press('Escape');
    });
    await expect(preview).toHaveCount(0);
    expect((await snapshot()).conversations.every((chat) => chat.listOrder === undefined)).toBe(true);
    await drag(alpha, beta, checkPreview);
    await expect(preview).toHaveCount(0);
    await expect(page.locator('[data-conversation-id]').first()).toHaveAttribute(
      'data-conversation-id',
      'beta',
    );
    await alpha.locator('.conversation-open').click();
    await page.getByRole('button', { name: '成员与会话详情' }).click();
    await page.getByRole('button', { name: /群公告/ }).click();
    await page.getByLabel('群公告', { exact: true }).fill('未完成草稿');
    await page.getByLabel('群公告', { exact: true }).blur();
    await page.waitForTimeout(800);
    expect((await snapshot()).messages).toHaveLength(2);
    await page.getByLabel('群公告', { exact: true }).fill('最终公告');
    await page.getByRole('button', { name: '发布公告' }).click();
    await expect.poll(async () => (await snapshot()).messages.length).toBe(3);
    await page.getByRole('button', { name: '成员与会话详情' }).click();
    const rewind = page.getByRole('button', { name: '撤回到此' }).last();
    await expect(rewind).toHaveClass(/icon-button/);
    await expect(rewind).toHaveAttribute('title', '撤回到此');
    const quoteButton = page.getByRole('button', { name: '引用消息' }).last();
    const size = (button: Locator) =>
      button.evaluate((element) => [
        element.getBoundingClientRect().width,
        element.getBoundingClientRect().height,
      ]);
    expect(await size(rewind)).toEqual(await size(quoteButton));
    const lastAction = page.locator('.message.mine .message-actions').last().getByRole('button').last();
    await expect(lastAction).toHaveAccessibleName('复制消息');
    const copyBounds = (await lastAction.boundingBox())!;
    const quoteBounds = (await quoteButton.boundingBox())!;
    expect(copyBounds.x).toBeGreaterThanOrEqual(quoteBounds.x + quoteBounds.width);
    await rewind.click();
    const dialog = page.getByRole('dialog', { name: '撤回到此' });
    const panelBounds = (await dialog.boundingBox())!;
    const textBounds = (await dialog.locator('p').first().boundingBox())!;
    const actionBounds = (await dialog.getByRole('button', { name: '确认撤回' }).boundingBox())!;
    expect(textBounds.x - panelBounds.x).toBeGreaterThanOrEqual(20);
    expect(panelBounds.x + panelBounds.width - actionBounds.x - actionBounds.width).toBeGreaterThanOrEqual(20);
    expect(panelBounds.y + panelBounds.height - actionBounds.y - actionBounds.height).toBeGreaterThanOrEqual(20);
    await page.getByRole('button', { name: '取消', exact: true }).click();
    expect((await snapshot()).messages).toHaveLength(3);
    await page.getByRole('button', { name: '切换 Markdown 展示' }).click();
    await rewind.click();
    await page.getByRole('button', { name: '确认撤回' }).click();
    await expect(page.getByLabel('消息输入')).toHaveValue('放回输入框');
    expect((await snapshot()).messages.map((message) => message.text)).toEqual(['保留此条']);
    const agent = (await snapshot()).agents.find((entry) => !entry.deleted)!;
    const group = await page.evaluate((agentId) => window.yispace.call<{ id: string }>('conversation.saveGroup', {
      name: '设计讨论', members: [agentId], leaderId: agentId,
    }), agent.id);
    let source = page.locator(`[data-conversation-id="${group.id}"]`);
    for (const index of [1, 2]) {
      await source.click({ button: 'right' });
      await page.getByRole('menuitem', { name: '复制为新会话' }).click();
      source = page.locator('[data-conversation-id]').filter({ hasText: `设计讨论（复制${index}）` });
      await expect(source).toBeVisible();
      const state = await snapshot();
      const copy = state.conversations.find((chat) => chat.name === `设计讨论（复制${index}）`)!;
      expect(copy).toMatchObject({ members: [agent.id], leaderId: agent.id });
      expect(state.messages.filter((message) => message.conversationId === copy.id)).toHaveLength(0);
    }
    expect((await snapshot()).conversations.find((chat) => chat.id === group.id)?.archivedAt).toBeUndefined();
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const projectGroup = page.locator('.project-toggle').first();
    if(await projectGroup.getAttribute('aria-expanded')==='false')await projectGroup.click();
    const terminals = page.locator('.terminal-page .workbench-item');
    await drag(terminals.first(), terminals.last());
    await expect(terminals.first()).toContainText('beta');
    const projectName = await projectGroup.locator('strong').innerText();
    const otherName = '第二个项目';
    await page.evaluate((project) => window.yispace.call('terminal.project.create', project), {
      name: otherName, workspace: mkdtempSync(join(root, 'project-')),
    });
    const slots = page.locator('.project-drag-slot');
    const sourceHeading = page.locator('.project-heading').filter({ hasText: projectName });
    const targetHeading = page.locator('.project-heading').filter({ hasText: otherName });
    const projectPreview = page.locator('.project-drop-preview');
    const sourceHeight = (await slots.filter({ has: sourceHeading }).boundingBox())!.height;
    const checkProjectPreview = async () => {
      await expect(projectPreview).toBeVisible();
      await expect(projectPreview).toHaveText(projectName);
      await expect(projectPreview.locator('span')).toHaveCSS('border-top-style', 'dashed');
      expect((await projectPreview.boundingBox())!.height).toBeCloseTo(sourceHeight, 0);
    };
    await drag(sourceHeading, targetHeading, async () => {
      await checkProjectPreview();
      await page.keyboard.press('Escape');
    });
    await expect(projectPreview).toHaveCount(0);
    await expect(slots.first().locator('.project-heading')).toContainText(projectName);
    await drag(sourceHeading, targetHeading, checkProjectPreview);
    await expect(slots.last().locator('.project-heading')).toContainText(projectName);
    await expect(slots.last().locator('.project-session').first()).toContainText('beta');
    await drag(sourceHeading, targetHeading, checkProjectPreview);
    await expect(slots.first().locator('.project-heading')).toContainText(projectName);
    await expect(projectPreview).toHaveCount(0);
    await page.getByRole('button', { name: '在' + projectName + '中新增' }).click();
    await expect(page.getByRole('menu', { name: '项目会话' }).getByRole('group', { name: '桌面端' })).toBeVisible();
  } finally {
    await app.close();
  }
});
