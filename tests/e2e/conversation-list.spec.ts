import { launchTestElectron } from './launch-electron';
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { Store, addMessage } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';

const packaged = process.env.YISPACE_TEST_EXECUTABLE;
const evidence = packaged ? 'packaged-conversation-list' : 'conversation-list';
const snapshot = (page: Page) => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
const row = (page: Page, id: string) => page.locator(`.conversation-list [data-conversation-id="${id}"]`);
async function launch(root: string) {
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  return launchTestElectron(
    packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
  );
}
async function quit(app: ElectronApplication) {
  const page = await app.firstWindow();
  await page.evaluate(() => window.yispace.call('app.quit')).catch(() => {});
  await app.close().catch(() => {});
}
async function menuAction(page: Page, id: string, name: string) {
  await row(page, id).click({ button: 'right' });
  await page.getByRole('menuitem', { name, exact: true }).click();
}
function seed(root: string) {
  const store = new Store(root);
  store.mutate((s) => {
    s.settings.onboarded = true;
    const names = ['小意', '产品讨论组', '周末灵感', '项目协作', '设计伙伴', '资料整理', '写作助手'];
    names.forEach((name, i) => {
      s.agents.push({
        id: `a${i}`,
        name,
        avatar: ['🌱', '🍊', '🦉', '🌲', '🎨', '📚', '✍️'][i],
        description: '',
        personality: '',
        model: '',
        workspace: join(root, 'workspaces', `a${i}`),
        memoryEnabled: true,
        revision: 1,
        modelPending: true,
        deleted: false,
        createdAt: Date.now(),
      });
      s.conversations.push({
        id: `c${i}`,
        kind: [1, 3].includes(i) ? 'group' : 'direct',
        name,
        avatar: [1, 3].includes(i) ? '' : s.agents[i].avatar,
        members: [1, 3].includes(i) ? ['a0', `a${i}`] : [`a${i}`],
        leaderId: `a${i}`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        readSeq: 0,
      });
      for (let n = 0; n < [2, 1, 0, 4, 1, 102, 0][i]; n++)
        addMessage(s, {
          conversationId: `c${i}`,
          sender: 'agent',
          senderId: `a${i}`,
          senderName: name,
          avatar: s.agents[i].avatar,
          text: n % 2 ? '已整理完成，随时可以继续讨论。' : '新的想法已准备好，等你来看。',
          kind: 'text',
          attachments: [],
          mentions: [],
        });
      s.conversations[i].updatedAt = Date.now() + i * 1000;
    });
  });
  store.close();
}

test('direct deletion confirms the target and permanently removes its messages', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 删除聊天 '));
  seed(root);
  const app = await launch(root);
  try {
    const page = await app.firstWindow();
    await row(page, 'c0').locator('.conversation-open').click();
    await menuAction(page, 'c1', '直接删除');
    const dialog = page.getByRole('dialog', { name: '直接删除会话？' });
    await expect(dialog).toContainText('产品讨论组');
    await expect(dialog).toContainText('删除后不可恢复');
    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(row(page, 'c1')).toBeVisible();
    await menuAction(page, 'c1', '直接删除');
    await dialog.getByRole('button', { name: '确认删除' }).click();
    await expect(row(page, 'c1')).toHaveCount(0);
    await expect(row(page, 'c0')).toHaveClass(/selected/);
    const saved = await snapshot(page);
    expect(saved.conversations.some(c => c.id === 'c1')).toBe(false);
    expect(saved.messages.some(m => m.conversationId === 'c1')).toBe(false);
    expect(saved.agents.some(a => a.id === 'a1')).toBe(true);
  } finally {
    await quit(app);
  }
});

