import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store, addMessage } from '../../src/main/store';

test('typing and IME composition in a long group chat do not rebuild message history', async () => {
  test.setTimeout(120000);
  const root = mkdtempSync(join(tmpdir(), 'yispace-typing-'));
  const store = new Store(root);
  store.mutate((state) => {
    state.settings.onboarded = true;
    for (const id of ['long-chat', 'other-chat'])
      state.conversations.push({
        id,
        kind: 'group',
        name: id,
        avatar: '',
        leaderId: '',
        members: [],
        createdAt: 1,
        updatedAt: 1,
        readSeq: 0,
      });
    for (let index = 0; index < 300; index++)
      addMessage(state, {
        conversationId: 'long-chat',
        sender: index === 90 || index === 91 ? 'agent' : 'user',
        senderId: index === 90 || index === 91 ? 'agent' : 'user',
        senderName: index === 90 || index === 91 ? '测试伙伴' : '我',
        avatar: '',
        text: `消息 ${index}：**长会话示例**`,
        quote: index === 299 ? { messageId: state.messages[0].id, summary: '引用首条消息' } : undefined,
        kind: index === 91 ? 'task' : 'text',
        runId: index === 90 || index === 91 ? 'grouped-run' : undefined,
        runtimeItemId: index === 90 ? 'intermediate' : undefined,
        mentions: [],
        attachments: [],
      });
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const executable = process.env.YISPACE_TEST_EXECUTABLE;
  const app = await launchTestElectron(
    executable ? { executablePath: resolve(executable), args: [], env } : { args: [resolve('.')], env },
  );
  try {
    const page = await app.firstWindow();
    await page.locator('[data-conversation-id="long-chat"] .conversation-open').click();
    const bubbles = page.locator('.message .bubble');
    const list = page.locator('.message-list');
    await expect(bubbles.last()).toContainText('消息 299：');
    const mounted = await bubbles.count();
    expect(mounted).toBeLessThan(100);
    const anchor = list.locator('.message-anchor').first();
    const id = await anchor.getAttribute('id');
    const topBefore = await list.evaluate(el => {
      el.scrollTop = 0;
      return el.querySelector('.message-anchor')!.getBoundingClientRect().top;
    });
    await expect(bubbles.last()).not.toContainText('消息 299：');
    await expect(bubbles).toHaveCount(mounted);
    expect(Math.abs(await page.locator(`#${id}`).evaluate(el => el.getBoundingClientRect().top) - topBefore)).toBeLessThan(2);
    const latest = page.getByRole('button', { name: '回到最新消息' });
    await latest.click();
    await list.getByRole('button', { name: '引用首条消息' }).click();
    await expect(bubbles.first()).toContainText('消息 0：');
    await expect(bubbles.first()).toBeInViewport();
    await latest.click();
    await expect(bubbles.last()).toBeInViewport();
    await page.locator('[data-conversation-id="other-chat"] .conversation-open').click();
    await page.getByRole('button', { name: '搜索聊天记录', exact: true }).click();
    await page.getByLabel('搜索范围').selectOption('');
    await page.getByRole('textbox', { name: '搜索聊天记录' }).fill('消息 90：');
    await page.getByRole('button', { name: '定位到聊天位置' }).click();
    await expect(list.locator('.turn-history-content section').filter({ hasText: '消息 90：' })).toBeInViewport();
    await expect(bubbles).toHaveCount(mounted);
    await latest.click();
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const input = page.getByLabel('消息输入');
    await input.focus();
    const picker = page.getByRole('listbox', { name: '提及成员' });
    await app.evaluate(({ clipboard }) => clipboard.writeText('抄送 @所有人'));
    await input.press('Control+v');
    await expect(input).toHaveValue('抄送 @所有人');
    await expect(picker).toBeHidden();
    await input.pressSequentially(' follows');
    await expect(picker).toBeHidden();
    await input.pressSequentially('@');
    await expect(picker).toBeVisible();
    await input.press('Control+v');
    await expect(input).toHaveValue('抄送 @所有人 follows@抄送 @所有人');
    await expect(picker).toBeHidden();
    await expect(page.locator('.mention-chips')).toHaveCount(0);
    await input.fill('');
    await page.evaluate(() => {
      const nativeSort = Array.prototype.sort;
      document.body.dataset.historySorts = '0';
      Array.prototype.sort = function (compare) {
        if (this.length === 300 && this[0]?.conversationId === 'long-chat')
          document.body.dataset.historySorts = String(Number(document.body.dataset.historySorts) + 1);
        return nativeSort.call(this, compare);
      };
    });
    await input.pressSequentially('draft text @');
    await expect(page.getByRole('listbox', { name: '提及成员' })).toBeVisible();
    await input.press('Escape');
    await session.send('Input.imeSetComposition', { text: '测试', selectionStart: 2, selectionEnd: 2 });
    await session.send('Input.insertText', { text: '测试' });
    await expect(input).toHaveValue('draft text @测试');
    const sorts = await page.evaluate(() => Number(document.body.dataset.historySorts));
    console.log(`300 messages, 4x CPU throttling: ${sorts} full-history sorts during typing`);
    await session.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await page.locator('[data-conversation-id="other-chat"] .conversation-open').click();
    await expect(input).toHaveValue('');
    await page.locator('[data-conversation-id="long-chat"] .conversation-open').click();
    await expect(input).toHaveValue('draft text @测试');
    expect(sorts).toBe(0);
  } finally {
    await app.close();
  }
});
