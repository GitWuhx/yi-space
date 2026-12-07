import { launchTestElectron } from './launch-electron';
import { test, expect, type ElectronApplication } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('real Electron → scheduler → Codex → local protocol fixture → deliverable', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 全流程 '));
  const source = join(root, '原始 文件.txt');
  writeFileSync(source, 'ATTACHMENT_FIXTURE_SENTINEL');
  const requests: any[] = [];
  let count = 0;
  let app: ElectronApplication | undefined;
  const server = createServer(async (req, res) => {
    if (!req.url?.includes('/responses')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"data":[]}');
      return;
    }
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part);
    const body = JSON.parse(Buffer.concat(parts).toString());
    requests.push(body);
    count++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const response = {
      id: `r${count}`,
      object: 'response',
      model: body.model,
      created_at: Math.floor(Date.now() / 1000),
      status: 'in_progress',
      output: [],
    };
    const emit = (type: string, data: any) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit('response.created', { response });
    if (count <= 3) {
      const call =
        count === 1
          ? {
              name: 'yibot_action',
              arguments: JSON.stringify({
                action: 'request_plan_approval',
                text: '请确认：生成本地测试文件。',
              }),
            }
          : count === 2
            ? {
                name: 'exec_command',
                arguments: JSON.stringify({
                  cmd: "Set-Content -LiteralPath 'deliverable.txt' -Value 'local fixture deliverable'",
                  shell: 'powershell',
                  max_output_tokens: 1000,
                }),
              }
            : {
                name: 'yibot_action',
                arguments: JSON.stringify({
                  action: 'report_result',
                  text: 'LOCAL FIXTURE：受控交付文件已生成。',
                  files: ['deliverable.txt'],
                  verification: '本地夹具校验文件内容；不是生产模型能力证明。',
                  unresolved: '真实供应商尚未验证。',
                }),
              };
      const item = {
        type: 'function_call',
        id: `f${count}`,
        call_id: `call${count}`,
        ...call,
        status: 'completed',
      };
      emit('response.output_item.added', {
        output_index: 0,
        item: { ...item, arguments: '', status: 'in_progress' },
      });
      emit('response.function_call_arguments.delta', {
        item_id: item.id,
        output_index: 0,
        delta: call.arguments,
      });
      emit('response.output_item.done', { output_index: 0, item });
      emit('response.completed', {
        response: {
          ...response,
          status: 'completed',
          output: [item],
          usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
        },
      });
      res.end();
      return;
    }
    const item = { id: `m${count}`, type: 'message', role: 'assistant', status: 'in_progress', content: [] };
    emit('response.output_item.added', { output_index: 0, item });
    emit('response.content_part.added', {
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] },
    });
    const text =
      'LOCAL FIXTURE：请查看交付文件并验收。\n\n```js\nconsole.log("safe markdown");\n```\n<script>window.untrustedExecuted=true</script>';
    for (const delta of text.match(/.{1,18}/gs) ?? []) {
      emit('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta });
      await new Promise((r) => setTimeout(r, 20));
    }
    const content = { type: 'output_text', text, annotations: [] };
    const done = { ...item, status: 'completed', content: [content] };
    emit('response.output_item.done', { output_index: 0, item: done });
    emit('response.completed', {
      response: {
        ...response,
        status: 'completed',
        output: [done],
        usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
      },
    });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = (server.address() as { port: number }).port;
    const env: Record<string, string> = Object.fromEntries(
      Object.entries({ ...process.env, YISPACE_DATA_DIR: join(root, '数据') }).filter(
        (e): e is [string, string] => typeof e[1] === 'string',
      ),
    );
    delete env.ELECTRON_RUN_AS_NODE;
    const packaged = process.env.YISPACE_TEST_EXECUTABLE;
    if (packaged) {
      for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
      env.PATH = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`;
    }
    app = await launchTestElectron(
      packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
    );
    const page = await app.firstWindow();
    await expect(page).toHaveTitle('YiSpace · 意空间');
    expect(await app.evaluate(({ app }) => app.getName())).toBe('YiSpace');
    await expect(page.getByText('一个 AI 空间，装下所有可能。')).toBeVisible();
    await page.evaluate(async (baseUrl) => {
      await window.yispace.call('provider.save', {
        name: 'LOCAL FIXTURE',
        baseUrl,
        apiKey: 'fixture-not-real',
        defaultModel: 'fixture-model',
        models: ['fixture-model'],
      });
      const agent = await window.yispace.call<any>('agent.save', {
        name: '测试伙伴',
        permissionMode: 'readonly',
        avatar: '🧪',
        description: 'LOCAL FIXTURE ONLY',
        personality: '这是本地协议测试',
        model: 'fixture-model',
        workspace: '',
        memoryEnabled: true,
      });
      await window.yispace.call('conversation.direct', agent.id);
    }, `http://127.0.0.1:${port}/v1`);
    await page.getByRole('button', { name: /测试伙伴 发送第一条消息/ }).click();
    await app.evaluate(
      ({ dialog }, paths) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: paths })) as any;
      },
      [source, resolve('assets/icon.png')],
    );
    await page.getByRole('button', { name: '添加图片或文件' }).click();
    await expect(page.locator('.draft-files')).toContainText('原始 文件.txt');
    unlinkSync(source);
    await expect(page.getByRole('checkbox',{name:'发布任务',exact:true})).not.toBeChecked();
    await page.getByRole('checkbox',{name:'发布任务',exact:true}).check();
    await expect(page.getByLabel('独立任务', { exact: true })).toHaveCount(0);
    await page.getByLabel('消息输入').fill('生成一个受控的文本交付文件，并保留附件上下文。');
    await page.getByRole('button', { name: '发布任务', exact: true }).click();
    await expect
      .poll(
        async () => {
          const s = await page.evaluate(() => window.yispace.call<any>('snapshot'));
          return s.tasks[0]?.status;
        },
        { timeout: 45000 },
      )
      .toBe('completed');
    const snapshot = await page.evaluate(() => window.yispace.call<any>('snapshot'));
    expect(snapshot.runs[0].status).toBe('completed');
    expect(snapshot.interactions).toHaveLength(0);
    expect(snapshot.deliveries).toHaveLength(1);
    expect(snapshot.deliveries[0].state).toBe('accepted');
    expect(snapshot.tasks[0].artifacts).toHaveLength(1);
    const artifact = snapshot.attachments.find((a: any) => a.id === snapshot.tasks[0].artifacts[0]);
    expect(readFileSync(artifact.path, 'utf8')).toContain('local fixture deliverable');
    expect(JSON.stringify(requests)).toContain('ATTACHMENT_FIXTURE_SENTINEL');
    expect(JSON.stringify(requests)).toContain('data:image/');
    expect(await page.evaluate(() => (window as any).untrustedExecuted)).toBeUndefined();
    mkdirSync('docs/verification', { recursive: true });
    await page.screenshot({ path: 'docs/verification/desktop-runtime-fixture.png' });
    await page.locator('.inline-task').first().click();
    await expect(page.getByText('交付结果', { exact: true })).toBeVisible();
    await expect(page.getByText('运行时返回的用量')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '核对结果后，确认验收' })).toHaveCount(0);
    expect((await page.evaluate(() => window.yispace.call<any>('snapshot'))).tasks[0].status).toBe('completed');
    writeFileSync(
      packaged ? 'docs/verification/packaged-runtime.json' : 'docs/verification/end-to-end-runtime.json',
      JSON.stringify(
        {
          at: new Date().toISOString(),
          fixture: true,
          packaged: !!packaged,
          developerToolsRemovedFromPath: !!packaged,
          realProviderVerified: false,
          realElectronCodexPipeline: true,
          autonomousPlanAndTools: true,
          manualTaskPublication: true,
          actualFileCreated: true,
          attachmentCopySurvivesSourceDeletion: true,
          textInput: true,
          imageSerialized: true,
          deliverableCopied: true,
          completionWithoutAcceptance: true,
          markdownScriptBlocked: true,
          requests: requests.length,
        },
        null,
        2,
      ),
    );
  } finally {
    await app?.close().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
