import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Snapshot } from '../../src/shared/types';

test('contact effort defaults to medium, saves from avatar/form, persists and reaches actual model requests', async () => {
  test.setTimeout(100000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace reasoning settings '));
  const requests: any[] = [];
  let releaseFirst: (() => void) | undefined;
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    requests.push(body);
    const n = requests.length;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, fields: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    const response = {
      id: `r${n}`,
      object: 'response',
      model: body.model,
      status: 'in_progress',
      output: [],
    };
    emit('response.created', { response });
    const finish = () => {
      const item = {
        id: `m${n}`,
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: `已完成第 ${n} 次请求`, annotations: [] }],
      };
      emit('response.output_item.added', { output_index: 0, item });
      emit('response.output_item.done', { output_index: 0, item });
      emit('response.completed', { response: { ...response, status: 'completed', output: [item] } });
      res.end();
    };
    if (n === 1) releaseFirst = finish;
    else finish();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const executable = process.env.YISPACE_TEST_EXECUTABLE;
  const launch = () =>
    launchTestElectron(
      executable ? { executablePath: resolve(executable), args: [], env } : { args: [resolve('.')], env },
    );
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as any;
    });
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await page.getByRole('button', { name: '跳过登录，直接进入' }).click();
    await page.evaluate(
      async (baseUrl) => {
        await window.yispace.call('provider.save', {
          name: 'fixture',
          baseUrl,
          apiKey: 'reasoning-fixture',
          models: ['gpt-6.1-sol', 'gpt-6-sol'],
          defaultModel: 'gpt-6.1-sol',
        });
      },
      `http://127.0.0.1:${(server.address() as any).port}/v1`,
    );
    const initial = await snapshot();
    expect(initial.agents.every((a) => a.reasoningEffort === 'medium')).toBe(true);
    const agent = initial.agents.find((a) => a.presetId === 'engineer')!;
    await page.getByRole('button', { name: '通讯录', exact: true }).click();
    await page.locator('.sidebar-list .list-item').filter({ hasText: agent.name }).click();
    await page.getByRole('button', { name: `${agent.name}头像`, exact: true }).click();
    const card = () => page.getByRole('dialog', { name: `${agent.name}的资料`, exact: true });
    await expect(card().getByLabel('思考等级', { exact: true })).toHaveValue('medium');
    await expect(card().getByLabel('资料模型', { exact: true })).toHaveValue('gpt-6.1-sol');
    await expect(card()).toHaveCSS('opacity', '1');
    await page.screenshot({
      path: 'docs/verification/agent-reasoning-dark-0.1.28.png',
      animations: 'disabled',
    });
    await card().getByRole('button', { name: '发消息', exact: true }).click();
    const send = async (text: string) => {
      await page.getByLabel('消息输入').fill(text);
      await page.getByRole('button', { name: '发送', exact: true }).click();
    };
    await send('使用默认中等等级回复');
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0].reasoning.effort).toBe('medium');
    await page
      .getByRole('button', { name: `${agent.name}头像`, exact: true })
      .last()
      .click();
    await card().getByLabel('思考等级', { exact: true }).selectOption('high');
    await expect
      .poll(async () => (await snapshot()).agents.find((a) => a.id === agent.id)?.reasoningEffort)
      .toBe('high');
    expect((await snapshot()).runs[0].reasoningEffort).toBe('medium');
    expect(
      (await snapshot()).agents.filter((a) => a.id !== agent.id).every((a) => a.reasoningEffort === 'medium'),
    ).toBe(true);
    await page.keyboard.press('Escape');
    releaseFirst!();
    releaseFirst = undefined;
    await expect.poll(async () => (await snapshot()).runs[0].status).toBe('completed');
    await send('第二次使用深入等级');
    await expect.poll(async () => (await snapshot()).runs[1]?.status).toBe('completed');
    expect(requests[1].reasoning.effort).toBe('high');
    await page
      .getByRole('button', { name: `${agent.name}头像`, exact: true })
      .last()
      .click();
    await card().getByLabel('资料模型', { exact: true }).selectOption('gpt-6-sol');
    await expect
      .poll(async () => (await snapshot()).agents.find((a) => a.id === agent.id)?.model)
      .toBe('gpt-6-sol');
    await card().getByRole('button', { name: '修改资料', exact: true }).click();
    await expect(page.getByLabel('思考等级', { exact: true })).toHaveValue('high');
    await page.getByLabel('思考等级', { exact: true }).selectOption('max');
    await page.getByRole('button', { name: '保存联系人', exact: true }).click();
    const saved = (await snapshot()).agents.find((a) => a.id === agent.id)!;
    expect(saved.reasoningEffort).toBe('max');
    expect(saved.personality).toBe(agent.personality);
    expect(saved.model).toBe('gpt-6-sol');
    const invalid = await page.evaluate(async (id) => {
      try {
        await window.yispace.call('agent.configure', { id, reasoningEffort: 'invalid' });
        return false;
      } catch {
        return true;
      }
    }, agent.id);
    expect(invalid).toBe(true);
    await app.close();
    app = await launch();
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as any;
    });
    page = await app.firstWindow();
    await expect(page.getByRole('button', { name: '聊天', exact: true })).toBeVisible();
    const reopened = (await snapshot()).agents.find((a) => a.id === agent.id)!;
    expect(reopened.reasoningEffort).toBe('max');
    await page.locator('.conversation-list .list-item').filter({ hasText: agent.name }).click();
    await send('重启后使用最高等级');
    await expect.poll(async () => (await snapshot()).runs[2]?.status).toBe('completed');
    expect(requests[2].reasoning.effort).toBe('max');
    expect(requests[2].model).toBe('gpt-6-sol');
    await page
      .getByRole('button', { name: `${agent.name}头像`, exact: true })
      .last()
      .click();
    await card().getByLabel('思考等级', { exact: true }).selectOption('medium');
    await expect
      .poll(async () => (await snapshot()).agents.find((a) => a.id === agent.id)?.reasoningEffort)
      .toBe('medium');
    await page.evaluate(async () => {
      const s = (await window.yispace.call<Snapshot>('snapshot')).settings;
      await window.yispace.call('settings.save', {
        workspaceRoot: s.workspaceRoot,
        concurrency: s.concurrency,
        theme: 'light',
        fontSize: s.fontSize,
      });
    });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ width: 940, height: 620 }),
    );
    expect(
      await card().evaluate((el) => {
        const b = el.getBoundingClientRect();
        return b.bottom <= innerHeight && b.right <= innerWidth;
      }),
    ).toBe(true);
    await expect(card()).toHaveCSS('opacity', '1');
    await card().evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((a) => a.finished));
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    });
    await page.screenshot({
      path: 'docs/verification/agent-reasoning-light-0.1.28.png',
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
    await send('改回中等后继续');
    await expect.poll(async () => (await snapshot()).runs[3]?.status).toBe('completed');
    expect(requests.map((r) => r.reasoning.effort)).toEqual(['medium', 'high', 'max', 'medium']);
    await page
      .getByRole('button', { name: `${agent.name}头像`, exact: true })
      .last()
      .click();
    await card().getByLabel('思考等级', { exact: true }).selectOption('none');
    await expect
      .poll(async () => (await snapshot()).agents.find((a) => a.id === agent.id)?.reasoningEffort)
      .toBe('none');
    await page.keyboard.press('Escape');
    await send('这次关闭额外思考');
    await expect.poll(async () => (await snapshot()).runs[4]?.status).toBe('completed');
    expect(requests[4].reasoning.effort).toBe('none');
    writeFileSync(
      'docs/verification/agent-reasoning-0.1.28.json',
      JSON.stringify(
        {
          version: (await snapshot()).appVersion,
          packaged: !!executable,
          localResponsesFixture: true,
          effortRequests: requests.map((r) => r.reasoning.effort),
          defaultMedium: true,
          independentContacts: true,
          activeRunUnchanged: true,
          avatarAndFormEditing: true,
          restartPersistence: true,
          invalidEffortRejected: true,
        },
        null,
        2,
      ),
    );
  } finally {
    releaseFirst?.();
    await app.close().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
