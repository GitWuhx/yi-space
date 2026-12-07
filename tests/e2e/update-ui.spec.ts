import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { emptyState } from '../../src/main/store';
import { version } from '../../package.json';
import type { Snapshot, UpdateState } from '../../src/shared/types';

// Browser-only UI fixtures: no app process, user database, installer or external request.
let browser: Browser;
let page: Page;
const release: UpdateState = {
  status: 'available',
  version: '0.2.1',
  source: 'default',
  releaseDate: '2026-11-14T10:00:00Z',
  total: 270_000_000,
  releaseNotes:
    '<h2>更新体验</h2><ul><li>启动提醒与下载进度</li><li><strong>保留工作内容</strong></li></ul><script>window.unexpected = true</script><img src="https://example.invalid/image.png" onerror="window.unexpected=true"><a href="javascript:alert(1)">示例文字</a>',
};

test.beforeEach(async () => {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  page = await browser.newPage({
    viewport: { width: 1100, height: 780 },
    reducedMotion: 'reduce',
    colorScheme: 'light',
  });
  const root = resolve('dist/renderer');
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://update-ui.test') return route.abort();
    const file = resolve(root, `.${decodeURIComponent(url.pathname)}`);
    if (!file.startsWith(root + sep)) return route.abort();
    const contentType =
      {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
      }[extname(file)] ?? 'application/octet-stream';
    try {
      await route.fulfill({ body: await readFile(file), contentType });
    } catch {
      await route.fulfill({ status: 404 });
    }
  });
  const initial: Snapshot = {
    ...emptyState('C:\\YiSpace-Update-Demo'),
    appVersion: version,
    runtimeVersion: 'fixture',
    dataRoot: 'C:\\YiSpace-Update-Demo',
    update: { status: 'idle', source: 'default' },
    terminalProcesses: [],
    connections: { records: [], activities: [] },
  };
  initial.settings.onboarded = true;
  await page.addInitScript(
    ({ initial, release }) => {
      let state = initial;
      const listeners = new Set<() => void>();
      const notify = () => listeners.forEach((callback) => callback());
      (window as any).setUpdateFixture = (patch: Partial<UpdateState>) => {
        state.update = { ...state.update, ...patch };
        notify();
      };
      (window as any).setLoginFixture = () => {
        state.settings.onboarded = false;
        state.settings.signedOut = true;
        notify();
      };
      (window as any).yispace = {
        onChanged(callback: () => void) {
          listeners.add(callback);
          return () => listeners.delete(callback);
        },
        onWindowActive: () => () => {},
        onTerminal: () => () => {},
        async call(method: string, input?: unknown) {
          if (method === 'snapshot') return structuredClone(state);
          if (method === 'window.active') return true;
          if (method === 'update.source') {
            state.update = { status: 'idle', source: input as 'default' | 'github' };
            state.settings.updateSource = input as 'default' | 'github';
          }
          if (method === 'update.check') state.update = { ...release, source: state.settings.updateSource };
          if (method === 'update.page' || method === 'link.open')
            (window as any).lastExternal = { method, input, source: state.settings.updateSource };
          if (method === 'update.download')
            state.update = { ...state.update, status: 'downloading', percent: 0, transferred: 0 };
          if (method === 'update.install') state.update = { ...state.update, status: 'installing' };
          notify();
          return true;
        },
      };
    },
    { initial, release },
  );
  await page.goto('https://update-ui.test/index.html');
  await expect(page.getByRole('button', { name: '设置菜单', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test.afterEach(async () => {
  await browser?.close();
});

async function update(patch: Partial<UpdateState>) {
  await page.evaluate((value) => (window as any).setUpdateFixture(value), patch);
}

test('announces on the login screen, renders safe release notes and respects dismissal', async () => {
  await page.evaluate(() => (window as any).setLoginFixture());
  await update(release);
  const dialog = page.getByRole('dialog', { name: 'YiSpace 更新' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('启动提醒与下载进度')).toBeVisible();
  await expect(dialog.locator('script, img, a[href^="javascript:"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).unexpected)).toBeUndefined();
  await expect(dialog).not.toContainText('github.com');
  await mkdir('.local/update-ui', { recursive: true });
  await page.screenshot({ path: '.local/update-ui/available-dark.png', animations: 'disabled' });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
  await page.screenshot({ path: '.local/update-ui/available-light.png', animations: 'disabled' });
  await dialog.getByRole('button', { name: '稍后再说', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await update(release);
  await expect(dialog).toHaveCount(0);
});

test('shows download progress, continues in the background and offers installation in About', async () => {
  await update(release);
  const dialog = page.getByRole('dialog', { name: 'YiSpace 更新' });
  await dialog.getByRole('button', { name: /下载更新/ }).click();
  await update({ status: 'downloading', percent: 42.5, transferred: 114_750_000, bytesPerSecond: 5_000_000 });
  await expect(dialog.getByRole('progressbar', { name: '下载进度', exact: true })).toHaveAttribute(
    'value',
    '42.5',
  );
  await expect(dialog.getByText('42.5%', { exact: true })).toBeVisible();
  await mkdir('.local/update-ui', { recursive: true });
  await page.screenshot({ path: '.local/update-ui/downloading.png', animations: 'disabled' });
  await dialog.getByRole('button', { name: '后台下载', exact: true }).click();
  await update({ status: 'downloaded', percent: 100 });
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: '设置菜单', exact: true }).click();
  await page.getByRole('button', { name: '关于与更新', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '设置', exact: true });
  await expect(settings.getByRole('button', { name: '安装并重启', exact: true })).toBeVisible();
  await expect(settings.getByRole('textbox')).toHaveCount(0);
  await expect(settings).not.toContainText('github.com');
  await expect(settings).not.toContainText('更新源');
  await settings.getByRole('button', { name: '安装并重启', exact: true }).click();
  await expect(settings.getByText('正在安装，即将重启…', { exact: true })).toBeVisible();
});

test('keeps long Markdown notes scrollable and retries downloads within the dialog', async () => {
  await page.setViewportSize({ width: 820, height: 600 });
  await update({
    ...release,
    releaseNotes:
      '## 示例更新说明\n\n' + Array.from({ length: 35 }, (_, i) => `- 第 ${i + 1} 项体验改进`).join('\n'),
  });
  const dialog = page.getByRole('dialog', { name: 'YiSpace 更新' });
  await expect(dialog.getByRole('button', { name: /下载更新/ })).toBeVisible();
  expect(
    await dialog
      .locator('.release-notes-body')
      .evaluate((element) => element.scrollHeight > element.clientHeight),
  ).toBe(true);
  const box = await dialog.boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(600);
  await update({ status: 'error', retry: 'download', error: '下载未完成，请检查网络后重试。' });
  await dialog.getByRole('button', { name: /重新下载/ }).click();
  await expect(dialog.getByRole('progressbar', { name: '下载进度', exact: true })).toBeVisible();
});

test('switches fixed download routes, remembers the choice and exposes feedback', async () => {
  await update(release);
  await page.getByRole('button', { name: '稍后再说', exact: true }).click();
  await page.getByRole('button', { name: '设置菜单', exact: true }).click();
  await page.getByRole('button', { name: '关于与更新', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '设置', exact: true });
  await expect(settings.getByRole('heading', { name: '下载与更新' })).toBeVisible();
  await expect(settings.getByRole('radio', { name: '默认线路（推荐）' })).toBeChecked();
  await expect(settings).not.toContainText('cnb');
  await settings.getByRole('radio', { name: 'GitHub 备用' }).check();
  await expect(settings.getByRole('radio', { name: 'GitHub 备用' })).toBeChecked();
  await expect(settings).toContainText('github.com/ccnetcore/yi-space');
  await expect(settings.getByRole('textbox')).toHaveCount(0);
  await settings.getByRole('button', { name: '下载与历史版本', exact: true }).click();
  expect(await page.evaluate(() => (window as any).lastExternal)).toMatchObject({
    method: 'update.page',
    source: 'github',
  });
  await settings.getByRole('button', { name: '外观', exact: true }).click();
  await settings.getByRole('button', { name: '应用外观', exact: true }).click();
  expect(
    await page.evaluate(async () => (await (window as any).yispace.call('snapshot')).settings.updateSource),
  ).toBe('github');
  await settings.getByRole('button', { name: '下载与更新', exact: true }).click();
  await settings.getByRole('radio', { name: '默认线路（推荐）' }).check();
  await expect(settings).not.toContainText('github.com');
  await mkdir('.local/update-ui', { recursive: true });
  await settings.screenshot({ path: '.local/update-ui/sources-default.png', animations: 'disabled' });
  await update({ status: 'downloading' });
  await expect(settings.getByRole('radio', { name: 'GitHub 备用' })).toBeDisabled();
  await settings.getByRole('button', { name: '问题与反馈', exact: true }).click();
  await settings.getByRole('button', { name: '查看反馈与回复' }).click();
  expect(await page.evaluate(() => (window as any).lastExternal)).toMatchObject({
    method: 'link.open',
    input: 'https://github.com/ccnetcore/yi-space/issues',
  });
  await settings.screenshot({ path: '.local/update-ui/contact.png', animations: 'disabled' });
});
