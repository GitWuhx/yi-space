import { launchTestElectron } from './launch-electron';
import { createProject, projectChoice } from './terminal-project-helpers';
import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Snapshot } from '../../src/shared/types';

test('terminal arguments, optional login and stable settings fit a small window', async () => {
  test.setTimeout(100000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace startup settings '));
  const workspace = join(root, "project's folder");
  mkdirSync(workspace);
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const packaged = process.env.YISPACE_TEST_EXECUTABLE;
  const launch = () =>
    launchTestElectron(
      packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
    );
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow, shell }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 940, height: 620 });
      shell.openExternal = (async (url: string) => {
        (globalThis as any).consoleUrl = url;
      }) as any;
      globalThis.fetch = (async (input: any) => {
        if (String(input) !== 'https://yxai.chat/prod-api/ai-chat/model') throw new Error('Unexpected fixture request');
        (globalThis as any).modelRequestUrl = String(input);
        return new Response(JSON.stringify([
          { modelId: 'fixture-one', modelApiType: 'Responses' },
          { modelId: 'fixture-two', modelApiType: 'Responses' },
          { modelId: 'fixture-messages', modelApiType: 'Messages' },
        ]), {
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;
    });
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    const fits = () =>
      page.locator('.provider-form').evaluate((form) => {
        const rect = form.getBoundingClientRect();
        return rect.top >= 34 && rect.bottom <= window.innerHeight && rect.right <= window.innerWidth;
      });
    await expect(page.getByRole('button', { name: '使用意心 Ai 登录', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '使用 API Key 登录', exact: true }).click();
    await expect(page.getByLabel('模型供应商', { exact: true })).toHaveValue('意心 Ai');
    await expect(page.getByLabel('API 基础地址', { exact: true })).toHaveCount(0);
    await expect(page.getByText('供应商名称', { exact: true })).toHaveCount(0);
    expect(await fits()).toBe(true);
    await page.getByRole('button', { name: '打开意心 Ai 用户中心' }).click();
    expect(await app.evaluate(() => (globalThis as any).consoleUrl)).toBe('https://yxai.chat/console/user');
    await page.screenshot({ path: 'docs/verification/login-builtin-0.1.23.png' });
    await page.getByLabel('模型供应商', { exact: true }).selectOption('custom');
    await expect(page.getByLabel('API 基础地址', { exact: true })).toBeVisible();
    await expect(page.getByText('供应商名称', { exact: true })).toHaveCount(0);
    expect(await fits()).toBe(true);
    await page.screenshot({ path: 'docs/verification/login-custom-0.1.23.png' });
    await page.getByRole('button', { name: '跳过登录，直接进入' }).click();
    await expect(page.getByRole('button', { name: '聊天', exact: true })).toBeVisible();
    expect((await snapshot()).provider.hasKey).toBe(false);
    await page.getByRole('button', { name: '打开意心 Ai 用户中心' }).click();
    expect(await app.evaluate(() => (globalThis as any).consoleUrl)).toBe('https://yxai.chat/console/user');
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    const heights: number[] = [];
    for (const name of ['模型供应商', '默认目录', '外观', '数据管理', '日志', '关于与更新']) {
      await settings.locator('aside').getByRole('button', { name, exact: true }).click();
      const box = (await settings.boundingBox())!;
      heights.push(box.height);
      expect(box.y).toBeGreaterThanOrEqual(34);
      expect(box.y + box.height).toBeLessThanOrEqual(await page.evaluate(() => innerHeight));
    }
    expect(new Set(heights).size).toBe(1);
    await page.screenshot({ path: 'docs/verification/settings-fixed-0.1.23.png' });
    await settings.getByRole('button', { name: '关闭面板' }).click();

    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await createProject(page, '测试项目', workspace);
    await projectChoice(page, '测试项目', '终端');
    const command = 'codex --yolo --no-daemon';
    await expect.poll(async () => (await snapshot()).terminalProcesses[0]?.command).toBe(command);
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await settings.getByLabel('API Key', { exact: true }).fill('local-fixture-key');
    await settings.getByLabel('API Key', { exact: true }).blur();
    await settings.getByRole('button', { name: '获取模型' }).click();
    await expect(settings.getByRole('status')).toContainText('已获取 2 个模型');
    expect(await app.evaluate(() => (globalThis as any).modelRequestUrl)).toBe('https://yxai.chat/prod-api/ai-chat/model');
    await settings.getByLabel('默认模型', { exact: true }).fill('fixture-one');
    await page.getByRole('option', { name: 'fixture-one', exact: true }).click();
    await settings.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect.poll(async () => (await snapshot()).provider.hasKey).toBe(true);
    expect((await snapshot()).provider.baseUrl).toBe('https://yxai.chat/v1');
    await settings.getByRole('button', { name: '关闭面板' }).click();
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '退出登录', exact: true }).click();
    await expect(page.getByRole('button', { name: '跳过登录，直接进入' })).toBeVisible();
    expect(existsSync(join(root, 'data', 'config', 'credentials.bin'))).toBe(false);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.getByRole('button', { name: '使用 API Key 登录', exact: true }).click();
    await expect(page.getByLabel('API Key', { exact: true })).toHaveValue('');
    await page.getByRole('button', { name: '跳过登录，直接进入' }).click();
    await expect(page.getByRole('button', { name: '聊天', exact: true })).toBeVisible();
    const skipped = await snapshot();
    expect(skipped.settings.signedOut).toBe(false);
    expect(skipped.provider.hasKey).toBe(false);
    expect(skipped.agents).toHaveLength(7);
    expect(skipped.settings.terminalTabs?.ids).toEqual([skipped.terminals[0].id]);
    expect(existsSync(join(root, 'data', 'config', 'credentials.bin'))).toBe(false);
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await expect.poll(async () => (await snapshot()).terminalProcesses[0]?.command).toBe(command);
    writeFileSync(
      `docs/verification/${packaged ? 'packaged-' : ''}startup-settings-0.1.23.json`,
      JSON.stringify(
        {
          version: skipped.appVersion,
          smallWindow: '940x620',
          fixedSettingsHeights: heights,
          builtinAddressHiddenAndFixed: true,
          customNameRemoved: true,
          publicResponsesCatalogFetched: true,
          consoleLinkFromLoginAndApp: true,
          skipWithEmptyFields: true,
          logoutStillClearsKey: true,
          skipAfterLogoutAndRestart: true,
          contentPreserved: true,
          fixedTerminalFlags: true,
          commandSurvivesRestart: true,
          isolatedData: true,
          realModelOrCodexPromptSent: false,
        },
        null,
        2,
      ),
    );
  } finally {
    await app
      .evaluate(({ dialog }) => {
        dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as any;
      })
      .catch(() => {});
    const page = await app.firstWindow().catch(() => undefined);
    await page
      ?.evaluate(async () => {
        const state = await window.yispace.call<Snapshot>('snapshot');
        for (const terminal of state.terminals) await window.yispace.call('terminal.stop', terminal.id);
      })
      .catch(() => {});
    await app.close().catch(() => {});
  }
});