test('context menus, pin limit, folding, mute badges, archive and persistent preferences', async () => {
  test.setTimeout(120000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 会话列表 '));
  seed(root);
  let app = await launch(root);
  let page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await expect(page.locator('.conversation-list .list-item')).toHaveCount(7);
    await expect(row(page, 'c5').locator('.unread')).toHaveText('99+');
    await expect(page.locator('.rail .unread')).toHaveText('99+');
    await row(page, 'c0').click({ button: 'right' });
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByRole('menuitem').last()).toHaveText('直接删除');
    await expect(row(page, 'c0').locator('.unread')).toHaveText('2');
    expect((await snapshot(page)).conversations[0].readSeq).toBe(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await menuAction(page, 'c1', '消息免打扰');
    await expect(row(page, 'c1').locator('.unread-dot')).toBeVisible();
    await expect(row(page, 'c1').getByLabel('已免打扰', { exact: true })).toBeVisible();
    expect((await snapshot(page)).conversations[1].muted).toBe(true);
    for (let i = 0; i < 5; i++) {
      await menuAction(page, `c${i}`, '置顶会话');
      await expect(page.locator('.pinned-conversations .list-item')).toHaveCount(i + 1);
      await expect(page.locator('.pinned-toggle')).toHaveCount(i < 3 ? 0 : 1);
    }
    await menuAction(page, 'c5', '置顶会话');
    await expect(page.getByRole('alert')).toContainText('最多置顶 5 个会话');
    expect((await snapshot(page)).conversations.filter((c) => c.pinnedAt)).toHaveLength(5);
    // The limit is also enforced on the IPC endpoint, independently of menu state.
    expect(
      await page.evaluate(async () => {
        try {
          await window.yispace.call('conversation.pin', { id: 'c6', pinned: true });
          return '';
        } catch (e) {
          return String(e);
        }
      }),
    ).toContain('最多置顶 5 个');
    await page.getByRole('button', { name: '关闭提示' }).click();
    await row(page, 'c6').click();
    await row(page, 'c1').click({ button: 'right' });
    await page.screenshot({ path: `docs/verification/${evidence}-dark.png`, animations: 'disabled' });
    await page.locator('.chat-header').click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.locator('.pinned-toggle').click();
    await expect(page.locator('.pinned-conversations .list-item')).toHaveCount(0);
    await expect(page.locator('.pinned-toggle .unread')).toHaveText('7');
    await page.getByLabel('搜索会话或联系人').fill('周末');
    await expect(row(page, 'c2')).toBeVisible();
    await expect(page.locator('.pinned-toggle')).toHaveCount(0);
    await page.getByLabel('搜索会话或联系人').fill('');
    await expect(page.locator('.pinned-conversations .list-item')).toHaveCount(0);
    await page.screenshot({ path: `docs/verification/${evidence}-collapsed.png` });
    await row(page, 'c5').click();
    await expect(row(page, 'c5').locator('.unread')).toHaveCount(0);
    await expect(page.locator('.rail .unread')).toHaveText('7');
    await page.locator('.pinned-toggle').click();
    await menuAction(page, 'c0', '归档会话');
    await expect(row(page, 'c0')).toHaveCount(0);
    expect((await snapshot(page)).conversations[0]).toMatchObject({ archivedAt: expect.any(Number) });
    expect((await snapshot(page)).conversations[0].pinnedAt).toBeUndefined();
    await menuAction(page, 'c5', '置顶会话');
    await expect(page.locator('.pinned-conversations .list-item')).toHaveCount(5);
    await menuAction(page, 'c5', '取消置顶');
    await expect(page.locator('.pinned-conversations .list-item')).toHaveCount(4);
    // A keyboard context menu has the same actions and navigates without selecting the chat.
    await row(page, 'c1').locator('.conversation-open').focus();
    await page.keyboard.press('Shift+F10');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: '允许消息提醒' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(row(page, 'c1').locator('.unread')).toHaveText('1');
    await menuAction(page, 'c1', '消息免打扰');
    // Light theme, minimum window and bottom-edge menu clamping.
    await page.evaluate(async () => {
      const s = (await window.yispace.call<Snapshot>('snapshot')).settings;
      await window.yispace.call('settings.save', {
        workspaceRoot: s.workspaceRoot,
        concurrency: s.concurrency,
        theme: 'light',
        fontSize: s.fontSize,
      });
    });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 620));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const listHeights = await page
      .locator('.conversation-list .list-item')
      .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
    expect(listHeights.every((h) => h <= 66)).toBe(true);
    await row(page, 'c6').click({ button: 'right', position: { x: 200, y: 58 } });
    const menu = (await page.getByRole('menu').boundingBox())!;
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    expect(menu.y + menu.height).toBeLessThanOrEqual(viewport.height - 7);
    expect(menu.x + menu.width).toBeLessThanOrEqual(viewport.width - 7);
    await page.screenshot({ path: `docs/verification/${evidence}-light.png`, animations: 'disabled' });
    await page.keyboard.press('Escape');
    await page.locator('.pinned-toggle').click();
    await expect(page.locator('.pinned-toggle')).toHaveAttribute('aria-expanded', 'false');
    await quit(app);
    app = await launch(root);
    page = await app.firstWindow();
    page.on('pageerror', (e) => errors.push(e.message));
    await expect(page.locator('.pinned-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(row(page, 'c0')).toHaveCount(0);
    const saved = await snapshot(page);
    expect(saved.conversations[1].muted).toBe(true);
    expect(saved.conversations[5].readSeq).toBe(102);
    expect(saved.conversations.filter((c) => c.pinnedAt)).toHaveLength(4);
    await page.getByLabel('搜索会话或联系人').fill('产品');
    await menuAction(page, 'c1', '取消置顶');
    await page.getByLabel('搜索会话或联系人').fill('');
    await expect(page.locator('.pinned-conversations .list-item')).toHaveCount(3);
    await expect(page.locator('.pinned-toggle')).toHaveCount(0);
    await page.getByRole('button', { name: '设置菜单' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
    await page.locator('.settings-content select').selectOption('dark');
    await page.getByRole('button', { name: '应用外观', exact: true }).click();
    await expect(page.getByText('设置已保存', { exact: true })).toBeVisible();
    expect((await snapshot(page)).settings.pinnedCollapsed).toBe(true);
    await page.getByRole('button', { name: '数据管理', exact: true }).click();
    await page.locator('.archive-data summary').click();
    await page.locator('.archive-row').filter({ hasText: '小意' }).click();
    await page.getByRole('button', { name: '恢复所选会话', exact: true }).click();
    await page.getByRole('button', { name: '关闭面板' }).click();
    await expect(row(page, 'c0')).toBeVisible();
    expect((await snapshot(page)).conversations[0].pinnedAt).toBeUndefined();
    await expect(row(page, 'c0').locator('.unread')).toHaveText('2');
    await row(page, 'c0').click();
    await expect(row(page, 'c0').locator('.unread')).toHaveCount(0);
    expect(errors).toEqual([]);
    writeFileSync(
      `docs/verification/${evidence}.json`,
      JSON.stringify(
        {
          version: saved.appVersion,
          pinLimit: 5,
          collapseAfter: 3,
          contextMenu: true,
          unread: true,
          muted: true,
          archiveRestore: true,
          restartPersistence: true,
          rowHeights: listHeights,
          errors,
        },
        null,
        2,
      ),
    );
  } finally {
    await quit(app);
  }
});

test('streamed incoming messages stay unread off-screen and clear when the conversation is viewed', async () => {
  test.setTimeout(120000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 未读流式 '));
  const releases = new Map<string, () => void>();
  const pause = (key: string) => new Promise<void>((r) => releases.set(key, r));
  const release = (key: string) => {
    releases.get(key)?.();
    releases.delete(key);
  };
  let turns = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
      /* drain request */
    }
    const n = ++turns;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, fields: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    const response = { id: `r${n}`, object: 'response', model: 'fixture', status: 'in_progress', output: [] };
    emit('response.created', { response });
    await pause(`start-${n}`);
    const item = { id: `m${n}`, type: 'message', role: 'assistant', status: 'in_progress', content: [] };
    emit('response.output_item.added', { output_index: 0, item });
    emit('response.content_part.added', {
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] },
    });
    emit('response.output_text.delta', {
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: `第${n}次回复第一段`,
    });
    await pause(`end-${n}`);
    emit('response.output_text.delta', {
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: '，第二段。',
    });
    const done = {
      ...item,
      status: 'completed',
      content: [{ type: 'output_text', text: `第${n}次回复第一段，第二段。`, annotations: [] }],
    };
    emit('response.output_item.done', { output_index: 0, item: done });
    emit('response.completed', { response: { ...response, status: 'completed', output: [done] } });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const app = await launch(root);
  try {
    const page = await app.firstWindow();
    await page.getByText('跳过登录，直接进入').click();
    const c = await page.evaluate(
      async (url) => {
        await window.yispace.call('provider.save', {
          name: 'LOCAL UNREAD FIXTURE',
          baseUrl: url,
          apiKey: 'fixture-only',
          models: ['fixture'],
          defaultModel: 'fixture',
        });
        const a = await window.yispace.call<any>('agent.save', {
          name: '未读伙伴',
          avatar: '🌱',
          model: 'fixture',
        });
        return window.yispace.call<any>('conversation.direct', a.id);
      },
      `http://127.0.0.1:${(server.address() as any).port}/v1`,
    );
    await row(page, c.id).click();
    for (let n = 1; n <= 4; n++) {
      await page.getByLabel('消息输入').fill(`第${n}次测试`);
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect.poll(() => releases.has(`start-${n}`), { timeout: 30000 }).toBe(true);
      if (n === 1) await page.getByRole('button', { name: '通讯录', exact: true }).click();
      if (n === 2) {
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
        await expect
          .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()))
          .toBe(false);
      }
      if (n === 3) {
        await app.evaluate(({ BrowserWindow }) => {
          const w = new BrowserWindow({ width: 300, height: 150, title: 'YiSpace focus fixture', show: true });
          (globalThis as any).unreadFocusWindow = w;
          w.focus();
        });
        await expect
          .poll(() =>
            app.evaluate(({ BrowserWindow }) =>
              BrowserWindow.getAllWindows()
                .find((w) => w !== (globalThis as any).unreadFocusWindow)!
                .isFocused(),
            ),
          )
          .toBe(false);
      }
      release(`start-${n}`);
      await expect
        .poll(async () => (await snapshot(page)).messages.filter((m) => m.sender === 'agent').length)
        .toBe(n);
      if (n < 4) {
        await expect(page.locator('.rail .unread')).toHaveText('1');
        const s = await snapshot(page);
        expect(s.conversations[0].readSeq).toBeLessThan(s.messages.at(-1)!.seq);
      }
      release(`end-${n}`);
      await expect
        .poll(async () => (await snapshot(page)).runs.at(-1)?.status, { timeout: 30000 })
        .toBe('completed');
      if (n < 4) await expect(page.locator('.rail .unread')).toHaveText('1');
      if (n === 1) {
        await page.getByRole('button', { name: '聊天', exact: true }).click();
        await row(page, c.id).click();
      }
      if (n === 2 || n === 3)
        await app.evaluate(({ BrowserWindow }) => {
          (globalThis as any).unreadFocusWindow?.destroy();
          delete (globalThis as any).unreadFocusWindow;
          const w = BrowserWindow.getAllWindows()[0];
          w.show();
          w.focus();
        });
      await expect(page.locator('.rail .unread')).toHaveCount(0);
      await expect
        .poll(async () => {
          const s = await snapshot(page);
          return s.conversations[0].readSeq === s.messages.at(-1)!.seq;
        })
        .toBe(true);
    }
    writeFileSync(
      `docs/verification/${evidence}-streaming.json`,
      JSON.stringify(
        {
          backgroundNavUnread: true,
          hiddenWindowUnread: true,
          unfocusedWindowUnread: true,
          streamingCountedOnce: true,
          foregroundAutoRead: true,
          realRuntime: true,
        },
        null,
        2,
      ),
    );
  } finally {
    releases.forEach((r) => r());
    await app
      .evaluate(() => {
        (globalThis as any).unreadFocusWindow?.destroy();
        delete (globalThis as any).unreadFocusWindow;
      })
      .catch(() => {});
    const page = await app.firstWindow();
    await page
      .evaluate(async () => {
        const s = await window.yispace.call<Snapshot>('snapshot');
        for (const c of s.conversations) await window.yispace.call('run.stop', { conversationId: c.id });
      })
      .catch(() => {});
    await quit(app);
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
