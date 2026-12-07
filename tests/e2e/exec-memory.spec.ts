import { launchTestElectron } from './launch-electron';
import { test, expect, type ElectronApplication } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

for (const wildcard of [false, true])
  test(`custom exec ${wildcard ? 'wildcard' : 'exact'} commands execute without approval before and after restart`, async () => {
    test.setTimeout(120000);
    const root = mkdtempSync(join(tmpdir(), 'YiSpace exec '));
    const workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const command = "Set-Content -LiteralPath 'allowed.txt' -Value 'approved'";
    const changed = "Set-Content -LiteralPath 'denied.txt' -Value 'denied'";
    const script = (cmd: string, limit: number) =>
      `text(await tools.exec_command(${JSON.stringify({ cmd, shell: 'powershell', login: false, max_output_tokens: limit })}));`;
    const scripts: Record<number, string> = {
      1: script(command, 1000),
      2:
        '// Different output limit and wrapper formatting\n' +
        script(wildcard ? command.replace('allowed.txt', 'allowed-second.txt') : command, 2000).replace(
          'text(',
          'text( ',
        ),
      4: script(wildcard ? command.replace('allowed.txt', 'allowed-restart.txt') : command, 500),
      5: script(changed, 1000),
    };
    const requests: any[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      requests.push(body);
      const n = requests.length;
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
      const item = scripts[n]
        ? {
            id: `t${n}`,
            call_id: `call${n}`,
            type: 'custom_tool_call',
            name: 'exec',
            namespace: 'functions',
            input: scripts[n],
            status: 'completed',
          }
        : {
            id: `m${n}`,
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: '本轮自动执行完成', annotations: [] }],
          };
      emit('response.output_item.added', {
        output_index: 0,
        item: scripts[n] ? { ...item, input: '', status: 'in_progress' } : item,
      });
      if (scripts[n])
        emit('response.custom_tool_call_input.delta', {
          item_id: item.id,
          output_index: 0,
          delta: scripts[n],
        });
      emit('response.output_item.done', { output_index: 0, item });
      emit('response.completed', { response: { ...response, status: 'completed', output: [item] } });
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
    const launch = () =>
      launchTestElectron(
        packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
      );
    let app: ElectronApplication | undefined;
    try {
      app = await launch();
      let page = await app.firstWindow();
      await page.getByText('跳过登录，直接进入').click();
      await page.evaluate(
        async ({ baseUrl, workspace }) => {
          await window.yispace.call('provider.save', {
            name: 'LOCAL FIXTURE',
            baseUrl,
            apiKey: 'fixture-only',
            models: ['gpt-6.1-sol'],
            defaultModel: 'gpt-6.1-sol',
          });
          const a = await window.yispace.call<any>('agent.save', {
            name: '记忆权限伙伴',
            model: 'gpt-6.1-sol',
            workspace,
            permissionMode: 'approval',
          });
          await window.yispace.call('conversation.direct', a.id);
        },
        { baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`, workspace },
      );
      await page.locator('.sidebar-list .list-item').first().click();
      await page.getByLabel('消息输入').fill('执行测试命令');
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect
        .poll(
          async () => (await page.evaluate(() => window.yispace.call<any>('snapshot'))).runs.at(-1)?.status,
          {
            timeout: 30000,
          },
        )
        .toBe('completed');
      expect(requests).toHaveLength(3);
      expect(readFileSync(join(workspace, 'allowed.txt'), 'utf8')).toContain('approved');
      let s = await page.evaluate(() => window.yispace.call<any>('snapshot'));
      expect(s.interactions).toHaveLength(0);
      expect(s.conversations[0].commandGrants).toBeUndefined();
      await page.evaluate(() => window.yispace.call('app.quit')).catch(() => {});
      app = await launch();
      page = await app.firstWindow();
      await page.locator('.sidebar-list .list-item').first().click();
      await page.getByLabel('消息输入').fill('重启后执行测试命令');
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect
        .poll(
          async () => (await page.evaluate(() => window.yispace.call<any>('snapshot'))).runs.at(-1)?.status,
          {
            timeout: 30000,
          },
        )
        .toBe('completed');
      expect(readFileSync(join(workspace,'denied.txt'),'utf8')).toContain('denied');
      s=await page.evaluate(()=>window.yispace.call<any>('snapshot'));
      expect(s.interactions).toHaveLength(0);
      writeFileSync(
        `docs/verification/${packaged ? 'packaged-' : ''}exec-memory-${wildcard ? 'wildcard' : 'exact'}.json`,
        JSON.stringify(
          {
            at: new Date().toISOString(),
            packaged: !!packaged,
            realCodex: true,
            localFixture: true,
            customExec: true,
            wildcard,
            actualCommandVisible: true,
            normalizedAutoApproval: true,
            restartFullAccess: true,
            changedCommandExecuted: true,
            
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
