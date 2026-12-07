import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, delimiter } from 'node:path';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';

test('terminal parameters and configuration editing use isolated files and optional restart', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace terminal configuration '));
  const workspace = join(root, 'workspace');
  const bin = join(root, 'bin');
  const settings = join(root, 'codex-settings');
  mkdirSync(workspace);
  mkdirSync(bin);
  writeFileSync(join(bin, 'codex.cmd'), '@echo off\r\necho CODEX_CONFIG_FIXTURE %*\r\n');
  const store = new Store(join(root, 'data'));
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.terminals.push({
      id: 'config-fixture',
      name: '配置测试终端',
      engine: 'codex',
      workspace,
      extraArgs: '--model first',
      createdAt: 1,
      updatedAt: 1,
    });
  });
  store.close();
  // Avoid changing the installed client's protocol registration during this isolated UI test.
  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(
    bootstrap,
    `require('electron').app.setAsDefaultProtocolClient = () => false; require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => key.toUpperCase() !== 'PATH' && key !== 'ELECTRON_RUN_AS_NODE',
    ),
  ) as Record<string, string>;
  env.Path = bin + delimiter + (process.env.Path || process.env.PATH || '');
  env.YISPACE_DATA_DIR = join(root, 'data');
  env.CODEX_HOME = settings;
  const app = await launchTestElectron({ args: [bootstrap], env });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow, clipboard }) => {
      BrowserWindow.getAllWindows()[0].setBounds({ width: 1100, height: 760 });
      (globalThis as any).fixtureClipboard = '';
      clipboard.read = async () => [];
      clipboard.readText = async () => (globalThis as any).fixtureClipboard;
      clipboard.writeText = async (text: string) => {
        (globalThis as any).fixtureClipboard = text;
      };
    });
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const group=page.locator('.project-toggle').first();
    if(await group.getAttribute('aria-expanded')==='false')await group.click();
    await page.locator('.workbench-item').filter({ hasText: '配置测试终端' }).click();
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await expect.poll(async () => (await snapshot()).terminalProcesses[0]?.status).toBe('running');
    const buffer = () =>
      page.evaluate(() => window.yispace.call<{ data: string }>('terminal.buffer', 'config-fixture'));
    await expect.poll(async () => (await buffer()).data).toContain('CODEX_CONFIG_FIXTURE');
    await page.getByRole('button', { name: '设置菜单' }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
    const size = page.getByRole('slider', { name: /^终端字体大小/ });
    await size.fill('20');
    await page.getByRole('button', { name: '应用外观' }).click();
    await expect.poll(async () => (await snapshot()).settings.terminalFontSize).toBe(20);
    await page.getByRole('button', { name: '关闭面板' }).click();
    await expect(page.locator('.xterm-rows')).toHaveCSS('font-size', '20px');
    await page.getByRole('button', { name: '全选终端内容', exact: true }).click();
    await page.getByRole('button', { name: '复制终端选中内容', exact: true }).click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).fixtureClipboard))
      .toContain('CODEX_CONFIG_FIXTURE');
    await app.evaluate(() => {
      (globalThis as any).fixtureClipboard = 'Write-Output ("CLIP" + "_PASTE_OK")';
    });
    await page.getByRole('button', { name: '粘贴到终端', exact: true }).click();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await buffer()).data).toContain('CLIP_PASTE_OK');
    expect((await buffer()).data.match(/CLIP_PASTE_OK/g)).toHaveLength(1);
    await page.getByRole('button', { name: '全选终端内容', exact: true }).click();
    await page.locator('.xterm-screen').click({ button: 'right', position: { x: 8, y: 8 } });
    await page.getByRole('menuitem', { name: '复制', exact: false }).click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).fixtureClipboard))
      .toContain('CLIP_PASTE_OK');
    await app.evaluate(() => {
      (globalThis as any).fixtureClipboard = 'Write-Output ("MENU" + "_PASTE_OK")';
    });
    await page.locator('.xterm-screen').click({ button: 'right', position: { x: 8, y: 8 } });
    await page.getByRole('menuitem', { name: '粘贴', exact: false }).click();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await buffer()).data).toContain('MENU_PASTE_OK');
    expect((await snapshot()).terminalProcesses[0].command).toBe('codex --yolo --no-daemon');

    await page.getByRole('tab', { name: '配置文件', exact: true }).click();
    await expect(page.locator('.terminal-config-list')).toContainText('config.toml');
    await expect(page.locator('.terminal-config-list')).toContainText('auth.json');
    expect(existsSync(settings)).toBe(false);
    await page.locator('.terminal-config-list button').filter({ hasText: 'config.toml' }).click();
    await page.getByLabel('config.toml 内容').fill('model = "fixture"\n');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: '编辑 config.toml', exact: true }).getByRole('status'),
    ).toContainText('保存时将自动创建');
    expect(existsSync(join(settings, 'config.toml'))).toBe(false);
    await page.getByRole('button', { name: '创建并保存', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '配置已保存', exact: true })).toBeVisible();
    expect(readFileSync(join(settings, 'config.toml'), 'utf8')).toBe('model = "fixture"\n');
    await page.getByRole('button', { name: '稍后生效', exact: true }).click();
    expect((await snapshot()).terminalProcesses[0].command).toBe('codex --yolo --no-daemon');

    await page.locator('.terminal-config-list button').filter({ hasText: 'auth.json' }).click();
    await page.getByLabel('auth.json 内容').fill('{"OPENAI_API_KEY":"fixture-only"}');
    await page.screenshot({ path: test.info().outputPath('terminal-config-editor.png') });
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('button', { name: '创建并保存', exact: true }).click();
    await page.getByRole('button', { name: '立即重启', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '配置已保存', exact: true })).toHaveCount(0);
    expect((await snapshot()).terminalProcesses[0].command).toBe('codex --yolo --no-daemon');
    expect(readFileSync(join(settings, 'auth.json'), 'utf8')).toContain('fixture-only');
    await page.getByRole('tab', { name: '文件', exact: true }).click();
    await expect(page.locator('.tree-scroll')).toBeVisible();
    await page.evaluate(() => window.yispace.call('terminal.stop', 'config-fixture'));
  } finally {
    await app.close();
  }
});
