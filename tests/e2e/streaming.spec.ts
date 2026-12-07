import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('live chat shows loading, summaries, tool output without duplicate loading bubbles or approval prompts', async () => {
  test.setTimeout(120000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 流式 '));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const releases = new Map<string, () => void>();
  const pause = (key: string) => new Promise<void>((r) => releases.set(key, r));
  const release = (key: string) => {
    releases.get(key)?.();
    releases.delete(key);
  };
  let count = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const n = ++count;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, fields: any) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    const response = {
      id: `r${n}`,
      object: 'response',
      model: body.model,
      status: 'in_progress',
      output: [],
    };
    emit('response.created', { response });
    const output: any[] = [];
    const message = async (id: string, first: string, last: string, hold: string) => {
      const output_index = output.length;
      const item = { id, type: 'message', role: 'assistant', status: 'in_progress', content: [] };
      emit('response.output_item.added', { output_index, item });
      emit('response.content_part.added', {
        item_id: id,
        output_index,
        content_index: 0,
        part: { type: 'output_text', text: '', annotations: [] },
      });
      emit('response.output_text.delta', { item_id: id, output_index, content_index: 0, delta: first });
      await pause(hold);
      emit('response.output_text.delta', { item_id: id, output_index, content_index: 0, delta: last });
      const done = {
        ...item,
        status: 'completed',
        content: [{ type: 'output_text', text: first + last, annotations: [] }],
      };
      emit('response.output_item.done', { output_index, item: done });
      output.push(done);
    };
    const tool = (name: string, args: any) => {
      const output_index = output.length;
      const item = {
        id: `f${n}`,
        call_id: `call${n}`,
        type: 'function_call',
        name,
        arguments: JSON.stringify(args),
        status: 'completed',
      };
      emit('response.output_item.added', {
        output_index,
        item: { ...item, arguments: '', status: 'in_progress' },
      });
      emit('response.function_call_arguments.delta', {
        item_id: item.id,
        output_index,
        delta: item.arguments,
      });
      emit('response.output_item.done', { output_index, item });
      output.push(item);
    };
    if (n === 1) {
      await pause('initial');
      const reason = { id: 'thought', type: 'reasoning', summary: [] };
      emit('response.output_item.added', { output_index: 0, item: reason });
      emit('response.reasoning_summary_part.added', {
        item_id: reason.id,
        output_index: 0,
        summary_index: 0,
        part: { type: 'summary_text', text: '' },
      });
      emit('response.reasoning_summary_text.delta', {
        item_id: reason.id,
        output_index: 0,
        summary_index: 0,
        delta: '先整理需求',
      });
      await pause('reasoning');
      emit('response.reasoning_summary_text.delta', {
        item_id: reason.id,
        output_index: 0,
        summary_index: 0,
        delta: '，再核对结果。',
      });
      const done = { ...reason, summary: [{ type: 'summary_text', text: '先整理需求，再核对结果。' }] };
      emit('response.output_item.done', { output_index: 0, item: done });
      output.push(done);
      tool('exec_command', {
        cmd: "Write-Output '工具第一段'; Start-Sleep -Seconds 3; Write-Output '工具第二段'",
        shell: 'powershell',
        login: false,
        yield_time_ms: 10000,
        max_output_tokens: 1000,
      });
      await message('before-tool', '正在准备', '执行工具。', 'after-tool');
    } else if (n <= 4) {
      tool('yibot_action', {
        action: 'mention',
        text: n === 4 ? '继续处理不同参数' : '工具自动执行中',
        targets: ['user'],
      });
    } else {
      await message('final-answer', '结果第一段', '，结果第二段。', 'final');
    }
    emit('response.completed', { response: { ...response, status: 'completed', output } });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const packaged = process.env.YISPACE_TEST_EXECUTABLE;
  if (packaged) {
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
    env.PATH = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`;
  }
  const app = await launchTestElectron(
    packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
  );
  try {
    const page = await app.firstWindow();
    await page.getByText('跳过登录，直接进入').click();
    await page.evaluate(
      async ({ url, workspace }) => {
        await window.yispace.call('provider.save', {
          name: 'LOCAL STREAM FIXTURE',
          baseUrl: url,
          apiKey: 'fixture-only',
          models: ['fixture'],
          defaultModel: 'fixture',
        });
        const a = await window.yispace.call<any>('agent.save', {
          name: '流式伙伴',
          avatar: '🌿',
          model: 'fixture',
          workspace,
          permissionMode: 'approval',
        });
        await window.yispace.call('conversation.direct', a.id);
      },
      { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, workspace },
    );
    await page.locator('.sidebar-list .list-item').first().click();
    await page.getByLabel('消息输入').fill('请开始本地流式验收');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.locator('.header-activity')).toContainText('对方正在输出');
    await expect(page.locator('.run-activity')).toContainText('正在思考');
    await expect(page.locator('.conversation-activity')).toHaveAttribute('aria-label', '任务进行中');
    await expect.poll(() => releases.has('initial'), { timeout: 30000 }).toBe(true);
    const dotFrames = await page.locator('.header-activity .animated-dots').evaluate(async (el) => {
      const frames: string[] = [];
      for (let i = 0; i < 6; i++) {
        frames.push([...el.children].map((c) => getComputedStyle(c).opacity).join());
        await new Promise((r) => setTimeout(r, 120));
      }
      return frames;
    });
    expect(new Set(dotFrames).size).toBeGreaterThan(1);
    await page.screenshot({ path: 'docs/verification/stream-loading.png' });
    release('initial');
    await expect(page.locator('.reasoning-content')).toContainText('先整理需求');
    await expect(page.locator('.reasoning-content')).not.toContainText('核对结果');
    release('reasoning');
    await expect(page.locator('.reasoning-content')).toContainText('先整理需求，再核对结果。');
    await expect(page.locator('.message .bubble').filter({ hasText: '正在准备' })).toBeVisible();
    await expect(page.getByRole('button', { name: '一次性放行', exact: true })).toHaveCount(0);
    release('after-tool');
    await expect(page.locator('.run-activity')).toHaveCount(0);
    const command = page.locator('.chat-tool').filter({ hasText: '工具第一段' }).first();
    await expect(command).toBeVisible({ timeout: 60000 });
    await expect(command).toHaveAttribute('open');
    await expect(command.locator('pre')).toContainText(/\n工具第一段(?:\r?\n|$)/, { timeout: 30000 });
    await expect(command.locator('pre')).not.toContainText(/\n工具第二段(?:\r?\n|$)/);
    const during = await page.evaluate(() => window.yispace.call<any>('snapshot'));
    expect(during.runs[0].status).toBe('working');
    await page.screenshot({ path: 'docs/verification/stream-tool.png' });
    await expect(page.locator('.bubble').filter({ hasText: '结果第一段' })).toBeVisible({ timeout: 30000 });
    await expect(page.locator('.bubble').filter({ hasText: '结果第二段' })).toHaveCount(0);
    await expect(page.locator('.header-activity')).toContainText('对方正在输出');
    await expect(page.locator('.run-activity')).toHaveCount(0);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 620));
    await page.evaluate(async () => {
      const {
        onboarded,
        sidebarWidth,
        composerHeight,
        userProfile,
        presetAgentsVersion,
        signedOut,
        ...settings
      } = (await window.yispace.call<any>('snapshot')).settings;
      await window.yispace.call('settings.save', { ...settings, theme: 'light' });
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('.header-activity')).toBeVisible();
    expect((await page.locator('.chat-header').boundingBox())!.height).toBeLessThan(57);
    await page.screenshot({ path: 'docs/verification/stream-small-light.png' });
    release('final');
    await expect(page.locator('.bubble').filter({ hasText: '结果第一段，结果第二段。' })).toBeVisible();
    await expect(page.locator('.header-activity')).toHaveCount(0);
    await expect(page.locator('.run-activity')).toHaveCount(0);
    await expect(page.locator('.conversation-activity')).toHaveCount(0);
    const snapshot = await page.evaluate(() => window.yispace.call<any>('snapshot'));
    expect(snapshot.runs[0].status).toBe('completed');
    expect(snapshot.interactions).toHaveLength(0);
    expect(snapshot.conversations[0].commandGrants).toBeUndefined();
    expect(snapshot.traces.filter((t: any) => t.kind === 'reasoning')).toHaveLength(1);
    expect(snapshot.traces.find((t: any) => t.kind === 'reasoning').detail).toBe('先整理需求，再核对结果。');
    writeFileSync(
      `docs/verification/${packaged ? 'packaged-' : ''}streaming-0.1.24.json`,
      JSON.stringify(
        {
          at: new Date().toISOString(),
          realCodex: true,
          packaged: !!packaged,
          localFixture: true,
          requests: count,
          approvalCount: snapshot.interactions.length,
          loadingBeforeContent: true,
          animatedDots: dotFrames,
          reasoningBeforeCompletion: true,
          textAfterToolBeforeExecution: true,
          toolOutputDuringExecution: true,
          textBeforeCompletion: true,
          nonCommandToolsAutomatic: true,
          noPermissionPrompts: true,
          noDuplicateLoadingIndicator: true,
        },
        null,
        2,
      ),
    );
  } finally {
    for (const resolve of releases.values()) resolve();
    await app.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
