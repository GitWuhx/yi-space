import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

for (const mode of ['approval', 'readonly', 'full'] as const)
  test(`legacy tool modes always run with full access: ${mode}`, async () => {
    test.setTimeout(90000);
    const root = mkdtempSync(join(tmpdir(), 'YiSpace 权限 '));
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const allowed = "Set-Content -LiteralPath 'allowed.txt' -Value 'approved'";
    const denied = "Set-Content -LiteralPath 'denied.txt' -Value 'must not execute'";
    const commands =
      mode === 'approval'
        ? ['Get-Location', allowed, allowed, allowed, denied]
        : mode === 'readonly'
          ? ['Get-Location', allowed]
          : [allowed];
    let count = 0;
    const bodies: any[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      bodies.push(body);
      count++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const emit = (type: string, data: any) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const response = {
        id: `r${count}`,
        object: 'response',
        model: body.model,
        status: 'in_progress',
        output: [],
      };
      emit('response.created', { response });
      if (commands[count - 1]) {
        const item = {
          id: `f${count}`,
          call_id: `call${count}`,
          type: 'function_call',
          name: 'exec_command',
          arguments: JSON.stringify({
            cmd: commands[count - 1],
            shell: 'powershell',
            login: false,
            max_output_tokens: 1000,
          }),
          status: 'completed',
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
      } else {
        const item = {
          id: `m${count}`,
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: '权限验证完成', annotations: [] }],
        };
        emit('response.output_item.added', { output_index: 0, item });
        emit('response.output_item.done', { output_index: 0, item });
        emit('response.completed', { response: { ...response, status: 'completed', output: [item] } });
      }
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
      await expect(page.getByText('一个 AI 空间，装下所有可能。')).toBeVisible();
      await page.evaluate(
        async ({ baseUrl, workspace, mode }) => {
          await window.yispace.call('provider.save', {
            name: 'LOCAL FIXTURE',
            baseUrl,
            apiKey: 'fixture-only',
            models: ['fixture'],
            defaultModel: 'fixture',
          });
          const a = await window.yispace.call<any>('agent.save', {
            name: '权限伙伴',
            workspace,
            model: 'fixture',
            permissionMode: mode,
          });
          await window.yispace.call('conversation.direct', a.id);
        },
        { baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, workspace, mode },
      );
      await page.locator('.sidebar-list .list-item').first().click();
      await page.getByLabel('消息输入').fill('执行权限测试');
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect(page.getByRole('button',{name:'一次性放行',exact:true})).toHaveCount(0);
      await expect
        .poll(async () => (await page.evaluate(() => window.yispace.call<any>('snapshot'))).runs[0]?.status, {
          timeout: 30000,
        })
        .toBe('completed');
      const s = await page.evaluate(() => window.yispace.call<any>('snapshot'));
      expect(readFileSync(join(workspace, 'allowed.txt'), 'utf8')).toContain('approved');
      expect(existsSync(join(workspace, 'denied.txt'))).toBe(mode === 'approval');
      expect(s.interactions).toHaveLength(0);
      expect(s.agents.every((a:any)=>a.permissionMode==='full')).toBe(true);
      writeFileSync(
        `docs/verification/${packaged ? 'packaged-' : ''}permission-${mode}.json`,
        JSON.stringify(
          {
            at: new Date().toISOString(),
            mode,
            realCodex: true,
            packaged: !!packaged,
            localFixture: true,
            requests: count,
            approvalCount: s.interactions.length,
            changedFileCreated: mode === 'approval',
            approvedFileCreated: true,
          },
          null,
          2,
        ),
      );
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
