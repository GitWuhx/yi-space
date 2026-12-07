import { launchTestElectron } from './launch-electron';
import { createProject, projectChoice } from './terminal-project-helpers';
import { test, expect } from '@playwright/test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Snapshot } from '../../src/shared/types';
import {execFileSync} from 'node:child_process';
import {zstdDecompressSync} from 'node:zlib';
import { createServer } from 'node:http';

test('PowerShell Codex terminal, independent session persistence, file tree, Git UI and restart', async () => {
  test.setTimeout(120000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 终端 Git '));
  const workspace = join(root, '项目 空格');
  mkdirSync(workspace);
  mkdirSync(join(workspace, '一级'));
  writeFileSync(join(workspace, '一级', '二级.txt'), 'nested');
  writeFileSync(join(workspace, '文件 [一].txt'), 'content');
  writeFileSync(join(workspace, 'settings.JSON'), '{"enabled": true}');
  const codexHome = join(root, 'codex-home');
  mkdirSync(codexHome);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAH0lEQVR4nGNQLVtAFcQwatCoQaMGjRo0atCoQQNvEADBIMTfa+fWjAAAAABJRU5ErkJggg==','base64');
  writeFileSync(join(workspace,'fixture.png'),png);
  let receivedImages=0;
  let requestCount = 0;
  let finishFirstTurn!: () => void;
  const firstTurn = new Promise<void>(resolve => { finishFirstTurn = resolve; });
  const server = createServer(async (req, res) => {
    const chunks:Buffer[]=[];
    for await(const chunk of req) chunks.push(Buffer.from(chunk));
    const raw=Buffer.concat(chunks);
    const body=req.headers['content-encoding']==='zstd' ? zstdDecompressSync(raw) : raw;
    receivedImages=Math.max(receivedImages,(body.toString().match(/"input_image"/g)??[]).length);
    requestCount++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, fields: any) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    const response = {
      id: `r${requestCount}`,
      object: 'response',
      model: 'fixture',
      status: 'in_progress',
      output: [],
    };
    const item = {
      id: `m${requestCount}`,
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: 'TERMINAL_FIXTURE_REPLY', annotations: [] }],
    };
    emit('response.created', { response });
    emit('response.output_item.added', { output_index: 0, item });
    if (requestCount === 1) await firstTurn;
    emit('response.output_item.done', { output_index: 0, item });
    emit('response.completed', { response: { ...response, status: 'completed', output: [item] } });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  writeFileSync(
    join(codexHome, 'config.toml'),
    `model = "fixture"\nmodel_provider = "fixture"\ncheck_for_update_on_startup = false\n[model_providers.fixture]\nname = "LOCAL FIXTURE"\nbase_url = "http://127.0.0.1:${(server.address() as any).port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\nsupports_websockets = false\n[projects.${JSON.stringify(workspace)}]\ntrust_level = "trusted"\n`,
  );
  const env = { ...process.env, YISPACE_DATA_DIR: join(root, 'data'), CODEX_HOME: codexHome } as Record<
    string,
    string
  >;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.OPENAI_API_KEY;
  const packaged = process.env.YISPACE_TEST_EXECUTABLE;
  const launch = () =>
    launchTestElectron(
      packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
    );
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await page.getByText('跳过登录，直接进入').click();
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await createProject(page, '测试项目', workspace);
    await projectChoice(page, '测试项目', '终端');
    await expect(page.getByRole('status', { name: '正在新建终端' })).toBeVisible();
    await expect(page.locator('.xterm')).toBeVisible();
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await expect
      .poll(async () => (await snapshot()).terminalProcesses[0]?.status, { timeout: 30000 })
      .toBe('running');
    const terminalId = (await snapshot()).terminals[0].id;
    await expect(page.locator('.terminal-tree')).toContainText('一级');
    await expect(page.locator('.terminal-tree')).not.toContainText('二级.txt');
    await page.getByLabel('搜索文件',{exact:true}).fill('二级');
    await expect(page.locator('.tree-entry')).toHaveCount(1);
    await expect(page.locator('.tree-entry')).toContainText('二级.txt');
    await page.locator('.tree-entry').click();
    await expect(page.getByRole('tabpanel', {name:'文件预览'})).toBeVisible();
    await page.getByLabel('编辑文件', { exact: true }).click();
    await page.getByLabel('编辑文件内容').fill('从终端编辑');
    await page.getByLabel('保存文件').click();
    await expect(page.locator('.file-preview > pre')).toHaveText('从终端编辑');
    expect(readFileSync(join(workspace, '一级', '二级.txt'), 'utf8')).toBe('从终端编辑');
    await page.getByLabel('关闭标签 二级.txt').click();
    await page.getByLabel('搜索文件',{exact:true}).fill('');
    await page.locator('.tree-entry').filter({ hasText: 'settings.JSON' }).click();
    await page.getByLabel('编辑文件', { exact: true }).click();
    const editor = page.getByRole('textbox', { name: '编辑文件内容' });
    const colors = page.locator('.file-editor-colors');
    await expect(colors.locator('.hljs-attr')).toHaveText('"enabled"');
    await expect(colors.locator('.hljs-literal')).toHaveText('true');
    expect(await colors.locator('.hljs-attr').evaluate((el) => getComputedStyle(el).color))
      .not.toBe(await colors.locator('.hljs-literal').evaluate((el) => getComputedStyle(el).color));
    const largeJson = JSON.stringify({ lines: Array(160).fill('a'.repeat(700)), count: 160 }, null, 2);
    await editor.fill(largeJson);
    await expect(colors.locator('.hljs-number')).toHaveText('160');
    expect(await colors.locator('pre').textContent()).toBe(largeJson);
    await editor.evaluate((el: HTMLTextAreaElement) => { el.scrollTop = 200; el.scrollLeft = 100; });
    await expect.poll(() => colors.locator('pre').evaluate((el) => {
      const matrix = new DOMMatrix(getComputedStyle(el).transform);
      const input = el.closest('.file-editor-stack')!.querySelector('textarea')!;
      return {
        scrollX: Math.round(input.scrollLeft), scrollY: Math.round(input.scrollTop),
        renderedX: Math.round(-matrix.m41), renderedY: Math.round(-matrix.m42),
      };
    })).toEqual({ scrollX: 100, scrollY: 200, renderedX: 100, renderedY: 200 });
    await editor.press('Control+s');
    await expect(page.locator('.file-preview > pre .hljs-number')).toHaveText('160');
    expect(readFileSync(join(workspace, 'settings.JSON'), 'utf8')).toBe(largeJson);
    await page.getByLabel('关闭标签 settings.JSON').click();
    await page.locator('.tree-entry').filter({ hasText: '一级' }).click();
    await expect(page.locator('.terminal-tree')).toContainText('二级.txt');
    await expect
      .poll(
        async () =>
          (await page.evaluate((id) => window.yispace.call<any>('terminal.buffer', id), terminalId)).data,
        { timeout: 30000 },
      )
      .toContain('Codex');
    // Only the isolated local fixture receives this prompt, never a real model provider.
    await expect
      .poll(
        async () =>
          (await page.evaluate((id) => window.yispace.call<any>('terminal.buffer', id), terminalId)).data,
        { timeout: 30000 },
      )
      .toContain('fixture default');
    await page.locator('.tree-entry').filter({hasText:'fixture.png'}).dragTo(page.locator('.terminal-surface'));
    await expect(page.locator('.xterm-rows')).toContainText('Image #1');
    await app.evaluate(({clipboard},data)=>{
      clipboard.read=async()=>[{types:['image/png'],getType:async()=>new Blob([Buffer.from(data,'base64')],{type:'image/png'})}] as any;
    },png.toString('base64'));
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.press('Control+v');
    await expect(page.locator('.xterm-rows')).toContainText('Image #2');
    await page.keyboard.type('hello fixture', { delay: 60 });
    await page.keyboard.press('Enter');
    const progress = page.locator('.project-session.selected');
    await expect(progress.getByRole('img', { name: '进行中' })).toBeVisible();
    finishFirstTurn();
    await expect(progress.getByRole('img', { name: '已完成' })).toBeVisible();
    await expect
      .poll(async () => (await snapshot()).terminals[0]?.sessionId, { timeout: 30000 })
      .toMatch(/^[0-9a-f-]{36}$/);
    await expect
      .poll(
        async () =>
          (await page.evaluate((id) => window.yispace.call<any>('terminal.buffer', id), terminalId)).data,
        { timeout: 30000 },
      )
      .toContain('TERMINAL_FIXTURE_REPLY');
    expect(receivedImages).toBe(2);
    expect(
      (await page.evaluate((id) => window.yispace.call<any>('terminal.buffer', id), terminalId)).data,
    ).toMatch(/\x1b\[38;5;/);
    await page.screenshot({ path: test.info().outputPath(`${packaged ? 'packaged-' : ''}terminal-workbench.png`) });
    const sessionId = (await snapshot()).terminals[0].sessionId;
    await projectChoice(page, '测试项目', '终端');
    const secondId = (await snapshot()).terminals[1].id;
    await expect
      .poll(
        async () =>
          (await page.evaluate((id) => window.yispace.call<any>('terminal.buffer', id), secondId)).data,
        { timeout: 30000 },
      )
      .toContain('fixture default');
    expect((await snapshot()).terminals[1].sessionId).toBeUndefined();
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('second fixture', { delay: 70 });
    await page.keyboard.press('Enter');
    await expect
      .poll(async () => (await snapshot()).terminals[1]?.sessionId, { timeout: 30000 })
      .toMatch(/^[0-9a-f-]{36}$/);
    expect((await snapshot()).terminals[1].sessionId).not.toBe(sessionId);
    await page.locator('.project-session').filter({hasText:'Codex 1'}).click();
    expect((await snapshot()).terminals[0].sessionId).toBe(sessionId);
    await page.evaluate((id) => window.yispace.call('terminal.stop', id), secondId);
    await page.getByRole('button', { name: 'Git', exact: true }).click();
    expect((await snapshot()).terminalProcesses[0]?.status).toBe('running');
    await page.getByRole('button', { name: '添加仓库', exact: true }).first().click();
    await page.getByRole('button', { name: '初始化', exact: true }).click();
    await page.getByLabel('仓库文件夹', { exact: true }).fill(workspace);
    await page.getByRole('button', { name: '初始化仓库', exact: true }).click();
    await expect(page.locator('.git-files').first()).toContainText('文件 [一].txt');
    await page.locator('.git-summary button').click();
    await page.getByLabel('名称', { exact: true }).fill('UI Fixture');
    await page.getByLabel('邮箱', { exact: true }).fill('ui@example.invalid');
    await page.getByRole('button', { name: '确认', exact: true }).click();
    await page.getByRole('button', { name: '全部暂存', exact: true }).click();
    await page.getByLabel('提交说明', { exact: true }).fill('UI initial');
    await page.getByRole('button', { name: '提交已暂存改动', exact: true }).click();
    await expect(page.locator('.git-output')).toContainText('UI initial');
    await page.getByRole('button', { name: '提交记录', exact: true }).click();
    await expect(page.locator('.git-history')).toContainText('UI initial');
    await page.locator('.git-history button').first().click();
    await expect(page.locator('.git-diff')).toContainText('content');
    await page.screenshot({ path: test.info().outputPath(`${packaged ? 'packaged-' : ''}git-workbench.png`) });
    await page.getByRole('button',{name:'终端与桌面端',exact:true}).click();
    writeFileSync(join(workspace,'source-test.md'),'changes for sidebar');
    const remote=join(root,'remote.git');
    execFileSync('git',['init','--bare',remote],{windowsHide:true});
    execFileSync('git',['-C',workspace,'remote','add','fixture',remote],{windowsHide:true});
    await page.getByRole('tab',{name:'源代码管理'}).click();
    const panel=page.getByLabel('项目源代码管理');
    await panel.getByTitle('source-test.md',{exact:true}).click();
    const diffView=page.getByRole('tabpanel',{name:'Git 对比'});
    await expect(diffView).toContainText('changes for sidebar');
    await panel.getByTitle('source-test.md',{exact:true}).click();
    await expect(page.getByRole('tab',{name:'source-test.md',exact:true})).toHaveCount(1);
    await page.getByRole('button',{name:'关闭对比 source-test.md'}).click();
    await expect(page.locator('.xterm')).toBeVisible();
    await panel.getByRole('button',{name:'暂存 source-test.md',exact:true}).click();
    await panel.getByLabel('提交说明').fill('Sidebar commit');
    await panel.getByRole('button',{name:'提交已暂存更改'}).click();
    await expect(panel.locator('.history-row').first()).toContainText('Sidebar commit');
    await panel.locator('.history-row').first().click();
    await expect(diffView).toContainText('+changes for sidebar');
    await expect(diffView.getByRole('button',{name:'并排对比'})).toHaveAttribute('aria-pressed','true');
    await expect(diffView.locator('.split .added')).toContainText('changes for sidebar');
    await page.getByRole('button',{name:'关闭对比 Sidebar commit'}).click();
    await panel.getByRole('button',{name:'同步',exact:true}).click();
    await expect(panel.getByRole('status')).toContainText('同步完成');
    expect(execFileSync('git',['--git-dir',remote,'log','--all','-1','--format=%s'],{encoding:'utf8'}).trim()).toBe('Sidebar commit');
    const external=(await snapshot()).terminals.find(t=>t.id===secondId)!.sessionId!;
    // Remove only the fixture's YiSpace entry, leaving its real Codex rollout as local history.
    await page.evaluate(id=>window.yispace.call('terminal.delete',id),secondId);
    await page.getByRole('tab',{name:'会话',exact:true}).click();
    await expect(page.locator('.session-history')).toContainText('Codex 1');
    await page.locator('.session-history .history-row').filter({hasText:external.slice(0,8)}).click();
    await expect.poll(async()=>(await snapshot()).terminals.find(t=>t.id!==terminalId)?.sessionId).toBe(external);
    await expect(page.locator('.xterm-rows')).toContainText('TERMINAL_FIXTURE_REPLY',{timeout:30000});
    await page.getByRole('tablist',{name:'已打开的会话'}).getByRole('tab',{name:'Codex 1'}).click();
    await page.getByRole('tab',{name:'文件',exact:true}).click();
    await page.evaluate((id) => window.yispace.call('terminal.stop', id), terminalId);
    await page.evaluate(() => window.yispace.call('app.quit')).catch(() => {});
    await app.close().catch(() => {});
    app = await launch();
    page = await app.firstWindow();
    await expect(page.getByRole('button', { name: '终端与桌面端', exact: true })).toBeVisible();
    expect((await snapshot()).terminals[0].sessionId).toBe(sessionId);
    expect((await snapshot()).repositories).toHaveLength(1);
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await expect(page.locator('.project-toggle')).toHaveAttribute('aria-expanded','false');
    await page.locator('.project-toggle').click();
    await page.locator('.project-session').filter({hasText:'Codex 1'}).click();
    await expect
      .poll(async () => (await snapshot()).terminalProcesses[0]?.status, { timeout: 30000 })
      .toBe('running');
    await expect
      .poll(
        async () =>
          (await page.evaluate((id) => window.yispace.call<any>('terminal.buffer', id), terminalId)).data,
        { timeout: 30000 },
      )
      .toContain('TERMINAL_FIXTURE_REPLY');
    expect((await snapshot()).terminals[0].sessionId).toBe(sessionId);
    await expect(page.locator('.xterm-rows')).toContainText('fixture default', { timeout: 30000 });
    const callsBeforeDrag = requestCount;
    await page
      .locator('.tree-entry')
      .filter({ hasText: '文件 [一].txt' })
      .dragTo(page.locator('.terminal-surface'));
    await expect(page.locator('.xterm-rows')).toContainText('文件 [一].txt');
    expect(requestCount).toBe(callsBeforeDrag);
    await page.locator('.xterm-helper-textarea').focus();
    await page.keyboard.press('Control+u');
    await page.keyboard.type('/quit', { delay: 90 });
    await page.keyboard.press('Enter');
    await expect
      .poll(
        async () =>
          (await page.evaluate((id) => window.yispace.call<any>('terminal.buffer', id), terminalId)).data,
        { timeout: 15000 },
      )
      .toContain('codex resume');
    await page.evaluate(
      (id) =>
        window.yispace.call('terminal.write', {
          id,
          data: "Write-Host 'POWERSHELL_COLOR_OK' -ForegroundColor Green\r",
        }),
      terminalId,
    );
    await expect(page.locator('.xterm-rows')).toContainText('POWERSHELL_COLOR_OK');
    const settings = (await snapshot()).settings;
    await page.evaluate(
      (s) =>
        window.yispace.call('settings.save', {
          workspaceRoot: s.workspaceRoot,
          concurrency: s.concurrency,
          theme: 'light',
          fontSize: s.fontSize,
        }),
      settings,
    );
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 680));
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.screenshot({ path: test.info().outputPath(`${packaged ? 'packaged-' : ''}terminal-light.png`) });
    await page.evaluate((id) => window.yispace.call('terminal.stop', id), terminalId);
    writeFileSync(
      test.info().outputPath(`${packaged ? 'packaged-' : ''}workbench.json`),
      JSON.stringify(
        {
          at: new Date().toISOString(),
          packaged: !!packaged,
          realPowerShell: true,
          realInstalledCodex: true,
          sessionIdPersisted: true,
          resumeById: true,
          independentSameWorkspaceSessions: true,
          treeLazy: true,
          pathDragDoesNotSubmit: true,
          powershellColor: true,
          realGit: true,
          commitAndDiff: true,
          localFixtureRequests: requestCount,
          realProviderVerified: false,
        },
        null,
        2,
      ),
    );
  } finally {
    finishFirstTurn();
    for (const page of app.windows())
      await page
        .evaluate(async () => {
          const s = await window.yispace.call<Snapshot>('snapshot');
          for (const t of s.terminals) await window.yispace.call('terminal.stop', t.id);
          await window.yispace.call('app.quit');
        })
        .catch(() => {});
    await app.close().catch(() => {});
    server.closeAllConnections();
    server.close();
  }
});
