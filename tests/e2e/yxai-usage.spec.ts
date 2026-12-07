import { launchTestElectron } from './launch-electron';
import { expect, test } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('shows account-scoped Yx usage, reuses its encrypted key and opens the corresponding product', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-yx-usage-'));
  const data = join(root, 'data');
  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(
    bootstrap,
    `
    const { app, shell } = require('electron');
    app.setPath('userData', ${JSON.stringify(join(root, 'profile'))});
    app.setAsDefaultProtocolClient = () => false;
    global.fixture = { initializations: 0, emptyPlan: false, creditFailure: false, links: [] };
    shell.openExternal = async url => { fixture.links.push(url); };
    global.fetch = async (url, init) => {
      if (url === 'https://yxai.chat/prod-api/ai-chat/model') return Response.json([]);
      const prefix = 'https://yxai.chat/open/skills/';
      if (!url.startsWith(prefix)) throw Error('unexpected origin');
      const path = url.slice(prefix.length);
      const auth = new Headers(init.headers).get('authorization');
      if (path === 'key/fixture-api' && auth === null) {
        fixture.initializations++;
        return new Response('fixture-skills');
      }
      if (auth !== 'Bearer fixture-skills') return new Response(null, { status: 403 });
      if (path === 'usage-statistics/premium-token-usage') return fixture.creditFailure
        ? new Response(null, { status: 503 })
        : Response.json({ premiumTotalTokens: 50000, premiumUsedTokens: 10000, premiumRemainingTokens: 40000 });
      if (path === 'codingPlan/usage') return Response.json(fixture.emptyPlan ? {status:'None'} : {
        status: 'Pro', planCode: 'Pro', remainingQuota: 90, totalQuota: 100, weeklyRemainingQuota: 40,
        weeklyTotalQuota: 1000, refreshMinutes: 480,
      });
      throw Error('unexpected path');
    };
    require(${JSON.stringify(resolve('dist/main/index.js'))});
  `,
  );
  const env = { ...process.env, YISPACE_DATA_DIR: data };
  delete (env as NodeJS.ProcessEnv).ELECTRON_RUN_AS_NODE;
  const launch = () => launchTestElectron({ args: [bootstrap], env: env as Record<string, string> });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await expect(page.getByRole('button', { name: '跳过登录，直接进入' })).toBeVisible();
    const save = (baseUrl: string) =>
      page.evaluate(
        (baseUrl) =>
          window.yispace.call('provider.save', {
            name: 'fixture',
            baseUrl,
            apiKey: 'fixture-api',
            models: ['gpt-fixture'],
            defaultModel: 'gpt-fixture',
          }),
        baseUrl,
      );
    await save('https://yxai.chat/v1');
    const skillsFile = join(data, 'config', 'yxai-skills.bin');
    await expect(page.getByRole('button', { name: '剩余尊享积分 4.00万' })).toBeVisible();
    expect(await app.evaluate(() => (globalThis as any).fixture.initializations)).toBe(1);
    expect(readFileSync(skillsFile).includes(Buffer.from('fixture-skills'))).toBe(false);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    const plan = page.getByRole('button', { name: 'CodingPlan · 当前可用 40%' });
    await expect(plan).toBeVisible();
    expect(await app.evaluate(() => (globalThis as any).fixture.initializations)).toBe(0);
    await expect(page.getByRole('button', { name: '数据目录', exact: true })).toHaveCount(0);
    await plan.click();
    await expect(page.getByText('剩余 90%')).toBeVisible();
    await expect(page.getByText('剩余 4%', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(plan).toBeFocused();
    await app.evaluate(() => {
      (globalThis as any).fixture.creditFailure = true;
    });
    await page.getByRole('button', { name: '剩余尊享积分 4.00万' }).click();
    await expect(page.getByText('已用 / 总积分')).toHaveCount(0);
    await expect(page.locator('.yx-usage-row')).toHaveText('剩余尊享积分4.00万');
    await expect(page.getByRole('status')).toContainText('503');
    await app.evaluate(() => {
      (globalThis as any).fixture.creditFailure = false;
    });
    await page.getByRole('button', { name: '刷新用量' }).click();
    await expect(page.getByRole('status')).toHaveCount(0);
    await page.getByRole('button', { name: '尊享积分详情' }).click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).fixture.links))
      .toContain('https://yxai.chat/console/premium');
    await app.evaluate(() => {
      (globalThis as any).fixture.emptyPlan = true;
    });
    await plan.click();
    await expect(page.getByRole('button', { name: 'CodingPlan · 未开通' })).toBeVisible();
    await expect
      .poll(() => app.evaluate(() => (globalThis as any).fixture.links))
      .toContain('https://yxai.chat/coding-plan');
    await save('https://example.invalid/v1');
    await expect(page.getByRole('group', { name: '产品用量' })).toHaveCount(0);
    expect(existsSync(skillsFile)).toBe(false);
    const refused = await page.evaluate(async () => {
      const { provider } = await window.yispace.call<import('../../src/shared/types').Snapshot>('snapshot');
      return window.yispace
        .call('provider.usage', { revision: provider.revision, product: 'credits' })
        .catch((e) => e.message);
    });
    expect(refused).toContain('当前供应商未启用');
  } finally {
    await app.close();
  }
});
