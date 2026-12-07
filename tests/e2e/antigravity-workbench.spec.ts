import { expect, test } from '@playwright/test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { LocalTools } from '../../src/main/local-tools';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';
import { launchTestElectron } from './launch-electron';
import { createProject, projectChoice } from './terminal-project-helpers';

test('Antigravity native ACP and terminal keep the same history in both directions', async () => {
  const { agy } = await new LocalTools().inspect();
  test.skip(!agy, 'Requires a local Antigravity CLI');
  const profile = mkdtempSync(join(tmpdir(), 'YiSpace Antigravity '));
  const data = join(profile, 'data');
  const workspace = join(profile, '工作区');
  mkdirSync(workspace);
  const store = new Store(data);
  store.mutate(s => { s.settings.onboarded = true; });
  store.close();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !['PATH', 'ELECTRON_RUN_AS_NODE'].includes(key.toUpperCase()))) as Record<string, string>;
  // Exercise a real request error without requiring a quota or a reachable provider.
  const app = await launchTestElectron({ args: [resolve('dist/main/index.js')], env: {
    ...env, Path: dirname(agy!) + delimiter + process.env.PATH,
    USERPROFILE: profile, HOME: profile, YISPACE_DATA_DIR: data,
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: 'localhost,127.0.0.1',
  } });
  try {
    const page = await app.firstWindow();
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await createProject(page, '原生 ACP', workspace);
    await projectChoice(page, '原生 ACP', '桌面端', 'Antigravity CLI');
    const desktop = page.getByRole('region', { name: 'Antigravity CLI ACP 工作区' });
    const input = desktop.getByLabel('ACP 编程指令');
    await expect.poll(async () => (await snapshot()).terminals[0]?.sessionId, { timeout: 20000 }).toBeTruthy();
    const record = (await snapshot()).terminals[0];
    await input.fill('Reply OK');
    await input.press('Enter');
    await expect(desktop.getByRole('alert')).toBeVisible({ timeout: 20000 });
    await expect.poll(async () => (await snapshot()).terminalProcesses[0]?.turnStatus).toBe('failed');
    await page.getByRole('button', { name: '切换到终端' }).click();
    await expect.poll(async () => (await snapshot()).terminalProcesses[0]?.command, { timeout: 15000 }).toBe('agy --conversation ' + record.sessionId + ' --dangerously-skip-permissions');
    await page.getByRole('button', { name: '切换到桌面端' }).click();
    await expect(desktop.getByRole('alert')).toBeVisible({ timeout: 15000 });
    expect((await snapshot()).terminals[0]).toMatchObject({ id: record.id, engine: 'antigravity', sessionId: record.sessionId });

    await projectChoice(page, '原生 ACP', '终端', 'Antigravity CLI');
    await expect.poll(async () => (await snapshot()).terminalProcesses[1]?.command).toBe('agy --dangerously-skip-permissions');
    await page.getByRole('button', { name: '切换到桌面端' }).click();
    await expect.poll(async () => (await snapshot()).terminals[1]?.sessionId, { timeout: 15000 }).toBeTruthy();
    const second = (await snapshot()).terminals[1];
    expect(second.sessionId).not.toBe(record.sessionId);
    expect(second.mode).toBe('acp');

    // Remove the YiSpace record, then reopen the CLI's retained history by its native ID.
    await page.evaluate(id => window.yispace.call('terminal.delete', id), record.id);
    await projectChoice(page, '原生 ACP', '从终端恢复', 'Antigravity CLI');
    const restore = page.getByRole('dialog', { name: '恢复 Antigravity CLI 会话 · 原生 ACP' });
    await restore.getByLabel('恢复会话 ID').fill(record.sessionId!);
    await restore.getByRole('button', { name: '恢复并打开' }).click();
    await expect.poll(async () => (await snapshot()).terminalProcesses[1]?.command, { timeout: 15000 }).toBe('agy --conversation ' + record.sessionId + ' --dangerously-skip-permissions');
    await page.getByRole('button', { name: '切换到桌面端' }).click();
    await expect(page.getByRole('region', { name: 'Antigravity CLI ACP 工作区' }).filter({ visible: true }).getByText('Reply OK', { exact: true })).toBeVisible({ timeout: 15000 });
  } finally {
    await app.close();
  }
});
