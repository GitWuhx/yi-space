import { launchTestElectron } from './launch-electron';
import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { Snapshot } from '../../src/shared/types';

test('creates a capped schedule and opens its completed turn from history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-schedule-'));
  let calls = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
      /* drain local request */
    }
    if (!req.url?.endsWith('/responses')) {
      res.writeHead(404).end();
      return;
    }
    calls++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (type: string, fields: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    const response = {
      id: 'schedule-response',
      object: 'response',
      model: 'fixture',
      output: [],
      status: 'in_progress',
    };
    const message = {
      id: 'schedule-answer',
      type: 'message',
      role: 'assistant',
      content: [],
      status: 'in_progress',
    };
    event('response.created', { response });
    event('response.output_item.added', { output_index: 0, item: message });
    const text = '定时检查完成';
    event('response.output_text.delta', {
      output_index: 0,
      content_index: 0,
      item_id: message.id,
      delta: text,
    });
    const done = {
      ...message,
      status: 'completed',
      content: [{ type: 'output_text', text, annotations: [] }],
    };
    event('response.output_item.done', { output_index: 0, item: done });
    event('response.completed', { response: { ...response, status: 'completed', output: [done] } });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fixture port missing');
  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(
    bootstrap,
    `const {app}=require('electron');app.setPath('userData',${JSON.stringify(join(root, 'profile'))});app.setAsDefaultProtocolClient=()=>false;require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env: Record<string, string> = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<
    string,
    string
  >;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [bootstrap], env });
  try {
    const page = await app.firstWindow();
    await expect(page.getByRole('button', { name: '跳过登录，直接进入' })).toBeVisible();
    await page.evaluate(
      (baseUrl) =>
        window.yispace.call('provider.save', {
          name: 'local',
          baseUrl,
          apiKey: 'schedule-fixture',
          models: ['fixture'],
          defaultModel: 'fixture',
        }),
      `http://127.0.0.1:${address.port}/v1`,
    );
    const ordinary = await page.evaluate(async () => {
      const snapshot = await window.yispace.call<Snapshot>('snapshot');
      return window.yispace.call<{id: string}>('conversation.direct', snapshot.agents[0].id);
    });
    const rows = page.locator('.conversation-list [data-conversation-id]');
    await page.locator(`[data-conversation-id="${ordinary.id}"] .conversation-open`).click();
    await page.getByRole('button', { name: '定时任务', exact: true }).click();
    await page.getByRole('button', { name: '创建定时任务' }).click();
    const dialog = page.getByRole('dialog', { name: '创建定时任务' });
    await dialog.getByLabel('任务名称').fill('测试巡检');
    await dialog.getByLabel('任务内容').fill('请检查当前时间');
    await dialog.getByLabel('首次执行时间').fill('2025-01-01T09:00');
    await dialog.getByLabel('执行频率').selectOption('repeat');
    await dialog.getByLabel('最大执行次数').fill('1');
    await dialog.getByLabel('执行会话').selectOption('shared');
    await dialog.getByRole('button', { name: '创建任务' }).click();
    await expect(page.locator('.schedule-history')).toContainText('已完成', { timeout: 35000 });
    await expect(page.locator('.schedule-detail')).toContainText('1 / 1');
    await page.getByRole('button', { name: '查看会话' }).click();
    await expect(page.locator('.message-list')).toContainText('定时检查完成');
    const header = page.locator('.schedule-chat-header');
    await expect(header).toContainText('测试巡检');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('测试巡检');
    await header.getByRole('button', {name: '退出定时任务会话'}).click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toHaveAttribute('data-conversation-id', ordinary.id);
    await expect(rows).toHaveClass(/selected/);
    const schedules = page.getByRole('button', { name: '定时任务', exact: true });
    await schedules.click();
    await page.getByRole('button', {name: /^测试巡检/}).click();
    await expect(header).toContainText('测试巡检');
    await page.evaluate(async () => {
      const snapshot = await window.yispace.call<Snapshot>('snapshot');
      return window.yispace.call('schedule.create', {
        name:'稍后执行', agentId:snapshot.agents[0].id, prompt:'下一轮', mode:'separate',
        nextAt:Date.now()+86400000, intervalMinutes:0, maxRuns:1,
      });
    });
    await schedules.click();
    await page.getByRole('button', {name:/^稍后执行/}).click();
    await expect(header).toContainText('稍后执行');
    await expect(rows).toHaveCount(0);
    await expect(page.getByText('该定时任务暂无会话')).toBeVisible();
    await header.getByRole('button', {name: '退出定时任务会话'}).click();
    await expect(rows).toHaveAttribute('data-conversation-id', ordinary.id);
    expect(calls).toBe(1);
  } finally {
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
