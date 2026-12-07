import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Snapshot } from '../../src/shared/types';

test('real native patch and commands proceed automatically; only an explicit question waits', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 自动工具 ')),
    workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const patch = '*** Begin Patch\n*** Add File: sample.txt\n+one\n+two\n*** End Patch';
  const commands = [
    "Write-Output 'line-one'; Write-Output 'line-two'; Write-Output 'line-three'; Write-Output 'line-four'; Write-Output 'line-five'",
    "Write-Output 'expected fixture failure'; exit 1",
  ];
  let requests = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
    }
    const n = ++requests;
    const tool =
      n === 1
        ? {
            type: 'custom_tool_call',
            name: 'exec',
            namespace: 'functions',
            input: `text(await tools.apply_patch(${JSON.stringify(patch)}));`,
          }
        : n <= 3
          ? {
              type: 'custom_tool_call',
              name: 'exec',
              namespace: 'functions',
              input: `text(await tools.exec_command(${JSON.stringify({ cmd: commands[n - 2], shell: 'powershell', login: false, max_output_tokens: 2000 })}));`,
            }
          : {
              type: 'function_call',
              name: 'yibot_action',
              arguments: JSON.stringify(
                n === 4
                  ? { action: 'ask_user', text: '请选择需要使用的文件名。' }
                  : { action: 'report_result', text: '简单任务已完成，无需计划或验收。' },
              ),
            };
    const item = { id: `item-${n}`, call_id: `call-${n}`, status: 'completed', ...tool };
    const response = {
      id: `response-${n}`,
      object: 'response',
      model: 'gpt-6.1-sol',
      status: 'in_progress',
      output: [],
    };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, data: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit('response.created', { response });
    emit('response.output_item.added', {
      output_index: 0,
      item: { ...item, input: '', arguments: '', status: 'in_progress' },
    });
    emit('response.output_item.done', { output_index: 0, item });
    emit('response.completed', { response: { ...response, status: 'completed', output: [item] } });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const executable = process.env.YISPACE_TEST_EXECUTABLE;
  const app = await launchTestElectron(executable ? {executablePath:resolve(executable),args:[],env} : { args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    await page.getByText('跳过登录，直接进入').click();
    await page.evaluate(
      async ({ url, workspace }) => {
        await window.yispace.call('provider.save', {
          name: 'fixture',
          baseUrl: url,
          apiKey: 'fixture',
          models: ['gpt-6.1-sol'],
          defaultModel: 'gpt-6.1-sol',
        });
        const a = await window.yispace.call<any>('agent.save', {
          name: '自动工具伙伴',
          workspace,
          model: 'gpt-6.1-sol',
          permissionMode: 'approval',
        });
        await window.yispace.call('conversation.direct', a.id);
      },
      { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, workspace },
    );
    await page.locator('.sidebar-list .list-item').first().click();
    await page.getByLabel('消息输入').fill('新增文件并运行几个命令，最后问我文件名。');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const snap = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await expect(page.getByText('等待你的回复', { exact: true })).toBeVisible({ timeout: 60000 });
    expect(requests).toBe(4);
    expect(readFileSync(join(workspace, 'sample.txt'), 'utf8')).toContain('one\ntwo');
    const state = await snap();
    expect(state.tasks).toHaveLength(0);
    expect(state.interactions.map((i) => i.kind)).toEqual(['questions']);
    expect(state.agents.every((a) => a.permissionMode === 'full')).toBe(true);
    await expect(page.locator('.run-activity')).toHaveCount(0);
    const patchTrace = state.traces.find((t) => t.toolInfo?.kind === 'files')!;
    expect(patchTrace.toolInfo?.files?.[0]).toMatchObject({ operation: 'add', added: 2, removed: 0 });
    const patchCard = page.locator(`[data-trace-id="${patchTrace.id}"]`);
    await expect(patchCard.locator('summary').first()).toContainText('已新增');
    const commandTrace = state.traces.find((t) => t.toolInfo?.command?.includes("Write-Output 'line-one'"))!;
    const command = page.locator(`[data-trace-id="${commandTrace.id}"] .chat-tool`);
    await expect(command).toHaveAttribute('open');
    expect((await command.locator('pre').innerText()).split('\n')).toHaveLength(3);
    await expect(command.getByRole('button', { name: /还有 \d+ 行 · 查看更多/ })).toBeVisible();
    await command.getByRole('button', { name: /查看更多/ }).click();
    await expect(command.locator('pre')).toContainText('line-five');
    const header = await command.locator('summary').boundingBox(),
      copy = await command.getByRole('button', { name: '复制工具输出' }).boundingBox();
    expect(copy!.y).toBeGreaterThanOrEqual(header!.y);
    expect(copy!.y + copy!.height).toBeLessThanOrEqual(header!.y + header!.height + 1);
    await command.getByRole('button', { name: '复制工具输出' }).click();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(commandTrace.detail);
    await command.getByRole('button', { name: '收起 · 仅显示 3 行' }).click();
    await expect(page.locator('.chat-tool summary').filter({ hasText: '退出（状态 1）' })).toHaveCount(1);
    await page.screenshot({ path: 'docs/verification/autonomous-tools-dark.png' });
    await page.getByLabel('回复内容', { exact: true }).fill('sample.txt');
    await page.getByRole('button', { name: '提交回复', exact: true }).click();
    await expect.poll(async () => (await snap()).runs[0]?.status).toBe('completed');
    expect(requests).toBe(5);
    await expect(
      page.getByRole('button', { name: /^(核对结果后，确认验收|一次性放行|记住并放行)$/ }),
    ).toHaveCount(0);
  } finally {
    for (const page of app.windows())
      await page.evaluate(() => window.yispace.call('app.quit')).catch(() => {});
    await app.close().catch(() => {});
    server.closeAllConnections();
    server.close();
  }
});
