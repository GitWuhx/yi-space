import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Snapshot } from '../../src/shared/types';

test('connections, QR states, daily logs and outside-click menu dismissal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 连接验收 '));
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const packaged = process.env.YISPACE_TEST_EXECUTABLE;
  let app = await launchTestElectron(
    packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
  );
  try {
    let page = await app.firstWindow();
    await expect(page.getByText('一个 AI 空间，装下所有可能。')).toBeVisible();
    await app.evaluate(() => {
      const original = globalThis.fetch;
      (globalThis as any).weixinFixtureStatus = 'wait';
      (globalThis as any).weixinInbox = [];
      globalThis.fetch = async (url: any, options?: any) => {
        const address = String(url);
        if (!address.startsWith('https://ilinkai.weixin.qq.com/')) return original(url, options);
        const body = address.includes('get_bot_qrcode')
          ? { qrcode: 'LOCAL-QR-FIXTURE', qrcode_img_content: 'https://weixin.qq.com/local-fixture' }
          : address.includes('get_qrcode_status')
            ? {
                status: (globalThis as any).weixinFixtureStatus,
                bot_token: 'PRIVATE-BOT-TOKEN',
                ilink_bot_id: 'fixture-bot',
                ilink_user_id: 'fixture-owner',
              }
            : { get_updates_buf: 'cursor', msgs: (globalThis as any).weixinInbox.splice(0) };
        return new Response(JSON.stringify(body), { status: 200 });
      };
    });
    await page.evaluate(async () => {
      await window.yispace.call('onboard.skip');
      const agent = await window.yispace.call<any>('agent.save', { name: '连接测试伙伴' });
      await window.yispace.call('conversation.direct', agent.id);
    });
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await expect(page.locator('.nav-menu')).toBeVisible();
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await expect(page.locator('.nav-menu')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '让对话，自然连接。' })).toBeVisible();
    await page.screenshot({ path: 'docs/verification/connections-empty-dark.png' });
    await page.getByRole('button', { name: '新增连接', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '新增连接' });
    await modal.getByRole('button', { name: /微信.*内置/ }).click();
    await expect(modal.getByRole('button', { name: '生成微信二维码' })).toBeDisabled();
    await modal.getByRole('button', { name: /连接测试伙伴.*单聊/ }).click();
    await modal.getByRole('button', { name: '生成微信二维码' }).click();
    await expect(page.getByAltText('微信连接二维码')).toBeVisible();
    await page.screenshot({ path: 'docs/verification/connections-qr-dark.png' });
    await app.evaluate(() => {
      (globalThis as any).weixinFixtureStatus = 'need_verifycode';
    });
    await expect(page.getByLabel('微信验证数字')).toBeVisible({ timeout: 10000 });
    await page.getByLabel('微信验证数字').fill('1234');
    await app.evaluate(() => {
      (globalThis as any).weixinFixtureStatus = 'confirmed';
    });
    await page.getByRole('button', { name: '确认验证', exact: true }).click();
    await expect(page.locator('.connection-state')).toContainText('已连接', { timeout: 10000 });
    await expect(page.getByText('剩余可推送 0 条')).toBeVisible();
    await app.evaluate(() => (globalThis as any).weixinInbox.push({
      message_id: 'refresh', message_type: 1, from_user_id: 'fixture-owner',
      context_token: 'fixture', item_list: [{ type: 2 }],
    }));
    await expect(page.getByText('剩余可推送 10 条')).toBeVisible({ timeout: 10000 });
    const snapshot = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(JSON.stringify(snapshot)).not.toContain('PRIVATE-BOT-TOKEN');
    expect(
      readFileSync(join(root, 'config', 'connections.bin')).includes(Buffer.from('PRIVATE-BOT-TOKEN')),
    ).toBe(false);
    await page.getByRole('button', { name: '暂停', exact: true }).click();
    await expect(page.locator('.connection-state')).toContainText('已暂停');
    await page.evaluate(async () => {
      const s = (await window.yispace.call<Snapshot>('snapshot')).settings;
      await window.yispace.call('settings.save', {
        workspaceRoot: s.workspaceRoot,
        concurrency: s.concurrency,
        theme: 'light',
        fontSize: s.fontSize,
      });
    });
    await page.screenshot({ path: 'docs/verification/connections-light.png' });
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '日志', exact: true }).click();
    await expect(page.getByText('诊断日志', { exact: true })).toBeVisible();
    await app.evaluate(
      ({ dialog }, directory) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [directory] })) as any;
      },
      join(root, '自选日志'),
    );
    await page.getByRole('button', { name: '更改位置', exact: true }).click();
    await expect(page.locator('.logs-path')).toContainText('自选日志');
    const logs = await page.evaluate(() => window.yispace.call<any>('logs.list'));
    expect(logs.retentionDays).toBe(7);
    expect(logs.files.length).toBeGreaterThan(0);
    const contents = logs.files
      .map((f: any) => readFileSync(join(logs.directory, f.name), 'utf8'))
      .join('\n');
    expect(contents).toContain('connection.connected');
    expect(contents).not.toContain('PRIVATE-BOT-TOKEN');
    expect(contents).not.toContain('1234');
    await page.screenshot({ path: 'docs/verification/log-settings-light.png' });
    await app.close();
    app = await launchTestElectron(
      packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
    );
    page = await app.firstWindow();
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await expect(page.locator('.connection-state')).toContainText('已暂停');
    const restored = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(restored.connections?.records[0].account).toBe('fixture-owner');
    expect(restored.settings.logsDirectory).toBe(join(root, '自选日志'));
    writeFileSync(
      'docs/verification/connections-and-logs.json',
      JSON.stringify(
        {
          version: snapshot.appVersion,
          packaged: !!packaged,
          localWeixinFixture: true,
          realWeixinVerified: false,
          outsideMenuDismissed: true,
          qrGenerated: true,
          verificationSupported: true,
          connectedAndPaused: true,
          credentialsEncryptedAndHidden: true,
          logLocationChanged: true,
          restartPreservesConnectionAndLogLocation: true,
          dailyLogs: logs.files.map((f: any) => f.name),
        },
        null,
        2,
      ),
    );
  } finally {
    await app.close();
  }
});
