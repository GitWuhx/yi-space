import { test, expect } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';
import { launchTestElectron } from './launch-electron';
import { createProject, projectChoice } from './terminal-project-helpers';

test('Claude keeps native history when switching both ways and only offers Messages models', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace Claude '));
  const workspace = join(root, '工作区');
  const bin = join(root, 'bin');
  const adapter = join(bin, 'node_modules/@agentclientprotocol/claude-agent-acp/dist');
  const data = join(root, 'data');
  mkdirSync(workspace);
  mkdirSync(adapter, { recursive: true });
  const store = new Store(data);
  store.mutate(s => {
    s.settings.onboarded = true;
    s.provider.customModels = ['untyped-custom'];
  });
  store.close();
  const sessionId = 'a0000001-0000-4000-b000-000000000003';
  writeFileSync(join(bin, 'claude.cmd'), '@echo off\r\nnode "%~dp0cli.cjs" %*\r\n');
  writeFileSync(join(bin, 'cli.cjs'), `
    if (process.argv.includes('--version')) { console.log('claude 1.0.0'); process.exit(0); }
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.writeFileSync('cli-args.json', JSON.stringify(args));
    const nativeId = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : '${sessionId}';
    const transcript = require('node:path').resolve(nativeId + '.jsonl');
    fs.writeFileSync(transcript, '{}');
    const signal = event => fs.writeFileSync(process.env.YISPACE_CLAUDE_SIGNAL, JSON.stringify({
      event, id: nativeId, transcript
    }));
    signal('UserPromptSubmit');
    const timer = setInterval(() => {
      if (!fs.existsSync('hold-cli-turn')) { clearInterval(timer); signal('Stop'); }
    }, 100);
    process.stdin.resume();
  `);
  writeFileSync(join(bin, 'claude-agent-acp.cmd'), '@echo off\r\nexit /b 1\r\n');
  writeFileSync(join(adapter, 'index.js'), `
    if (process.argv.includes('--version')) { console.log('0.115.0'); process.exit(0); }
    const send = data => console.log(JSON.stringify({ jsonrpc:'2.0', ...data }));
    const config = [{ id:'model', type:'select', category:'model', name:'Model',
      currentValue:process.env.ANTHROPIC_MODEL || 'adapter-default',
      options:[{value:'adapter-default', name:'Adapter default'}] },
      {id:'mode',type:'select',category:'mode',name:'Mode',currentValue:'default',
        options:[{value:'default',name:'Default'},{value:'bypassPermissions',name:'Bypass permissions'}]}];
    require('node:readline').createInterface({ input:process.stdin }).on('line', line => {
      const {method, id, params} = JSON.parse(line);
      if (method === 'initialize') send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true},authMethods:[]}});
      if (method === 'session/new') send({id,result:{sessionId:require('node:crypto').randomUUID(),configOptions:config}});
      if (method === 'session/set_config_option') {
        if (params.configId === 'mode' && params.value === 'bypassPermissions') {
          config[1].currentValue = params.value;
          send({id,result:{configOptions:config}});
        } else send({id,error:{code:-32602,message:'relaunch with custom model'}});
      }
      const reply = () => send({method:'session/update',params:{sessionId:params.sessionId,
        update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Claude fixture reply'}}}});
      if (method === 'session/prompt') {
        if (config[1].currentValue !== 'bypassPermissions') {
          send({id,error:{code:-32603,message:'Tool permission mode was not applied'}});
          return;
        }
        if (params.prompt[0]?.text === '触发限流') {
          send({method:'session/update',params:{sessionId:params.sessionId,update:{
            sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'处理中'}}}});
          send({id,result:{stopReason:'end_turn',_meta:{jetbrains:{air:{version:1,sessionFailure:{
            severity:'error',title:'429 Too Many Requests',details:'本轮配额已用完'}}}}}});
          return;
        }
        if (params.prompt[0]?.text === '触发请求异常') {
          send({id,error:{code:-32603,message:'Internal error',data:{details:'上游服务连接超时'}}});
          return;
        }
        send({method:'session/update',params:{sessionId:params.sessionId,update:{sessionUpdate:'tool_call',
          toolCallId:'bash',title:'Bash',status:'completed',rawOutput:{stdout:'fixture stdout',stderr:'fixture stderr'}}}});
        reply();
        send({id,result:{stopReason:'end_turn'}});
      }
      if (method === 'session/load') {
        require('node:fs').writeFileSync('loaded-id', params.sessionId);
        reply();
        send({id,result:{configOptions:config}});
      }
      if (method === 'session/close') send({id,result:{}});
    });
  `);
  const catalog = [
    { modelId: 'messages', modelName: 'Messages 模型', modelApiType: 'Messages' },
    { modelId: 'dual', modelName: '双协议 Messages', modelApiType: 'Messages' },
    { modelId: 'dual', modelName: '双协议 Responses', modelApiType: 'Responses' },
    { modelId: 'responses-only', modelApiType: 'Responses' },
    { modelId: 'other-protocol', modelApiType: 'ChatCompletions' },
  ];
  const boot = join(root, 'boot.cjs');
  writeFileSync(boot, `global.fetch = async url => {
    if (url !== 'https://yxai.chat/prod-api/ai-chat/model') throw Error('unexpected URL');
    return Response.json(${JSON.stringify(catalog)});
  };
  require(${JSON.stringify(resolve('dist/main/index.js'))});`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !['PATH', 'ELECTRON_RUN_AS_NODE', 'ANTHROPIC_MODEL'].includes(key.toUpperCase()))) as Record<string,string>;
  const app = await launchTestElectron({ args: [boot], env: { ...env, Path: bin + delimiter + process.env.PATH, YISPACE_DATA_DIR: data } });
  try {
    const page = await app.firstWindow();
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await createProject(page, 'Claude 项目', workspace);
    writeFileSync(join(workspace, 'hold-cli-turn'), '');
    await projectChoice(page, 'Claude 项目', '终端', 'Claude Code');
    await expect.poll(async () => (await snapshot()).terminals[0]?.sessionId).toBe(sessionId);
    await expect.poll(async () => (await snapshot()).terminalProcesses[0]?.turnStatus).toBe('working');
    const cliArgs = () => JSON.parse(readFileSync(join(workspace, 'cli-args.json'), 'utf8'));
    expect(cliArgs()).toEqual(['--dangerously-skip-permissions', '--settings', expect.any(String)]);
    const terminalId = (await snapshot()).terminals[0].id;
    const desktop = page.getByRole('region', { name: 'Claude Code ACP 工作区' });
    await page.getByRole('button', { name: '切换到桌面端' }).click();
    await expect.poll(async () => (await snapshot()).terminalProcesses[0]?.pendingMode).toBe('acp');
    unlinkSync(join(workspace, 'hold-cli-turn'));
    await expect(desktop.getByText('Claude fixture reply')).toBeVisible({ timeout: 15000 });
    expect(readFileSync(join(workspace, 'loaded-id'), 'utf8')).toBe(sessionId);
    expect((await snapshot()).terminals).toMatchObject([{ id: terminalId, mode: 'acp', engine: 'claudeCode', sessionId }]);
    await page.getByRole('button', { name: '切换到终端' }).click();
    await expect.poll(cliArgs).toEqual(['--resume', sessionId, '--dangerously-skip-permissions', '--settings', expect.any(String)]);

    await projectChoice(page, 'Claude 项目', '桌面端', 'Claude Code');
    await expect(desktop.getByText('在这个工作区开始编程')).toBeVisible();
    await expect(page.getByRole('button', { name: '切换到终端' })).toBeEnabled();
    await expect(page.getByRole('tab', { name: '配置文件' })).toHaveCount(0);
    await expect(desktop.getByRole('button', { name: /^思考强度/ })).toHaveCount(0);
    await desktop.getByRole('button', { name: /^选择模型/ }).click();
    const quick = page.getByRole('dialog', { name: /^选择模型/ });
    await expect(quick.getByRole('group').getByRole('button')).toHaveCount(2);
    await quick.getByRole('button', { name: '浏览全部模型' }).click();
    const library = page.getByRole('dialog', { name: '切换模型' });
    await expect(library.getByRole('group').getByRole('button')).toHaveCount(2);
    await expect(library.getByRole('button', { name: '双协议 Messages' })).toBeVisible();
    await library.getByRole('button', { name: 'Messages 模型' }).click();
    await expect.poll(async () => (await snapshot()).terminals[1]?.acpModel).toBe('messages');
    const failedRow = page.locator('.project-session.selected').getByRole('img', { name: '意外终止' });
    const failedStatus = desktop.getByRole('status').filter({ hasText: 'Claude Code 意外终止' });
    const input = desktop.getByLabel('ACP 编程指令');
    await input.fill('触发限流');
    await input.press('Enter');
    await expect(desktop.getByRole('alert')).toContainText('429 Too Many Requests');
    await expect(desktop.getByRole('alert')).toContainText('本轮配额已用完');
    await expect(failedRow).toBeVisible();
    await expect(failedStatus).toBeVisible();
    await expect(desktop.getByRole('button', { name: /思考与执行失败/ })).toBeVisible();
    await expect(desktop.getByRole('button', { name: /思考与执行已完成/ })).toHaveCount(0);
    await input.fill('触发请求异常');
    await input.press('Enter');
    await expect(desktop.getByRole('alert').last()).toContainText('上游服务连接超时');
    await expect(failedRow).toBeVisible();
    await expect(failedStatus).toBeVisible();
    await desktop.getByLabel('ACP 编程指令').fill('测试消息');
    await desktop.getByRole('button', { name: '发送指令' }).click();
    await expect(desktop.getByText('Claude fixture reply')).toBeVisible();
    await desktop.getByRole('button', { name: /思考与执行已完成/ }).click();
    await desktop.getByText('Bash', { exact: true }).click();
    await expect(page.locator('.project-session.selected').getByRole('img', { name: '已完成' })).toBeVisible();
    await expect(desktop.getByRole('button', { name: /思考与执行失败/ })).toBeVisible();
    const output = desktop.locator('.tool-output');
    await expect(output).toBeVisible();
    await expect(output).toContainText('fixture stdout');
    await expect(output).toContainText('fixture stderr');
    const record = (await snapshot()).terminals[1];
    expect(record).toMatchObject({ engine: 'claudeCode', mode: 'acp', name: 'Claude Code 2' });
    expect(record.sessionId).toBeTruthy();
    expect(record.sessionId).not.toBe(sessionId);
    await expect(page.evaluate(id => window.yispace.call('terminal.acp.configure', {
      id, configId:'model', value:'responses-only'
    }), record.id)).rejects.toThrow('Messages');
    await page.getByRole('button', { name: '切换到终端' }).click();
    await expect.poll(cliArgs).toEqual(['--resume', record.sessionId, '--dangerously-skip-permissions', '--settings', expect.any(String)]);
    await page.getByRole('button', { name: '切换到桌面端' }).click();
    await expect(desktop.getByText('Claude fixture reply')).toBeVisible();
    expect(readFileSync(join(workspace, 'loaded-id'), 'utf8')).toBe(record.sessionId);
    expect((await snapshot()).terminals.map(t => t.sessionId)).toEqual([sessionId, record.sessionId]);

    await projectChoice(page, 'Claude 项目', '从终端恢复', 'Claude Code');
    const restore = page.getByRole('dialog', { name: '恢复 Claude Code 会话 · Claude 项目' });
    await restore.getByLabel('恢复会话 ID').fill(sessionId);
    await restore.getByRole('button', { name: '恢复并打开' }).click();
    await expect(restore.getByRole('alert')).toContainText('已在项目列表中');
    const externalId = 'a0000001-0000-4000-b000-000000000004';
    await restore.getByLabel('恢复会话 ID').fill(externalId);
    await restore.getByRole('button', { name: '恢复并打开' }).click();
    await expect.poll(cliArgs).toEqual(['--resume', externalId, '--dangerously-skip-permissions', '--settings', expect.any(String)]);
    expect((await snapshot()).terminals[2]).toMatchObject({ mode: 'terminal', engine: 'claudeCode', sessionId: externalId });
  } finally {
    await app.close();
  }
});
