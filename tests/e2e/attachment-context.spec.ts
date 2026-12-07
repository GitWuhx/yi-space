import { launchTestElectron } from './launch-electron';
import { test, expect, type ElectronApplication } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fixturePdf, fixtureOffice } from '../document-fixtures';

test('PDF and Office context, cold follow-up, clipboard actions and compact conversation rows', async () => {
  test.setTimeout(120000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 正文 '));
  const pdf = join(root, '输入.pdf');
  writeFileSync(pdf, fixturePdf());
  const docx = join(root, '输入.docx');
  writeFileSync(
    docx,
    fixtureOffice({
      'word/document.xml':
        '<w:document><w:body><w:p><w:r><w:t>DOCX_CONTEXT_SENTINEL</w:t></w:r></w:p></w:body></w:document>',
    }),
  );
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, fields: any) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    const response = {
      id: `r${requests.length}`,
      object: 'response',
      model: body.model,
      status: 'in_progress',
      output: [],
    };
    emit('response.created', { response });
    const item = {
      id: `m${requests.length}`,
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [
        {
          type: 'output_text',
          text: '附件正文已到达测试服务。\n\n```text\n可复制的代码内容\n```',
          annotations: [],
        },
      ],
    };
    emit('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress' } });
    emit('response.output_item.done', { output_index: 0, item });
    emit('response.completed', { response: { ...response, status: 'completed', output: [item] } });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const packaged = process.env.YISPACE_TEST_EXECUTABLE;
  const launch = () =>
    launchTestElectron(
      packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
    );
  let app: ElectronApplication | undefined;
  try {
    app = await launch();
    let page = await app.firstWindow();
    await page.getByText('跳过登录，直接进入').click();
    const agent = await page.evaluate(
      async (baseUrl) => {
        await window.yispace.call('provider.save', {
          name: 'LOCAL FIXTURE',
          baseUrl,
          apiKey: 'fixture-only',
          models: ['fixture'],
          defaultModel: 'fixture',
        });
        const a = await window.yispace.call<any>('agent.save', {
          name: '正文伙伴',
          model: 'fixture',
          permissionMode: 'approval',
        });
        await window.yispace.call('conversation.direct', a.id);
        return a;
      },
      `http://127.0.0.1:${(server.address() as any).port}/v1`,
    );
    await page.locator('.sidebar-list .list-item').first().click();
    const row = (await page.locator('.sidebar-list .list-item').first().boundingBox())!;
    expect(row.height).toBeLessThanOrEqual(66);
    await app!.evaluate(
      ({ dialog }, paths) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
      },
      [pdf, docx],
    );
    await page.getByRole('button', { name: '添加图片或文件' }).click();
    await expect(page.locator('.draft-file-card')).toHaveCount(2, { timeout: 20000 });
    await expect(page.locator('.draft-files')).toContainText('正文已就绪');
    const before = await page.evaluate(() => window.yispace.call<any>('snapshot'));
    expect(before.attachments.map((a: any) => a.context.status)).toEqual(['ready', 'ready']);
    const parsed = before.attachments.find((a: any) => a.name.endsWith('.pdf'));
    expect(readFileSync(parsed.context.textPath, 'utf8')).toContain('PDF_CONTEXT_SENTINEL');
    expect(parsed.context.images).toHaveLength(1);
    await page.getByLabel('消息输入').fill('请读取文件正文');
    await page.screenshot({ path: 'docs/verification/attachment-context-ready.png' });
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect.poll(() => requests.length).toBe(1);
    expect(JSON.stringify(requests[0])).toContain('PDF_CONTEXT_SENTINEL');
    expect(JSON.stringify(requests[0])).toContain('DOCX_CONTEXT_SENTINEL');
    expect(JSON.stringify(requests[0])).toContain('data:image/png;base64,');
    await expect(page.getByText('附件正文已到达测试服务。', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '一次性放行', exact: true })).toHaveCount(0);
    await expect
      .poll(async () => {
        const s = await page.evaluate(() => window.yispace.call<any>('snapshot'));
        return s.runs.at(-1)?.status;
      })
      .toBe('completed');

    await app!.evaluate(async ({ clipboard, ClipboardItem }) => {
      (globalThis as any).copyBackup = await Promise.all(
        (await clipboard.read()).map(
          async (i) =>
            new ClipboardItem(
              Object.fromEntries(await Promise.all(i.types.map(async (t) => [t, await i.getType(t)]))),
            ),
        ),
      );
    });
    try {
      await page.getByRole('button', { name: '复制消息', exact: true }).last().click();
      expect(await app!.evaluate(({ clipboard }) => clipboard.readText())).toContain(
        '附件正文已到达测试服务',
      );
      await page.getByRole('button', { name: '复制代码', exact: true }).click();
      expect(await app!.evaluate(({ clipboard }) => clipboard.readText())).toBe('可复制的代码内容\n');
      await page.getByLabel('消息输入').fill('待发送草稿');
      await expect(page.getByRole('button', { name: '复制输入内容', exact: true })).toHaveCount(0);
    } finally {
      await app!.evaluate(async ({ clipboard }) => {
        await clipboard.write((globalThis as any).copyBackup);
        delete (globalThis as any).copyBackup;
      });
    }
    await page.getByLabel('消息输入').fill('');
    await page.screenshot({ path: 'docs/verification/message-copy-compact.png' });
    // A new agent revision forces a fresh runtime thread, so this cannot rely on provider-held history.
    await page.evaluate(
      async (a) =>
        window.yispace.call('agent.save', {
          id: a.id,
          name: a.name,
          model: a.model,
          workspace: a.workspace,
          personality: '使用附件正文回答',
          permissionMode: 'approval',
        }),
      agent,
    );
    await page.evaluate(() => window.yispace.call('app.quit')).catch(() => {});
    app = await launch();
    page = await app.firstWindow();
    await page.locator('.sidebar-list .list-item').first().click();
    await page.getByLabel('消息输入').fill('继续解释刚才的文件');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect.poll(() => requests.length).toBe(2);
    expect(JSON.stringify(requests[1])).toContain('PDF_CONTEXT_SENTINEL');
    expect(JSON.stringify(requests[1])).toContain('DOCX_CONTEXT_SENTINEL');
    await expect
      .poll(async () => {
        const s = await page.evaluate(() => window.yispace.call<any>('snapshot'));
        return s.runs.at(-1)?.status;
      })
      .toBe('completed');
    const s = await page.evaluate(() => window.yispace.call<any>('snapshot'));
    expect(s.interactions).toHaveLength(0);
    writeFileSync(
      `docs/verification/${packaged ? 'packaged-' : ''}attachment-context.json`,
      JSON.stringify(
        {
          at: new Date().toISOString(),
          packaged: !!packaged,
          pdfTextAndImages: true,
          officeText: true,
          coldFollowupContext: true,
          documentParsingRequiresNoAgentApproval: true,
          copyMessageCodeAndDraft: true,
          compactChatRows: row.height,
          realProviderVerified: false,
        },
        null,
        2,
      ),
    );
  } finally {
    if (app) {
      for (const page of app.windows())
        await page.evaluate(() => window.yispace.call('app.quit')).catch(() => {});
      await app.close().catch(() => {});
    }
    server.closeAllConnections();
    server.close();
  }
});
