import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import { hoverDockGuide } from './terminal-project-helpers';
import { launchTestElectron } from './launch-electron';

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('Layout element has no bounding box');
  return bounds;
}

async function resizeWithMouse(page: Page, divider: Locator, axis: 'x' | 'y') {
  const split = divider.locator('..');
  const parent = await box(split);
  const handle = await box(divider);
  const size = axis === 'x' ? 'width' : 'height';
  const span = axis === 'x' ? 'height' : 'width';
  expect(handle[span]).toBeCloseTo(parent[span], 0);
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  expect(await divider.evaluate((el, { x, y }) => el === document.elementFromPoint(x, y), { x, y })).toBe(true);
  const first = split.locator(':scope > .dock-child').first();
  const second = split.locator(':scope > .dock-child').last();
  const before = [(await box(first))[size], (await box(second))[size]];
  const delta = Math.round(parent[size] * 0.12);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + (axis === 'x' ? delta : 0), y + (axis === 'y' ? delta : 0), { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await box(first))[size]).toBeCloseTo(before[0] + delta, 0);
  await expect.poll(async () => (await box(second))[size]).toBeCloseTo(before[1] - delta, 0);
}

test('long ACP conversations stay inside resizable dock panes', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'YiSpace dock '));
  const data = join(workspace, 'data');
  const store = new Store(data);
  const ids = ['left', 'right', 'third'];
  store.mutate(state => {
    state.settings.onboarded = true;
    state.terminalProjects.push({ id: 'project', name: '分屏项目', workspace });
    for (const id of ids) {
      state.terminals.push({ id, name: id, workspace, projectId: 'project', engine: 'codex', mode: 'acp', createdAt: 1, updatedAt: 1 });
    }
    state.settings.terminalTabs = { ids, selected: 'right' };
  });
  store.close();

  // Supply long transcripts at the IPC boundary so layout tests never launch a real agent.
  const boot = join(workspace, 'boot.cjs');
  writeFileSync(boot, `const { app, ipcMain } = require('electron');
    app.setAsDefaultProtocolClient = () => false;
    const handle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = (channel, listener) => handle(channel, (event, method, id) => {
      if (channel === 'yispace:call' && ['terminal.acp.open', 'terminal.acp.state'].includes(method)) {
        const entries = Array.from({length: 40}, (_, i) => ({
          id: String(i), kind: i % 2 ? 'assistant' : 'user', text: id + ' · 第 ' + i + ' 条会话记录'
        }));
        return { ok: true, value: { entries, queued: [], queuePaused: false, permissions: [], working: false, connected: true } };
      }
      return listener(event, method, id);
    });
    require(${JSON.stringify(resolve('dist/main/index.js'))});`);
  const env: NodeJS.ProcessEnv = { ...process.env, YISPACE_DATA_DIR: data, CODEX_HOME: join(workspace, 'codex') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [boot], env: env as Record<string, string> });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1480, 940));
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const panes = page.locator('.dock-group');
    const tab = (id: string) => page.getByRole('tab', { name: new RegExp('^' + id) });
    const transcript = panes.locator('.acp-transcript');
    const distanceFromBottom = () => transcript.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    await expect(panes.locator('.acp-user')).toHaveCount(20);
    await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
    await transcript.evaluate(el => { el.scrollTop = 100; });
    await expect(panes.getByRole('button', { name: '滚动到底部' })).toBeVisible();
    await tab('left').click();
    await tab('right').click();
    await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
    await tab('left').click();
    await tab('right').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '向右分屏' }).click();
    await expect(panes).toHaveCount(2);
    await expect(panes.first().locator('.acp-user')).toHaveCount(20);
    const divider = page.getByRole('separator', { name: '调整分屏大小' });
    await resizeWithMouse(page, divider, 'x');
    for (const pane of await panes.all()) {
      const transcript = pane.locator('.acp-transcript');
      await expect(pane.locator('.acp-user')).toHaveCount(20);
      expect(await transcript.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
      await expect(pane.getByRole('tab', { selected: true })).toBeInViewport({ ratio: 1 });
      await expect(pane.getByLabel('ACP 编程指令')).toBeInViewport({ ratio: 1 });
    }
    const right = panes.filter({ has: tab('right') });
    const third = panes.filter({ has: tab('third') });
    await right.getByLabel('ACP 编程指令').fill('分屏草稿');

    const guide = await hoverDockGuide(page, tab('third'), right, 'bottom');
    await expect(guide).toHaveAttribute('data-active', 'true');
    await expect(right.locator('.dock-guides-pane [data-dock-side]')).toHaveCount(5);
    await expect(page.locator('.dock-guides-workspace [data-dock-side]')).toHaveCount(4);
    await expect(right.locator('.dock-preview.bottom')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('dock-guides.png') });
    await page.mouse.up();
    await expect(panes).toHaveCount(3);
    await expect(page.locator('.dock-guides, .dock-preview')).toHaveCount(0);
    const horizontal = divider.and(page.locator('[aria-orientation="horizontal"]'));
    await resizeWithMouse(page, horizontal, 'y');
    expect((await box(third)).x).toBeCloseTo((await box(right)).x, 0);
    expect((await box(third)).y).toBeGreaterThan((await box(right)).y);
    await expect(right.getByLabel('ACP 编程指令')).toHaveValue('分屏草稿');
    await page.screenshot({ path: test.info().outputPath('dock-resized.png') });

    // This drop must span both existing columns, including when its source group becomes empty.
    const edge = await hoverDockGuide(page, tab('third'), right, 'top', 'workspace');
    await expect(edge).toHaveAttribute('data-active', 'true');
    await expect(page.locator('.workspace-dock > .dock-preview.top')).toBeVisible();
    await page.mouse.up();
    await expect(panes).toHaveCount(3);
    expect((await box(third)).width).toBeCloseTo((await box(page.locator('.workspace-dock'))).width, 0);
    expect((await box(third)).y).toBeLessThan((await box(right)).y);

    await hoverDockGuide(page, tab('third'), right, 'center');
    await page.mouse.up();
    await expect(panes).toHaveCount(2);
    await expect(right.getByRole('tab', { selected: true })).toContainText('third');
    await tab('right').click();
    await expect(right.getByLabel('ACP 编程指令')).toHaveValue('分屏草稿');
  } finally {
    await app.close();
  }
});
