import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import { codexSessionFixture } from '../fixtures/codex-session';
import type { Snapshot } from '../../src/shared/types';

test('imports a local Codex conversation through the UI into a new group with its first selected agent as leader', async () => {
  test.setTimeout(90000);
  const fixture = await codexSessionFixture();
  const data = join(fixture.root, 'app');
  const store = new Store(data);
  store.mutate((s) => {
    s.settings.onboarded = true;
  });
  store.close();
  const bootstrap = join(fixture.root, 'app.cjs');
  writeFileSync(
    bootstrap,
    `const {app,dialog}=require('electron');app.setAsDefaultProtocolClient=()=>false;dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(fixture.workspace)}]});require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: fixture.home, YISPACE_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({
    args: [bootstrap],
    env: Object.fromEntries(
      Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1200, height: 850 }),
    );
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    const agents = (await snapshot()).agents.filter((a) => !a.deleted);
    await page.getByRole('button', { name: '创建群聊', exact: true }).click();
    const form = page.getByRole('dialog', { name: '发起群聊' });
    await form.getByRole('button', { name: agents[1].name, exact: true }).click();
    await form.getByRole('button', { name: agents[0].name, exact: true }).click();
    await expect(form.locator('.selected-member-list > div').first()).toContainText('负责人');
    await form.getByRole('button', { name: '从 Codex 导入' }).click();
    const dialog = page.getByRole('dialog', { name: '选择 Codex 会话' });
    await expect(dialog.getByText('示例项目讨论', { exact: true })).toBeVisible();
    await dialog.getByRole('textbox', { name: '搜索 Codex 会话' }).fill('不存在的标题');
    await expect(dialog.getByText('没有匹配的会话')).toBeVisible();
    await dialog.getByRole('textbox', { name: '搜索 Codex 会话' }).fill('分支');
    await dialog.getByRole('button', { name: /导入测试 · 分支会话/ }).click();
    await expect(dialog.getByRole('button', { name: '选择此会话' })).toBeEnabled({ timeout: 30000 });
    await expect(dialog.getByLabel('会话预览')).toContainText('ORANGE-421');
    mkdirSync('.local/codex-import-0.2.2', { recursive: true });
    await dialog.screenshot({ path: '.local/codex-import-0.2.2/dark.png', animations: 'disabled' });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 940, height: 620 }),
    );
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
    await dialog.screenshot({ path: '.local/codex-import-0.2.2/light-small.png', animations: 'disabled' });
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
    ).toBe(true);
    await dialog.getByRole('button', { name: '选择此会话' }).click();
    await expect(dialog).toHaveCount(0, { timeout: 30000 });
    expect((await snapshot()).conversations).toHaveLength(0);
    await form.getByRole('button', { name: '完成', exact: true }).click();
    await expect(form).toHaveCount(0, { timeout: 30000 });
    const state = await snapshot();
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0]).toMatchObject({
      kind: 'group',
      members: [agents[1].id, agents[0].id],
      leaderId: agents[1].id,
      codexImport: { agentId: agents[1].id },
    });
    expect(state.deliveries).toHaveLength(0);
    expect(state.messages.filter((m) => m.sender !== 'system')).toHaveLength(6);
    await expect(page.locator('.chat-tool').first()).toHaveJSProperty('open', false);
    await page.getByRole('button', { name: '成员与会话详情' }).click();
    await expect(page.locator('.conversation-workspace')).toContainText(fixture.workspace);
    await page.getByRole('button', { name: '更换工作空间' }).click();
    await expect.poll(async () => (await snapshot()).messages.at(-1)?.text).toContain('工作目录已修改');
  } finally {
    await app.close();
    await fixture.close();
  }
});
