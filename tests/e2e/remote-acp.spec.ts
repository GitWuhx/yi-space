import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchTestElectron } from './launch-electron';
import type { TerminalRecord } from '../../src/shared/workbench';

test('remote ACP connects from its own group, runs a tool once and restores by id', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'YiSpace remote project '));
  const data = await mkdtemp(join(tmpdir(), 'YiSpace remote data '));
  const key = randomUUID(),
    sessionId = randomUUID();
  let writes = 0, connections = 0, offline = false;
  let historySent = '';
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + key) {
      res.writeHead(401);
      return res.end('{}');
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (req.url === '/prefix/api/sessions') {
      if (offline) { res.writeHead(503); return res.end('{}'); }
      connections++;
      return res.end(
        JSON.stringify({
          sessionId,
          historyStorage: 'client',
        }),
      );
    }
    if (req.url === '/prefix/api/sessions/' + sessionId + '/turn') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const emit = (name: string, value: unknown) =>
        res.write('event: ' + name + '\ndata: ' + JSON.stringify(value) + '\n\n');
      const call = {
        id: 'write-1',
        name: 'write_file',
        arguments: { path: 'note.txt', content: '工作区文件' },
      };
      if (body.text === '继续') {
        historySent = JSON.stringify(body.context);
        emit('message', {text:'接着上次聊天'});
        emit('done',{stopReason:'end_turn'});
      } else if (!body.toolResults) {
        emit('tool_call', call);
        emit('done', { stopReason: 'end_turn', toolCalls: [call] });
      } else {
        writes += body.toolResults.length;
        emit('message', { text: '本地工具已完成' });
        emit('done', { stopReason: 'end_turn' });
      }
    }
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('missing port');
  const endpoint = 'http://127.0.0.1:' + address.port + '/prefix/api/sessions';
  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const options = process.env.YISPACE_TEST_EXECUTABLE ? {executablePath:process.env.YISPACE_TEST_EXECUTABLE,args:[],env} : {args:[resolve('.')],env};
  let app = await launchTestElectron(options);
  try {
    const page = await app.firstWindow();
    await page.getByText('跳过登录，直接进入').click();
    await page.getByTitle('终端与桌面端', { exact: true }).click();
    await page.getByTitle('新增项目', { exact: true }).click();
    const form = page.getByRole('dialog');
    await form.getByLabel('项目名称').fill('远程测试项目');
    await form.getByLabel('工作目录').fill(workspace);
    await form.getByRole('button', { name: '创建项目' }).click();
    await page.getByTitle('新增或恢复会话').click();
    await page.getByRole('group', { name: '远程桌面端', exact: true }).getByRole('menuitem').click();
    await form.getByLabel('完整请求路径').fill(endpoint);
    await form.getByLabel('API Key').fill('invalid');
    await form.getByRole('button', { name: '连接并打开' }).click();
    await expect(form.getByRole('alert')).toContainText('API Key 无效');
    await form.getByLabel('API Key').fill(key);
    await form.getByRole('button', { name: '连接并打开' }).click();
    await expect(form).toHaveCount(0);
    await expect(page.locator('.project-session .acp-tag')).toHaveText('远程ACP');
    const record = await page.evaluate(
      async () => (await window.yispace.call<{ terminals: TerminalRecord[] }>('snapshot')).terminals[0],
    );
    expect(record.remoteEndpoint).toBe(endpoint);
    expect(record.sessionId).toBeTruthy();
    expect(JSON.stringify(record)).not.toContain(key);
    await expect(
      page.evaluate((id) => window.yispace.call('terminal.switch', { id, mode: 'terminal' }), record.id),
    ).rejects.toThrow('远程');
    await page.evaluate(
      (id) => window.yispace.call('terminal.acp.send', { id, text: '写入测试' }),
      record.id,
    );
    await expect(page.getByText('本地工具已完成', { exact: true })).toBeVisible();
    expect(await readFile(join(workspace, 'note.txt'), 'utf8')).toBe('工作区文件');
    expect(writes).toBe(1);
    await app.close();
    offline = true;
    app = await launchTestElectron(options);
    const restored = await app.firstWindow();
    await restored.getByTitle('终端与桌面端', {exact:true}).click();
    await expect(restored.getByText('本地工具已完成', {exact:true})).toBeVisible();
    await expect(restored.getByText('写入测试', {exact:true})).toBeVisible();
    offline = false;
    await restored.evaluate(id=>window.yispace.call('terminal.restart',id), record.id);
    await restored.evaluate(id=>window.yispace.call('terminal.acp.send',{id,text:'继续'}), record.id);
    await expect(restored.getByText('接着上次聊天', {exact:true})).toBeVisible();
    expect(historySent).toContain('写入测试');
    expect(historySent).toContain('本地工具已完成');
    expect(writes).toBe(1);
    expect(connections).toBe(2);
  } finally {
    await app.close();
    server.closeAllConnections();
    server.close();
  }
});
