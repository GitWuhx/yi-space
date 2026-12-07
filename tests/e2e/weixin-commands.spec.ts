import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Snapshot } from '../../src/shared/types';

test('WeChat answers questions and stops actual runtime; removal dialog and about shortcut', async () => {
  test.setTimeout(120000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 微信指令 '));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  let requests = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
      /* local fixture */
    }
    const n = ++requests;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, data: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const response = { id: `r${n}`, object: 'response', model: 'fixture', status: 'in_progress', output: [] };
    emit('response.created', { response });
    if (n > 2) {
      const timer = setInterval(() => res.write(': waiting\n\n'), 500);
      res.on('close', () => clearInterval(timer));
      return;
    }
    const item = {
      id: `f${n}`,
      call_id: `call${n}`,
      type: 'function_call',
      name: 'yibot_action',
      status: 'completed',
      arguments: JSON.stringify({ action: 'ask_user', text: n === 1 ? '需要哪个文件？' : '使用哪个日期？' }),
    };
    emit('response.output_item.added', {
      output_index: 0,
      item: { ...item, arguments: '', status: 'in_progress' },
    });
    emit('response.function_call_arguments.delta', {
      item_id: item.id,
      output_index: 0,
      delta: item.arguments,
    });
    emit('response.output_item.done', { output_index: 0, item });
    emit('response.completed', { response: { ...response, status: 'completed', output: [item] } });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const executable = process.env.YISPACE_TEST_EXECUTABLE;
  const app = await launchTestElectron(
    executable ? { executablePath: resolve(executable), args: [], env } : { args: [resolve('.')], env },
  );
  try {
    const page = await app.firstWindow();
    await expect(page.getByText('一个 AI 空间，装下所有可能。')).toBeVisible();
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as any;
      (globalThis as any).wxInput = [];
      (globalThis as any).wxOutput = [];
      const original = globalThis.fetch;
      globalThis.fetch = async (url: any, options?: any) => {
        const address = String(url);
        if (!address.startsWith('https://ilinkai.weixin.qq.com/')) return original(url, options);
        let body: any = {};
        if (address.includes('get_bot_qrcode'))
          body = { qrcode: 'fixture-qr', qrcode_img_content: 'https://weixin.qq.com/fixture' };
        else if (address.includes('get_qrcode_status'))
          body = {
            status: 'confirmed',
            bot_token: 'fixture-bot-key',
            ilink_bot_id: 'fixture-bot',
            ilink_user_id: 'fixture-owner',
          };
        else if (address.includes('getupdates'))
          body = { get_updates_buf: 'cursor', msgs: (globalThis as any).wxInput.splice(0) };
        else if (address.includes('sendmessage')) (globalThis as any).wxOutput.push(JSON.parse(options.body));
        return new Response(JSON.stringify(body), { status: 200 });
      };
    });
    const ids = await page.evaluate(
      async ({ baseUrl, workspace }) => {
        await window.yispace.call('provider.save', {
          name: 'LOCAL',
          baseUrl,
          apiKey: 'fixture-key',
          defaultModel: 'fixture',
          models: ['fixture'],
        });
        const agent = await window.yispace.call<any>('agent.save', {
          name: '微信指令伙伴',
          workspace,
          model: 'fixture',
          permissionMode: 'approval',
        });
        const conversation = await window.yispace.call<any>('conversation.direct', agent.id);
        const connectionId = await window.yispace.call<string>('connection.create', {
          kind: 'weixin',
          name: '指令测试',
          conversationId: conversation.id,
        });
        await window.yispace.call('connection.login', connectionId);
        return { conversationId: conversation.id, connectionId };
      },
      { baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, workspace },
    );
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await expect.poll(async () => (await snapshot()).connections?.records[0].status).toBe('connected');
    const send = (id: string, text: string) =>
      app.evaluate(
        ({}, { id, text }) => {
          (globalThis as any).wxInput.push({
            message_id: id,
            from_user_id: 'fixture-owner',
            message_type: 1,
            context_token: 'fixture-context',
            item_list: [{ type: 1, text_item: { text } }],
          });
        },
        { id, text },
      );
    await send('start', '请执行文件验证');
    await expect
      .poll(async () => (await snapshot()).interactions.filter((i) => i.state === 'pending').length, {
        timeout: 30000,
      })
      .toBe(1);
    const first = (await snapshot()).interactions[0];
    await expect
      .poll(() => app.evaluate(() => JSON.stringify((globalThis as any).wxOutput)))
      .toContain('直接发送文字');
    expect(await app.evaluate(() => JSON.stringify((globalThis as any).wxOutput))).toContain('需要哪个文件');
    expect(existsSync(join(workspace, 'approved.txt'))).toBe(false);
    await send('approve', 'sample.txt');
    await expect.poll(() => requests, { timeout: 60000 }).toBe(2);
    await expect
      .poll(async () => (await snapshot()).interactions.filter((i) => i.state === 'pending').length)
      .toBe(1);
    await send('approve', 'sample.txt'); // A duplicated remote id must not answer the next question.
    expect(requests).toBe(2);
    expect(existsSync(join(workspace, 'denied.txt'))).toBe(false);
    await send('reject', '2026-11-13');
    await expect.poll(() => requests, { timeout: 20000 }).toBe(3);
    await send('stop', '/stop');
    await expect.poll(async () => (await snapshot()).runs[0].status, { timeout: 20000 }).toBe('cancelled');
    const final = await snapshot();
    expect(final.interactions.map((i) => (i.answer as any)?.text)).toEqual(['sample.txt', '2026-11-13']);
    expect(final.conversations.find((c) => c.id === ids.conversationId)?.commandGrants ?? []).toHaveLength(0);
    expect(existsSync(join(workspace, 'denied.txt'))).toBe(false);
    expect(final.messages.filter((m) => m.source?.kind === 'weixin' && m.sender === 'user')).toHaveLength(1);
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '关于与更新', exact: true }).click();
    await expect(page.locator('.about-brand')).toBeVisible();
    await page.getByRole('button', { name: '关闭面板', exact: true }).click();
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await expect(page.getByRole('heading', { name: '停止执行', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '移除连接', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '移除连接', exact: true });
    expect(
      await modal.locator('.connection-remove-body').evaluate((el) => getComputedStyle(el).padding),
    ).toBe('24px');
    await page.screenshot({ path: 'docs/verification/remove-connection-0.1.26.png' });
    await modal.getByRole('button', { name: '取消', exact: true }).click();
    expect((await snapshot()).connections?.records).toHaveLength(1);
    writeFileSync(
      `docs/verification/${executable ? 'packaged-' : ''}weixin-commands-0.1.26.json`,
      JSON.stringify(
        {
          version: final.appVersion,
          packaged: !!executable,
          localWeixinAndResponsesFixtures: true,
          realWeixinVerified: false,
          questionAnswered: true,
          deniedFileAbsent: true,
          stopCancelledRun: true,
          duplicateAnswerIgnored: true,
          noPersistentGrant: true,
          commandsNeverPromptModel: true,
          aboutShortcut: true,
          removalPadding: true,
        },
        null,
        2,
      ),
    );
  } finally {
    await app.close().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
