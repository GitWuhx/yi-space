import { launchTestElectron } from './launch-electron';
import { test, expect, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
let cleanup: ElectronApplication | undefined;
test.afterEach(async () => {
  if (cleanup) await cleanup.close().catch(() => {});
  cleanup = undefined;
});
test('fresh install, drafts, groups, memory, security and restart persistence', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 验收 空格 '));
  const env: Record<string, string> = Object.fromEntries(
    Object.entries({ ...process.env, YISPACE_DATA_DIR: root }).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  let app = await launchTestElectron({ args: [resolve('.')], env });
  cleanup = app;
  let page = await app.firstWindow();
  await expect(page.getByText('一个 AI 空间，装下所有可能。')).toBeVisible();
  expect(
    await page.evaluate(() => ({ node: typeof (window as any).require, bridge: typeof window.yispace.call })),
  ).toEqual({ node: 'undefined', bridge: 'function' });
  await page.getByRole('button', { name: '使用 API Key 登录', exact: true }).click();
  await expect(page.getByLabel('默认模型', { exact: true })).toHaveValue('gpt-6.2-sol');
  await page.getByText('跳过登录，直接进入').click();
  await page.getByRole('button', { name: '通讯录', exact: true }).click();
  await page.getByRole('button', { name: '添加 AI 联系人', exact: true }).click();
  await page.getByLabel('联系人姓名').fill('小意');
  await page.getByLabel('人格指令').fill('表达清楚，擅长整理资料');
  await page.getByRole('button', { name: '保存联系人' }).click();
  await page.getByRole('button', { name: /小意.*gpt-6.2-sol/ }).click();
  await page.getByRole('button', { name: '发消息', exact: true }).click();
  await page.getByLabel('消息输入').fill('没有凭据时不能假装收到回复');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '设置', exact: true })).toBeVisible();
  expect((await page.evaluate(() => window.yispace.call<any>('snapshot'))).messages).toHaveLength(0);
  await page.getByRole('button', { name: '关闭面板' }).click();
  await page.getByRole('button', { name: '通讯录', exact: true }).click();
  await page.getByRole('button', { name: '新增 AI 联系人' }).click();
  await page.getByLabel('联系人姓名').fill('阿橙');
  await page.getByRole('button', { name: '保存联系人' }).click();
  await page.getByRole('button', { name: '聊天', exact: true }).click();
  await page.getByRole('button', { name: '创建群聊', exact: true }).click();
  await page.getByRole('button', { name: '小意', exact: true }).click();
  await page.getByRole('button', { name: '阿橙', exact: true }).click();
  await page.screenshot({ path: 'docs/verification/start-conversation.png' });
  await page.getByRole('button', { name: '完成', exact: true }).click();
  await expect(page.getByRole('heading', { name: '我、小意、阿橙', exact: true })).toBeVisible();
  // One agent plus the human now creates a group; the existing direct chat is preserved.
  await page.getByRole('button', { name: '创建群聊', exact: true }).click();
  await page.getByRole('button', { name: '小意', exact: true }).click();
  await page.getByRole('button', { name: '完成', exact: true }).click();
  expect(
    (await page.evaluate(() => window.yispace.call<any>('snapshot'))).conversations.filter(
      (c: any) => c.kind === 'direct',
    ),
  ).toHaveLength(1);
  expect(
    (await page.evaluate(() => window.yispace.call<any>('snapshot'))).conversations.filter(
      (c: any) => c.kind === 'group' && c.members.length === 1,
    ),
  ).toHaveLength(1);
  await page.locator('.sidebar-list .list-item').filter({ hasText: '我、小意、阿橙' }).click();
  await page.getByRole('button', { name: '成员与会话详情' }).click();
  for (const [label, value] of [
    ['群聊名称', '创作小组'],
    ['群公告', '先讨论方案，再一起完成'],
    ['群备注', '公开的创作空间'],
    ['我在本群的昵称', '小陈'],
  ]) {
    await page.getByRole('button', { name: new RegExp(label) }).click();
    await page.getByLabel(label, { exact: true }).fill(value);
    if (label === '群公告') await page.getByRole('button', { name: '发布公告' }).click();
    await expect
      .poll(async () => (await page.evaluate(() => window.yispace.call<any>('snapshot'))).messages.at(-1)?.text)
      .toContain(value);
    if (label !== '群公告') await page.getByLabel(label, { exact: true }).blur();
  }
  await expect(page.getByRole('heading', { name: '创作小组', exact: true })).toBeVisible();
  await page.getByRole('heading', { name: '创作小组', exact: true }).dblclick();
  await page.getByLabel('顶部群名称').fill('创作小组 · 新');
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.yispace.call<any>('snapshot'))).conversations.find(
          (c: any) => c.kind === 'group',
        ).name,
    )
    .toBe('创作小组 · 新');
  await page.getByLabel('顶部群名称').fill('创作小组');
  await page.getByLabel('顶部群名称').press('Enter');
  await expect(page.getByRole('heading', { name: '创作小组', exact: true })).toBeVisible();
  const grid = await page
    .locator('.member-grid')
    .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  expect(grid).toBe(4);
  const navBox = (await page.locator('.chat-header').boundingBox())!;
  const drawerBox = (await page.locator('.members-panel').boundingBox())!;
  expect(drawerBox.y).toBeGreaterThanOrEqual(navBox.y + navBox.height - 1);
  await page.getByRole('button', { name: '小意头像' }).click({ button: 'right' });
  await expect(page.getByRole('menuitem')).toHaveCount(1);
  await page.getByRole('menuitem', { name: '拍一拍' }).click();
  await expect(page.getByText('你拍了拍「小意」', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'docs/verification/theme-dark.png' });
  await page.evaluate(async () => {
    const { onboarded, sidebarWidth, composerHeight, ...settings } = (
      await window.yispace.call<any>('snapshot')
    ).settings;
    await window.yispace.call('settings.save', { ...settings, theme: 'light' });
  });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.screenshot({ path: 'docs/verification/theme-light.png' });
  await page.evaluate(async () => {
    const { onboarded, sidebarWidth, composerHeight, ...settings } = (
      await window.yispace.call<any>('snapshot')
    ).settings;
    await window.yispace.call('settings.save', { ...settings, theme: 'dark' });
  });
  await page.getByRole('button', { name: '关闭成员面板' }).click();
  // Typing @ filters members; keyboard selection must not send a message.
  const composer = page.getByLabel('消息输入');
  await composer.fill('你好@阿');
  await expect(page.getByRole('listbox', { name: '提及成员' })).toBeVisible();
  await expect(page.getByRole('option', { name: '阿橙' })).toBeVisible();
  await composer.press('Enter');
  await expect(page.locator('.mention-chips')).toContainText('@阿橙');
  await expect(composer).toHaveValue('你好');
  await composer.fill('@');
  await page.screenshot({ path: 'docs/verification/group-mentions.png' });
  await page.getByRole('option', { name: '所有人' }).click();
  await expect(page.locator('.mention-chips')).toContainText('@所有人');
  await page.locator('.mention-chips button').filter({ hasText: '@阿橙' }).click();
  await composer.fill('@不存在');
  await expect(page.getByText('没有匹配的群成员')).toBeVisible();
  await composer.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  // IME Enter never submits or selects before composition ends.
  await composer.fill('');
  await composer.dispatchEvent('compositionstart');
  await composer.evaluate((element: HTMLTextAreaElement) => {
    element.value = '@小';
    element.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
  });
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await composer.dispatchEvent('compositionend');
  await expect(page.getByRole('option', { name: '小意' })).toBeVisible();
  await composer.press('Escape');
  await composer.fill('');
  await page.locator('.mention-chips button').click();
  // Both dividers support pointer dragging, bounds and persistence.
  for (const [label, dx, dy] of [
    ['调整对话列表宽度', 55, 0],
    ['调整输入框高度', 0, -80],
  ] as const) {
    const divider = page.getByRole('separator', { name: label });
    const box = (await divider.boundingBox())!;
    const before = Number(await divider.getAttribute('aria-valuenow'));
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(async () => Number(await divider.getAttribute('aria-valuenow')))
      .toBeGreaterThan(before);
  }
  await page.getByRole('button', { name: '成员与会话详情' }).click();
  await page.locator('.members-panel').evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.screenshot({ path: 'docs/verification/group-management.png' });
  const nameBoxes = await page
    .locator('.member-status strong')
    .evaluateAll((els) =>
      els.map((e) => ({ height: e.getBoundingClientRect().height, width: e.getBoundingClientRect().width })),
    );
  expect(nameBoxes.every((b) => b.height < 30 && b.width > 100)).toBe(true);

  await page.getByRole('button', { name: '查看长期记忆' }).first().click();
  await page.getByLabel('记忆内容').fill('使用简体中文，结论先行。');
  await page.getByRole('button', { name: '保存记忆' }).click();
  await expect(page.getByText('使用简体中文，结论先行。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '关闭面板' }).click();
  mkdirSync('docs/verification', { recursive: true });
  await page.screenshot({ path: 'docs/verification/desktop-group.png' });
  const snapshot = await page.evaluate(() => window.yispace.call<any>('snapshot'));
  expect(snapshot.agents).toHaveLength(2);
  expect(snapshot.memories[0].conversationId).toBe(
    snapshot.conversations.find((c: any) => c.kind === 'group').id,
  );
  await page.evaluate(() =>
    window.yispace.call('provider.save', {
      name: '意心 Ai',
      baseUrl: 'https://yxai.chat',
      apiKey: 'yispace-e2e-local-only-not-a-real-key',
      models: [],
      defaultModel: '',
    }),
  );
  expect(
    readFileSync(join(root, 'config', 'credentials.bin')).includes(Buffer.from('yispace-e2e-local-only')),
  ).toBe(false);
  expect(
    readFileSync(join(root, 'config', 'yispace.sqlite')).includes(Buffer.from('yispace-e2e-local-only')),
  ).toBe(false);
  await page.getByRole('button', { name: '关闭成员面板' }).click();
  await composer.fill('@');
  await page.getByRole('option', { name: '所有人' }).click();
  await composer.fill('请各位讨论公告');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.locator('.message-mentions')).toContainText('@所有人');
  const sent = await page.evaluate(() => window.yispace.call<any>('snapshot'));
  expect(sent.messages.at(-1)).toMatchObject({ senderName: '小陈', mentions: ['all'] });
  expect(sent.deliveries).toHaveLength(2);
  expect(sent.runs).toHaveLength(0); // Models remain blank; no request is invented.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 620));
  await page.getByRole('button', { name: '成员与会话详情' }).click();
  await page.locator('.members-panel').evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.screenshot({ path: 'docs/verification/group-small-window.png' });
  const narrowNames = await page
    .locator('.member-status strong')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
  expect(narrowNames.every((h) => h < 30)).toBe(true);
  await page.getByRole('button', { name: '关闭成员面板' }).click();
  const widthDivider = page.getByRole('separator', { name: '调整对话列表宽度' });
  await widthDivider.focus();
  for (let i = 0; i < 15; i++) await widthDivider.press('ArrowLeft');
  await expect(widthDivider).toHaveAttribute('aria-valuenow', '220');
  for (let i = 0; i < 7; i++) await widthDivider.press('ArrowRight');
  await page.getByRole('button', { name: '设置菜单' }).click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await page.getByRole('button', { name: '应用外观' }).click();
  await expect(page.getByText('设置已保存')).toBeVisible();
  await page.getByRole('button', { name: '关闭面板' }).click();
  expect((await page.evaluate(() => window.yispace.call<any>('snapshot'))).settings.sidebarWidth).toBe(332);
  const differentProvider = await page.evaluate(() =>
    window.yispace.call<any>('provider.test', { baseUrl: 'https://different.invalid/v1', model: 'unverified' }),
  );
  expect(differentProvider.category).toBe('auth');
  await page.evaluate(() =>
    window.yispace.call('provider.save', {
      name: 'custom',
      baseUrl: 'https://different.invalid/v1',
      models: [],
      defaultModel: '',
    }),
  );
  expect((await page.evaluate(() => window.yispace.call<any>('snapshot'))).provider.hasKey).toBe(false);
  await page.evaluate(() => window.yispace.call('provider.logout'));
  await page.evaluate(() => window.yispace.call('app.quit')).catch(() => {});
  await new Promise((r) => setTimeout(r, 700));
  app = await launchTestElectron({ args: [resolve('.')], env });
  cleanup = app;
  page = await app.firstWindow();
  await expect(page.getByRole('button', { name: /创作小组/ })).toBeVisible();
  const after = await page.evaluate(() => window.yispace.call<any>('snapshot'));
  expect(after.agents).toHaveLength(2);
  expect(after.provider.hasKey).toBe(false);
  expect(after.memories).toHaveLength(1);
  expect(after.conversations.find((c: any) => c.kind === 'group')).toMatchObject({
    name: '创作小组',
    announcement: '先讨论方案，再一起完成',
    remark: '公开的创作空间',
    nickname: '小陈',
  });
  expect(after.settings.sidebarWidth).toBeGreaterThan(290);
  expect(after.settings.composerHeight).toBeGreaterThan(210);
  await page.getByRole('button', { name: /创作小组/ }).click();
  await expect(page.getByRole('separator', { name: '调整输入框高度' })).toHaveAttribute(
    'aria-valuenow',
    String(after.settings.composerHeight),
  );
  writeFileSync(join(root, 'runtime', 'fixture-state.txt'), 'managed state');
  writeFileSync(join(after.agents[0].workspace, 'preserve.txt'), 'user work');
  await page.evaluate(() =>
    window.yispace.call('data.clear', { confirmation: '清除 YiSpace 本地记录', purgeManagedFiles: true }),
  );
  expect(existsSync(join(root, 'runtime', 'fixture-state.txt'))).toBe(false);
  expect(readFileSync(join(after.agents[0].workspace, 'preserve.txt'), 'utf8')).toBe('user work');
  await page.evaluate(() => window.yispace.call('app.quit')).catch(() => {});
  writeFileSync(
    'docs/verification/desktop-smoke.json',
    JSON.stringify(
      {
        at: new Date().toISOString(),
        freshInstall: true,
        emptyModel: true,
        skipAndDraft: true,
        noFakeRequest: true,
        group: true,
        scopedMemory: true,
        encryptedCredential: true,
        crossProviderCredentialIsolation: true,
        managedDataClearPreservesWorkspace: true,
        persistence: true,
        nodeIntegrationDisabled: true,
        chineseAndSpaces: true,
      },
      null,
      2,
    ),
  );
});
