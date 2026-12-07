import { launchTestElectron } from './launch-electron';
import { createProject, hoverDockGuide, projectChoice } from './terminal-project-helpers';
import { test, expect } from '@playwright/test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs';
import { join, resolve, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';

test('project editing and deletion menus act on the clicked YiSpace records', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 项目菜单 '));
  const workspace = join(root, 'workspace');
  const data = join(root, 'data');
  const nativeSessions = join(root, 'codex', 'sessions');
  mkdirSync(workspace);
  mkdirSync(nativeSessions, { recursive: true });
  writeFileSync(join(workspace, 'keep.txt'), 'project file');
  writeFileSync(join(nativeSessions, 'keep.jsonl'), 'native history');
  const store = new Store(data);
  store.mutate(s => {
    s.settings.onboarded = true;
    s.terminalProjects.push({ id: 'project', name: '原项目', workspace });
    for (const [id, mode] of [['one', 'terminal'], ['two', 'acp']] as const) {
      s.terminals.push({ id, name: id, mode, engine: 'codex', projectId: 'project', workspace, createdAt: 1, updatedAt: 1 });
      const dir = join(data, 'terminal-state', id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'state.sqlite'), 'local index');
    }
    s.settings.terminalTabs = { ids: ['one', 'two'], selected: 'one' };
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: data, CODEX_HOME: join(root, 'codex') } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    const heading = page.locator('.project-heading');
    await heading.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '编辑项目' }).click();
    const edit = page.getByRole('dialog', { name: '编辑项目' });
    await expect(edit.getByRole('textbox')).toHaveCount(1);
    await edit.getByLabel('项目名称').fill('新名称');
    await edit.getByRole('button', { name: '保存' }).click();
    await expect(heading).toContainText('新名称');
    const toggle = heading.locator('.project-toggle');
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    const target = page.locator('.project-session[title="two"]');
    await target.click({ button: 'right' });
    await expect(page.getByRole('menuitem').last()).toHaveText('删除');
    await page.getByRole('menuitem', { name: '删除', exact: true }).click();
    const deleting = page.getByRole('dialog', { name: '删除会话？' });
    await expect(deleting).toContainText('two');
    await deleting.getByRole('button', { name: '取消' }).click();
    await expect(target).toBeVisible();
    await page.getByRole('tab', { name: /^two/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除', exact: true }).click();
    await deleting.getByRole('button', { name: '确认删除' }).click();
    await expect(target).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'one' })).toHaveAttribute('aria-selected', 'true');
    expect(existsSync(join(data, 'terminal-state', 'two'))).toBe(false);
    expect(existsSync(join(data, 'terminal-state', 'one'))).toBe(true);
    await heading.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '删除项目' }).click();
    const projectDialog = page.getByRole('dialog', { name: '删除项目？' });
    await expect(projectDialog).toContainText('全部 1 个会话');
    await projectDialog.getByRole('button', { name: '确认删除' }).click();
    await expect(heading).toHaveCount(0, { timeout: 15000 });
    await expect(page.getByRole('tablist', { name: '已打开的会话' }).getByRole('tab')).toHaveCount(0);
    expect(existsSync(join(data, 'terminal-state', 'one'))).toBe(false);
    expect(readFileSync(join(workspace, 'keep.txt'), 'utf8')).toBe('project file');
    expect(readFileSync(join(nativeSessions, 'keep.jsonl'), 'utf8')).toBe('native history');
  } finally {
    await app.close();
  }
});

test('binds an open desktop session by project and returns only the Weixin prompt reply', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace ACP 连接 '));
  const store = new Store(join(root, 'data'));
  store.mutate(s => { s.settings.onboarded = true; });
  store.close();
  const workspace = join(root, 'workspace');
  const bin = join(root, 'bin');
  const adapter = join(bin, 'node_modules/@agentclientprotocol/codex-acp/dist');
  mkdirSync(workspace);
  mkdirSync(adapter, { recursive: true });
  writeFileSync(join(bin, 'codex.cmd'), '@echo codex 1.0.0');
  writeFileSync(join(bin, 'codex-acp.cmd'), '@echo codex-acp 1.0.0');
  writeFileSync(join(adapter, 'index.js'), `
    if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
    const send = msg => console.log(JSON.stringify({jsonrpc:'2.0', ...msg}));
    require('readline').createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params} = JSON.parse(line);
      if (method === 'initialize') send({id,result:{protocolVersion:1,agentCapabilities:{},authMethods:[]}});
      if (method === 'session/new') send({id,result:{sessionId:require('crypto').randomUUID()}});
      if (method === 'session/prompt') {
        if (params.prompt[0].text === '测试意外终止') {
          send({id, result:{stopReason:'max_tokens'}});
          return;
        }
        send({method:'session/update',params:{sessionId:params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'回答 '+params.prompt[0].text}}}});
        send({id,result:{stopReason:'end_turn'}});
      }
      if (method === 'session/close') send({id,result:{}});
    });`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !['PATH', 'ELECTRON_RUN_AS_NODE'].includes(key.toUpperCase()))) as Record<string, string>;
  env.Path = bin + delimiter + process.env.PATH;
  env.YISPACE_DATA_DIR = join(root, 'data');
  env.CODEX_HOME = join(root, 'codex');
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    await app.evaluate(() => {
      const bus = (globalThis as any).acpChannelFixture = { inbox: [] as object[], sent: [] as string[] };
      globalThis.fetch = async (url, options) => {
        const address = String(url);
        if (address.includes('get_bot_qrcode')) return Response.json({ qrcode: 'fixture', qrcode_img_content: 'https://weixin.qq.com/fixture' });
        if (address.includes('get_qrcode_status')) return Response.json({ status: 'confirmed', bot_token: 'fixture', ilink_bot_id: 'bot', ilink_user_id: 'owner' });
        if (address.includes('getupdates')) return Response.json({ get_updates_buf: 'cursor', msgs: bus.inbox.splice(0) });
        if (address.includes('sendmessage')) { bus.sent.push(JSON.parse(String(options?.body)).msg.item_list[0].text_item.text); return Response.json({}); }
        throw Error('Unexpected fixture request');
      };
    });
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await createProject(page, '频道项目', workspace);
    await projectChoice(page, '频道项目', '桌面端');
    const state = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await expect.poll(async () => (await state()).terminalProcesses[0]?.acpConnected, { timeout: 15000 }).toBe(true);
    const id = (await state()).terminals[0].id;
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await page.getByRole('button', { name: '新增连接', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '新增连接' });
    await modal.getByRole('button', { name: /微信.*内置/ }).click();
    await modal.getByLabel('搜索绑定会话').fill('频道项目');
    await modal.getByRole('region', { name: '频道项目' }).getByRole('button', { name: /Codex 1/ }).click();
    await modal.getByRole('button', { name: '生成微信二维码' }).click();
    await expect(page.locator('.connection-state')).toHaveText('已连接', { timeout: 10000 });
    await page.evaluate(id => window.yispace.call('terminal.acp.send', { id, text: '桌面输入' }), id);
    await app.evaluate(() => (globalThis as any).acpChannelFixture.inbox.push({
      message_id: 'remote', from_user_id: 'owner', message_type: 1, context_token: 'context',
      item_list: [{ type: 1, text_item: { text: '微信输入' } }],
    }));
    await expect.poll(() => app.evaluate(() => (globalThis as any).acpChannelFixture.sent), { timeout: 15000 }).toEqual(['回答 微信输入']);
    await page.locator('.connection-conversation').click();
    await expect(page.locator('.acp-answer').last()).toContainText('回答 微信输入');
    await app.evaluate(() => (globalThis as any).acpChannelFixture.inbox.push({
      message_id: 'remote-failed', from_user_id: 'owner', message_type: 1, context_token: 'context',
      item_list: [{ type: 1, text_item: { text: '测试意外终止' } }],
    }));
    await expect.poll(() => app.evaluate(() => (globalThis as any).acpChannelFixture.sent), { timeout: 15000 })
      .toEqual(['回答 微信输入', '本轮 ACP 执行意外终止，请在桌面端查看原因。']);
    await expect(page.locator('.acp-working-indicator')).toContainText('意外终止');
    await page.evaluate(id => window.yispace.call('terminal.tab', { id, action: 'close' }), id);
    await expect.poll(async () => (await state()).connections?.records[0].error).toContain('打开');
    await page.evaluate(id => window.yispace.call('terminal.tab', { id, action: 'open' }), id);
    await expect.poll(async () => (await state()).connections?.records[0].status).toBe('connected');
  } finally { await app.close(); }
});

test('Work checks ACP before switching and keeps one session through both views', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace Work '));
  const dir = join(root, 'project');
  const bin = join(root, 'bin');
  const adapter = join(bin, 'node_modules/@agentclientprotocol/codex-acp/dist');
  mkdirSync(dir);
  writeFileSync(join(dir, 'fixture.txt'), 'context proof');
  writeFileSync(join(dir, 'example.html'), '<p title="提示">你好</p>');
  for (let i = 0; i < 10; i++) writeFileSync(join(dir, 'preview-' + i + '.txt'), 'preview ' + i);

  mkdirSync(adapter, { recursive: true });
  const data = join(root, 'data');
  const store = new Store(data);
  store.mutate((s) => {
    s.settings.onboarded = true;
    s.provider.customModels = ['saved/custom-model', 'test/custom-model', 'second'];
  });
  store.close();
  const session = '76d17fa6-a52d-43dc-ad53-1a38888da9ae';
  const shim = join(bin, 'codex-acp.cmd');
  writeFileSync(shim, '@echo off\r\nexit /b 1\r\n');
  const script = join(adapter, 'index.js');
  writeFileSync(script, 'process.exit(1)');
  writeFileSync(join(bin, 'codex.cmd'), '@echo off\r\necho codex 0.172.0 %*\r\n');
  const boot = join(root, 'boot.cjs');
  writeFileSync(
    boot,
    `require('electron').app.setAsDefaultProtocolClient = () => false;
    global.fetch = async url => {
      if (url !== 'https://yxai.chat/prod-api/ai-chat/model') throw Error('Unexpected URL');
      return Response.json([{modelId:'second',modelName:'目录模型',modelApiType:'Responses'},
        {modelId:'messages-only',modelApiType:'Messages'}]);
    };
    require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => key.toUpperCase() !== 'PATH' && key !== 'ELECTRON_RUN_AS_NODE',
    ),
  ) as Record<string, string>;
  env.Path = bin + delimiter + process.env.PATH;
  env.CODEX_HOME = join(root, 'codex');
  env.YISPACE_DATA_DIR = data;
  const app = await launchTestElectron({ args: [boot], env });
  try {
    const page = await app.firstWindow();
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    await page.getByRole('button', { name: '终端与桌面端', exact: true }).click();
    await createProject(page, '项目 A', dir);
    await projectChoice(page, '项目 A', '从终端恢复');
    await page.getByLabel('恢复会话 ID').fill(session);
    await page.getByRole('button', { name: '恢复并打开' }).click();
    await expect.poll(async () => (await snapshot()).terminalProcesses[0]?.status).toBe('running');
    await page.getByRole('button', { name: '切换到桌面端' }).click();
    await expect(page.getByText('配置 Codex ACP 环境')).toBeVisible();
    expect((await snapshot()).terminalProcesses[0].status).toBe('running');
    writeFileSync(
      script,
      `
      if(process.argv.includes('--version')) { console.log('codex-acp 2.13.0'); process.exit(0); }
      const send = data => console.log(JSON.stringify({jsonrpc:'2.0', ...data}));
      const update = (sessionId, text, messageId) => send({ method:'session/update', params:{sessionId,update:{sessionUpdate:'user_message_chunk',messageId,content:{type:'text',text}}}});
      const configOptions=[{id:'model',type:'select',category:'model',name:'Model',currentValue:'first',options:[{value:'first',name:'模型一'},{value:'second',name:'模型二'},{value:'adapter-only',name:'适配器内置'}]},
        {id:'reasoning_effort',type:'select',category:'thought_level',name:'Effort',currentValue:'medium',options:[{value:'medium',name:'中等'},{value:'high',name:'高'}]}];
      const config=JSON.parse(process.env.CODEX_CONFIG || '{}');
      configOptions[0].currentValue=config.model ?? 'first';
      configOptions[1].currentValue=config.model_reasoning_effort ?? 'medium';
      if (config.model && !configOptions[0].options.some(o=>o.value===config.model)) configOptions.pop();
      const allow = (id, sessionId, title, kind) => send({id,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId:id,title},options:[
        {optionId:'no',kind:'reject_once',name:'拒绝'}, {optionId:'yes',kind,name:'允许'}]}});
      // Keep the simulated tool running until the test has inspected streaming and queue state.
      const fs = require('node:fs');
      let timer;
      function pauseTool(stage, resume) {
        const marker = 'tool-' + stage;
        fs.writeFileSync(marker, '');
        timer = setInterval(() => {
          if (fs.existsSync(marker)) return;
          clearInterval(timer);
          resume();
        }, 20);
      }
      let prompt, promptSession, disconnectOnApproval, ignoreCancel;
      require('node:readline').createInterface({ input:process.stdin }).on('line',line=>{
        const {id,method,params,result}=JSON.parse(line);
        if(method==='initialize') send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}},authMethods:[]}});
        if(method==='session/new') send({id,result:{sessionId:require('node:crypto').randomUUID(),configOptions}});
        if(method==='session/load') {
          if (config.model === 'second' && config.model_reasoning_effort === 'high') {
            configOptions[0].currentValue = 'first';
            configOptions[1].currentValue = 'medium';
          }
          const history = require('fs').existsSync('long-history') ? '长会话内容。'.repeat(1600) : '终端历史已恢复';
          update(params.sessionId, history, 'history-user');
          update(params.sessionId, '[@image](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=)', 'history-user');
          const notify=update=>send({method:'session/update',params:{sessionId:params.sessionId,update}});
          notify({sessionUpdate:'agent_thought_chunk',messageId:'thought-one',content:{type:'text',text:'先分析工作区'}});
          notify({sessionUpdate:'agent_thought_chunk',messageId:'thought-next',content:{type:'text',text:'定位'}});
          notify({sessionUpdate:'agent_thought_chunk',messageId:'thought-next',content:{type:'text',text:'目标文件'}});
          notify({sessionUpdate:'tool_call',toolCallId:'test-output',title:'读取测试文件',status:'in_progress'});
          for(const data of ['读取成功','，共 2 行']) notify({sessionUpdate:'tool_call_update',toolCallId:'test-output',_meta:{terminal_output_delta:{terminal_id:'test-output',data}}});
          notify({sessionUpdate:'tool_call_update',toolCallId:'test-output',status:'completed',content:[]});
          notify({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'读取到了目标文件。'}});
          notify({sessionUpdate:'agent_thought_chunk',messageId:'thought-two',content:{type:'text',text:'再检查修改内容'}});
          notify({sessionUpdate:'tool_call',toolCallId:'empty',title:'无输出命令',status:'completed'});
          notify({sessionUpdate:'tool_call',toolCallId:'edit',title:'编辑文件',status:'completed',content:[{type:'diff',path:'fixture.txt',oldText:'before',newText:'after'}]});
          notify({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'回放示例回答'}});
          setTimeout(()=>send({id,result:{configOptions}}), 650);
        }
        if(method==='session/set_config_option'){
          const option = configOptions.find(o=>o.id===params.configId);
          const live = option && (option.options.some(o=>o.value===params.value) || params.value==='test/custom-model');
          require('fs').appendFileSync('model-changes.jsonl',JSON.stringify({pid:process.pid,id:params.configId,value:params.value,live:!!live})+'\\n');
          if(!live) send({id,error:{code:-32602,message:'Unknown configuration value'}});
          else { option.currentValue=params.value; send({id,result:{configOptions}}); }
        }
        if(method==='session/prompt' && params.prompt.some(block=>block.text==='进度检查')){
          setTimeout(()=>send({id,result:{stopReason:'end_turn'}}), 1200);
          return;
        }
        if(method==='session/prompt'){
          require('fs').writeFileSync('prompt.json',JSON.stringify(params.prompt));
          require('fs').writeFileSync('selection.json',JSON.stringify({
            model:configOptions[0].currentValue, effort:configOptions[1]?.currentValue ?? config.model_reasoning_effort,
          }));
          send({method:'session/update',params:{sessionId:params.sessionId,update:{sessionUpdate:'usage_update',used:32000,size:128000}}});
          prompt=id;
          promptSession=params.sessionId;
          disconnectOnApproval=params.prompt[0]?.text==='测试连接中断';
          ignoreCancel=params.prompt[0]?.text==='暂不响应中断';
          allow('start', promptSession, '读取工作区', 'allow_once');
        }
        if(id==='start' && result?.outcome.optionId==='yes') pauseTool('read', () => {
          if(disconnectOnApproval) process.exit(1);
          for(let i=0;i<24;i++)send({method:'session/update',params:{sessionId:promptSession,update:{sessionUpdate:'tool_call',toolCallId:'live'+prompt+'-'+i,title:'运行 '+i,status:i===0?'failed':'completed'}}});
          allow('permission', promptSession, '检查修改', 'allow_always');
        });
        if(id==='permission' && result?.outcome.optionId==='yes') pauseTool('check', () => {
          send({method:'session/update',params:{sessionId:promptSession,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'检查**完成**'}}}});
          send({id:prompt,result:{stopReason:'end_turn'}});
        });
        if(method==='session/cancel' && !ignoreCancel) {
          clearInterval(timer);
          for (const stage of ['read','check']) fs.rmSync('tool-' + stage,{force:true});
          allow('late', promptSession, '已取消的操作', 'allow_once');
        }
        if(id==='late' && result?.outcome.outcome==='cancelled') send({id:prompt,result:{stopReason:'cancelled'}});
        if(method==='session/close')send({id,result:{}});
      });`,
    );
    await page.getByRole('button', { name: '重新检测', exact: true }).click();
    await expect(page.getByRole('status',{name:'终端正在切换到桌面端'})).toBeVisible();
    await expect(page.getByText('终端历史已恢复')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('.project-session.selected').getByRole('img', { name: '已完成' })).toBeVisible();
    const strip = page.locator('.session-strip');
    await expect(strip.getByRole('button', { name: '新增会话' })).toHaveCount(0);
    await expect(strip.getByRole('button', { name: '更多窗口' })).toHaveCount(0);
    const selectedRow = page.locator('.project-session.selected');
    const alignedBadges = await selectedRow.evaluate(row => {
      const badge = row.querySelector('.acp-tag')!.getBoundingClientRect();
      const status = row.querySelector('.session-progress svg')!.getBoundingClientRect();
      const gap = status.left - badge.right;
      return gap >= 0 && gap <= 9 && row.getBoundingClientRect().right - status.right <= 10;
    });
    expect(alignedBadges).toBe(true);
    const firstTab = page.getByRole('tab', { name: /Codex 1/ });
    expect(await firstTab.locator('.tab-label').evaluate(el => el.clientWidth)).toBeGreaterThan(105);
    await expect(firstTab.locator('.acp-tag')).toHaveCSS('font-size', '8px');
    await expect(page.locator('.acp-turn-time')).toHaveCount(0);
    const historyMessage = page.locator('.acp-user-message').first();
    await expect(historyMessage).not.toContainText('base64');
    await expect(historyMessage.getByRole('img')).toHaveJSProperty('naturalWidth', 1);
    await expect(page.locator('.acp-batch')).toHaveCount(1);
    const batch = page.getByRole('button', {name:/思考与执行已完成/});
    await expect(batch).toHaveAttribute('aria-expanded','false');
    await app.evaluate(({ clipboard }) => { clipboard.writeText = async text => { (globalThis as any).copiedAnswer = text; }; });
    const copySessionId = strip.getByRole('button', { name: '复制会话ID' });
    await expect(strip).not.toContainText(session);
    await expect(copySessionId).toHaveText('会话ID');
    await copySessionId.click();
    await expect(copySessionId).toHaveText('已复制');
    expect(await app.evaluate(() => (globalThis as any).copiedAnswer)).toBe(session);
    await page.getByRole('button', {name:'复制回答'}).click();
    expect(await app.evaluate(() => (globalThis as any).copiedAnswer)).toBe('回放示例回答');
    await batch.click();
    await expect(page.locator('.acp-batch .copy-button')).toHaveCount(0);
    const thoughtGroups = page.locator('.acp-thought-group');
    await expect(thoughtGroups).toHaveCount(2);
    await expect(thoughtGroups.first().locator('summary')).toContainText('2 条');
    await expect(thoughtGroups.first().locator('summary')).toContainText('先分析工作区 · 定位目标文件');
    await expect(thoughtGroups.first().locator('.acp-thought-line').first()).toBeHidden();
    await thoughtGroups.first().locator('summary').click();
    await expect(thoughtGroups.first().locator('.acp-thought-line').first()).toBeVisible();
    await expect(thoughtGroups.first().locator('.acp-thought-line')).toHaveText(['先分析工作区', '定位目标文件']);
    await thoughtGroups.first().locator('summary').click();
    await expect(thoughtGroups.first().locator('.acp-thought-line').first()).toBeHidden();
    await expect(thoughtGroups.last().locator('summary')).toContainText('1 条');
    const processMessage = page.locator('details.acp-operation').filter({ has: page.locator('.acp-process-message') }).first();
    await expect(processMessage.locator('summary')).toContainText('读取到了目标文件。');
    await expect(processMessage.locator('.acp-process-message')).toBeHidden();
    await processMessage.locator('summary').click();
    await expect(processMessage.locator('.acp-process-message')).toBeVisible();
    await page.getByTitle('对比 fixture.txt').click();
    const diff = page.getByRole('tabpanel', {name:'Git 对比'});
    await expect(diff.locator('.diff-pair .removed')).toContainText('before');
    await expect(diff.locator('.diff-pair .added')).toContainText('after');
    await page.getByLabel('关闭对比 fixture.txt').click();
    await page.getByText('读取测试文件', {exact:true}).click();
    await expect(page.locator('.acp-operation[open] pre')).toHaveText('读取成功，共 2 行');
    await expect(page.getByText('无输出命令').locator('..')).not.toHaveJSProperty('tagName','SUMMARY');
    await page.getByRole('tab',{name:'会话',exact:true}).click();
    const history=page.locator('.session-history .history-row').first();
    await expect(history.locator('.acp-tag')).toBeVisible();
    const aligned=await history.evaluate(row=>{
      const badge=row.querySelector('.acp-tag')!.getBoundingClientRect();
      const name=row.querySelector('strong')!.getBoundingClientRect();
      return badge.left >= name.right && row.getBoundingClientRect().right - badge.right < 10 &&
        Math.abs((badge.top+badge.bottom-name.top-name.bottom)/2)<2;
    });
    expect(aligned).toBe(true);
    await page.getByRole('tab',{name:'文件',exact:true}).click();
    expect(await page.getByLabel('搜索文件',{exact:true}).evaluate(input=>{
      const field=input.getBoundingClientRect();
      const icon=input.parentElement!.querySelector('svg')!.getBoundingClientRect();
      return Math.abs((field.top+field.bottom-icon.top-icon.bottom)/2)<1 && field.left >= icon.right;
    })).toBe(true);
    const recId = (await snapshot()).terminals[0].id;
    await page.evaluate((id) => window.yispace.call('terminal.stop', id), recId);
    await expect(page.getByRole('heading', { name: 'ACP 未连接' })).toBeVisible();
    await page.getByRole('button', { name: '重新连接终端', exact: true }).click();
    const connecting = page.getByRole('status', { name: '正在连接 Codex ACP' });
    await expect(connecting).toBeVisible();
    await expect(connecting.locator('.mode-window.acp')).toBeVisible();
    await expect(connecting).toBeHidden({ timeout: 15000 });
    await page.getByLabel('ACP 编程指令').fill('检查工作区');
    const input = page.getByLabel('ACP 编程指令');
    await expect(input).toHaveCSS('resize','none');
    const initialInputHeight = await input.evaluate((el) => el.clientHeight);
    await input.fill(Array.from({ length: 20 }, (_, index) => `输入行 ${index + 1}`).join('\n'));
    const expandedInput = await input.evaluate((el) => ({ height: el.clientHeight, overflow: getComputedStyle(el).overflowY }));
    expect(expandedInput.height).toBeGreaterThan(initialInputHeight);
    expect(expandedInput.height).toBeLessThanOrEqual(360);
    expect(expandedInput.overflow).toBe('auto');
    await input.fill('检查工作区');
    await page.getByRole('button', { name: /^选择模型，/ }).click();
    const popup = page.locator('.model-picker:popover-open');
    await expect(popup.locator('h4')).toHaveText(['意心Ai模型库', '自定义模型']);
    await expect(popup.getByRole('group', { name: '意心Ai模型库' }).getByRole('button')).toHaveCount(1);
    await expect(popup.getByRole('group', { name: '自定义模型' }).getByRole('button', { name: /saved\/custom-model/ })).toBeVisible();
    await expect(popup.getByRole('button', { name: /适配器内置|messages-only/ })).toHaveCount(0);
    await expect(popup.getByRole('textbox')).toHaveCount(0);
    await popup.getByRole('button', { name: '浏览全部模型' }).click();
    await page.getByRole('dialog', { name: '切换模型' }).getByRole('button', { name: /test\/custom-model/ }).click();
    await expect(page.getByRole('button', { name: /^选择模型，/ })).toContainText('test/custom-model');
    await expect(page.getByLabel('ACP 编程指令')).toHaveValue('检查工作区');
    await page.getByRole('button', { name: /^选择模型，/ }).click();
    await popup.getByRole('button', { name: '目录模型' }).click();
    await expect(page.getByRole('button', { name: /^选择模型，/ })).toContainText('目录模型');
    await page.getByRole('button', { name: /^选择模型，/ }).click();
    await popup.getByRole('button', { name: /saved\/custom-model/ }).click();
    await expect(page.getByRole('button', { name: /^选择模型，/ })).toContainText('saved/custom-model');
    const writes = readFileSync(join(dir, 'model-changes.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(writes.map(({value, live}) => [value, live])).toEqual([
      ['test/custom-model', true], ['second', true], ['saved/custom-model', false],
    ]);
    expect(new Set(writes.map(({pid}) => pid)).size).toBe(1);
    await expect.poll(async () => (await snapshot()).terminals[0].acpModel).toBe('saved/custom-model');
    await page.getByRole('button', { name: /^思考强度，/ }).click();
    await page.getByRole('slider', { name: '思考强度' }).press('End');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', {name:'思考强度，当前为Ultra'})).toBeVisible();
    await expect.poll(async () => (await snapshot()).terminals[0].acpReasoningEffort).toBe('ultra');
    await page.getByRole('button', {name:'思考强度，当前为Ultra'}).click();
    await page.getByRole('button', { name: '模型默认' }).click();
    await expect.poll(async () => (await snapshot()).terminals[0].acpReasoningEffort).toBe('default');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^思考强度，/ }).click();
    await page.getByRole('slider', { name: '思考强度' }).press('End');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await snapshot()).terminals[0].acpReasoningEffort).toBe('ultra');
    await page
      .locator('.tree-entry')
      .filter({ hasText: 'fixture.txt' })
      .dragTo(page.getByLabel('ACP 编程指令'));
    await expect(page.getByLabel('移除附件 fixture.txt')).toBeVisible();
    const pasteScreenshot = () => input.evaluate((el) => {
      const clip = new DataTransfer();
      const bytes = Uint8Array.from(
        atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),
        (c) => c.charCodeAt(0),
      );
      clip.items.add(new File([bytes], 'screen.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clip, bubbles: true, cancelable: true }));
    });
    await pasteScreenshot();
    await expect(page.getByLabel('移除附件 screen.png')).toBeVisible();
    await expect(page.getByRole('button', { name: '切换 Markdown 展示' })).toHaveCount(0);
    await page.getByRole('button', { name: '发送指令' }).click();
    await expect(page.getByRole('button', { name: '停止生成' })).toHaveClass('stop-button');
    await expect(page.locator('.acp-user-message').last().getByRole('img', { name: 'screen.png' })).toHaveJSProperty('naturalWidth', 1);
    await expect(page.locator('.acp-working-indicator .acp-turn-time')).toContainText('本轮用时');
    await expect(page.getByRole('status').filter({ hasText: 'Codex 正在工作中' })).toBeVisible();
    const transcript = page.locator('.acp-transcript');
    const distanceFromBottom = () => transcript.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    const scrollBottom = page.getByRole('button', { name: '滚动到底部' });
    const waitForTool = (stage: 'read' | 'check') => expect.poll(() => existsSync(join(dir, 'tool-' + stage))).toBe(true);
    const finishTool = async (stage: 'read' | 'check') => {
      await waitForTool(stage);
      unlinkSync(join(dir, 'tool-' + stage));
    };
    await waitForTool('read');
    await expect(page.locator('.acp-permission')).toHaveCount(0);
    await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
    await expect(scrollBottom).toBeHidden();
    await expect(page.locator('.acp-working-indicator')).toBeInViewport();
    await finishTool('read');

    const runningBatch = page.locator('.acp-batch').last();
    const toggle = runningBatch.getByRole('button', { name: /思考与执行中/ });
    const items = runningBatch.locator('.batch-items');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(items.locator('.acp-operation-row')).toHaveCount(24);
    await expect(toggle.locator('small')).toHaveText('24 条');
    await expect(items.locator('[data-state="failed"]')).toHaveText('失败');
    expect(await items.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);

    await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
    await expect(scrollBottom).toBeHidden();
    await transcript.evaluate(el => { el.scrollTop = 0; });
    await expect(scrollBottom).toBeVisible();
    await scrollBottom.click();
    await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
    await expect(scrollBottom).toBeHidden();
    const usage = page.getByRole('button', { name: '查看上下文用量' });
    await expect(usage).toHaveText('');
    await expect(page.getByRole('button', { name: '会话模型与思考等级' })).toHaveCount(0);
    const usageLeft = await usage.evaluate((button) => button.getBoundingClientRect().left);
    const modelLeft = await page.getByRole('button', { name: /^选择模型，/ }).evaluate((button) => button.getBoundingClientRect().left);
    expect(usageLeft).toBeLessThan(modelLeft);
    await usage.hover();
    const details = page.getByRole('group', { name: '查看上下文用量' });
    await expect(details).toBeVisible();
    await details.hover();
    await expect(details).toContainText('96,000 tokens');
    await page.locator('.project-heading').hover();
    await expect(details).toBeHidden();
    await usage.click();
    await expect(page.getByText('32,000 tokens（25%）')).toBeVisible();
    await expect(page.getByText('96,000 tokens')).toBeVisible();
    await page.keyboard.press('Escape');
    await toggle.click();
    await expect(items).toBeHidden();
    await toggle.click();
    await expect(items.locator('.acp-operation-row')).toHaveCount(24);
    expect(JSON.parse(readFileSync(join(dir, 'selection.json'), 'utf8'))).toEqual({
      model: 'saved/custom-model', effort: 'ultra',
    });
    const blocks = JSON.parse(readFileSync(join(dir, 'prompt.json'), 'utf8'));
    expect(blocks).toContainEqual(
      expect.objectContaining({ type: 'image', mimeType: 'image/png', data: expect.any(String) }),
    );
    expect(blocks).toContainEqual(
      expect.objectContaining({ type: 'text', text: expect.stringContaining('context proof') }),
    );
    await expect(page.locator('.project-session.selected').getByRole('img', { name: '进行中' })).toBeVisible();
    await finishTool('check');
    const completed = page.getByRole('status').filter({ hasText: 'Codex 已完成，' });
    await expect(completed).toContainText(/本轮用时 (\d+分 )?\d+秒/);
    const completedBatch = runningBatch.getByRole('button', { name: /思考与执行已完成/ });
    await expect(completedBatch).toHaveAttribute('aria-expanded', 'false');
    await expect(completedBatch.locator('small')).toHaveText('24 条');
    await expect(items).toHaveCount(0);
    await expect(page.locator('.acp-answer strong').last()).toHaveText('完成');
    const duration = await completed.textContent();
    await expect.poll(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100));
      return completed.textContent();
    }).toBe(duration);
    await input.fill('再检查一次');
    await page.getByRole('button', { name: '发送指令' }).click();
    await finishTool('read');
    await waitForTool('check');
    await expect(page.locator('.acp-turn-time')).toHaveCount(1);
    await expect(completed).toHaveCount(0);
    await page.getByRole('button', { name: '切换到终端' }).click();
    await expect(page.getByText('执行完成后切换到终端')).toBeVisible();
    const reverseAnimation = page.waitForFunction(() => {
      const el = document.querySelector<HTMLElement>('.mode-transition[aria-label="桌面端正在切换到终端"]');
      return !!el?.offsetHeight;
    }, undefined, { polling: 'raf', timeout: 15000 });
    await finishTool('check');
    await reverseAnimation;
    // The queued switch runs after the adapter acknowledges the completed turn.
    await expect(page.locator('.xterm')).toBeVisible({ timeout: 15000 });
    const s = await snapshot();
    expect(s.terminals).toHaveLength(1);
    expect(s.terminals[0]).toMatchObject({ mode: 'terminal', sessionId: session });
    expect(s.terminalProcesses.filter((p) => p.status === 'running')).toHaveLength(1);
    await projectChoice(page, '项目 A', '桌面端');
    await expect(connecting).toBeVisible();
    const tabs = page.getByRole('tablist', { name: '已打开的会话' });
    await tabs.getByRole('tab', { name: 'Codex 1' }).click();
    await expect(page.locator('.xterm')).toBeVisible();
    await tabs.getByRole('tab', { name: 'Codex 2' }).click();
    await expect(page.locator('.project-session.selected').getByRole('img', { name: '等待输入' })).toBeVisible();
    await expect(connecting).toBeHidden();
    await expect(page.locator('.work-folder .workbench-item')).toHaveCount(2);
    await expect(page.locator('.work-folder')).toHaveCount(1);
    expect((await snapshot()).terminals[1].sessionId).toBeUndefined();
    const emptyId = (await snapshot()).terminals[1].id;
    await page.getByRole('button', { name: '切换到终端' }).click();
    await expect(page.locator('.xterm')).toBeVisible();
    await page.getByRole('button', { name: '切换到桌面端' }).click();
    await expect(page.getByLabel('ACP 编程指令')).toBeVisible();
    expect((await snapshot()).terminals[1]).toMatchObject({ id: emptyId, mode: 'acp' });
    const tablist = page.getByRole('tablist', { name: '已打开的会话' });
    const second = tablist.getByRole('tab', { name: 'Codex 2' });
    const queue = page.getByRole('group', { name: '指令队列' });
    const queueButton = page.getByRole('button', { name: '加入指令队列' });
    await input.fill('第一条指令');
    await input.press('Enter');
    await waitForTool('read');
    await input.fill('第二条指令');
    await page.locator('.tree-entry').filter({ hasText: 'fixture.txt' }).dragTo(input);
    await expect(queueButton).toBeEnabled();
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await input.fill('第三条指令');
    await queueButton.click();
    await expect(queue.locator('summary')).toHaveText('待执行 · 2 条指令');
    await expect(page.locator('.acp-user')).toHaveText(['第一条指令']);
    expect(JSON.parse(readFileSync(join(dir, 'prompt.json'), 'utf8'))[0].text).toBe('第一条指令');

    await tablist.getByRole('tab', { name: 'Codex 1' }).click();
    await expect(queue).toBeHidden();
    await second.click();
    await queue.locator('summary').click();
    await expect(queue.getByRole('listitem').locator('span')).toHaveText(['第二条指令\n📎 fixture.txt', '第三条指令']);
    await finishTool('read');
    await finishTool('check');
    await expect(page.locator('.acp-user').last()).toHaveText('第二条指令\n📎 fixture.txt');
    await expect(queue.locator('summary')).toHaveText('待执行 · 1 条指令');
    await waitForTool('read');
    expect(JSON.parse(readFileSync(join(dir, 'prompt.json'), 'utf8'))).toContainEqual(
      expect.objectContaining({ type: 'text', text: expect.stringContaining('context proof') }),
    );

    await page.getByRole('button', { name: '停止生成' }).click();
    await expect(queue.locator('summary')).toHaveText('已暂停 · 1 条指令');
    await expect(page.locator('.acp-user')).toHaveCount(2);
    await queue.getByRole('button', { name: '继续队列' }).click();
    await expect(page.locator('.acp-user').last()).toHaveText('第三条指令');
    await expect(queue).toBeHidden();
    await input.fill('待清除指令');
    await queueButton.click();
    await queue.getByRole('button', { name: '清空队列' }).click();
    await expect(queue).toBeHidden();
    await finishTool('read');
    await finishTool('check');
    await expect(page.getByRole('button', { name: '停止生成' })).toBeHidden();
    await expect(page.locator('.acp-user')).toHaveCount(3);

    const enqueue = async (text: string) => {
      await input.fill(text);
      await queueButton.click();
      await expect(input).toHaveValue('');
    };
    const finishPrompt = async () => {
      await finishTool('read');
      await finishTool('check');
    };
    const rows = queue.getByRole('listitem');
    const sendNow = (row: typeof rows) => row.getByRole('button', { name: '立即发送' }).click();
    await input.fill('等待中的回合');
    await input.press('Enter');
    await waitForTool('read');
    await enqueue('同名指令');
    await input.fill('同名指令');
    await page.locator('.tree-entry').filter({ hasText: 'fixture.txt' }).dragTo(input);
    await queueButton.click();
    await expect(input).toHaveValue('');
    await enqueue('保留原顺序');
    await queue.locator('summary').click();
    const withFile = rows.filter({ hasText: 'fixture.txt' });
    await sendNow(withFile);
    await expect(page.locator('.acp-user').last()).toHaveText('同名指令\n📎 fixture.txt');
    await expect(rows.locator('span')).toHaveText(['同名指令', '保留原顺序']);
    await waitForTool('read');
    expect(JSON.parse(readFileSync(join(dir, 'prompt.json'), 'utf8'))).toContainEqual(
      expect.objectContaining({ type: 'text', text: expect.stringContaining('context proof') }),
    );
    await finishPrompt();
    await expect(page.locator('.acp-user').last()).toHaveText('同名指令');
    await enqueue('从暂停队列单独发送');
    await page.getByRole('button', { name: '停止生成' }).click();
    await expect(queue.locator('summary')).toHaveText('已暂停 · 2 条指令');
    await sendNow(rows.filter({ hasText: '从暂停队列单独发送' }));
    await expect(page.locator('.acp-user').last()).toHaveText('从暂停队列单独发送');
    await finishPrompt();
    await expect(queue.getByRole('button', { name: '继续队列' })).toBeEnabled();
    await expect(queue.locator('summary')).toHaveText('已暂停 · 1 条指令');
    await queue.getByRole('button', { name: '继续队列' }).click();
    await expect(page.locator('.acp-user').last()).toHaveText('保留原顺序');
    await finishPrompt();
    await expect(page.getByRole('button', { name: '停止生成' })).toBeHidden();

    // An adapter that ignores cancel must release its old connection before dispatching the selected item.
    await page.evaluate(async (id) => {
      await window.yispace.call('terminal.acp.configure', { id, configId: 'model', value: 'second' });
      await window.yispace.call('terminal.acp.configure', { id, configId: 'reasoning_effort', value: 'high' });
    }, emptyId);
    const originalSession = (await snapshot()).terminals.find(t => t.id === emptyId)!.sessionId;
    await input.fill('暂不响应中断');
    await page.getByRole('button', { name: '发送指令' }).click();
    await waitForTool('read');
    await enqueue('重连后顺序执行');
    await enqueue('重连后立即执行');
    await queue.locator('summary').click();
    await sendNow(rows.filter({ hasText: '重连后立即执行' }));
    await expect(page.locator('.acp-user').last()).toHaveText('重连后立即执行', { timeout: 20000 });
    expect((await snapshot()).terminals.find(t => t.id === emptyId)!.sessionId).toBe(originalSession);
    await waitForTool('read');
    expect(JSON.parse(readFileSync(join(dir, 'selection.json'), 'utf8'))).toEqual({ model: 'second', effort: 'high' });
    await finishPrompt();
    await expect(page.locator('.acp-user').last()).toHaveText('重连后顺序执行');
    await finishPrompt();
    await expect(queue).toBeHidden();
    await expect(page.getByRole('button', { name: '停止生成' })).toBeHidden();

    await input.fill('测试连接中断');
    await input.press('Enter');
    await waitForTool('read');
    await input.fill('重连后的指令');
    await pasteScreenshot();
    await expect(page.getByLabel('移除附件 screen.png')).toBeVisible();
    await queueButton.click();
    await expect(queue.locator('summary')).toHaveText('待执行 · 1 条指令');
    await finishTool('read');
    const resumeQueue = queue.getByRole('button', { name: '继续队列' });
    await expect(resumeQueue).toBeVisible();
    await expect(resumeQueue).toBeDisabled();
    await page.getByRole('button', { name: '重新连接终端', exact: true }).click();
    await expect(resumeQueue).toBeEnabled({ timeout: 15000 });
    await resumeQueue.click();
    const resumedMessage = page.locator('.acp-user').last();
    await expect(resumedMessage.getByRole('img', { name: 'screen.png' })).toHaveJSProperty('naturalWidth', 1);
    await expect(resumedMessage).toHaveText('重连后的指令');
    expect(JSON.parse(readFileSync(join(dir, 'prompt.json'), 'utf8'))).toContainEqual(
      expect.objectContaining({ type: 'image', mimeType: 'image/png', data: expect.any(String) }),
    );
    await finishTool('read');
    await finishTool('check');
    await expect(page.getByRole('button', { name: '停止生成' })).toBeHidden();

    await page.getByLabel('ACP 编程指令').fill('待发送的草稿');
    await tablist.getByRole('tab', { name: 'Codex 1' }).click();
    await second.click();
    await expect(page.getByLabel('ACP 编程指令')).toHaveValue('待发送的草稿');
    await tablist.locator('.session-tab').last().dragTo(tablist.locator('.session-tab').first());
    await expect(tablist.getByRole('tab').first()).toContainText('Codex 2');
    await page.locator('.project-toggle').click();
    await expect(page.locator('.project-session')).toHaveCount(0);
    await second.click();
    await expect(page.locator('.project-session.selected')).toContainText('Codex 2');
    await page.locator('.project-session.selected').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '置顶', exact: true }).click();
    await expect(page.locator('.project-session').first()).toContainText('Codex 2');
    await second.click({ button: 'right' });
    const tabMenu = page.getByRole('menu', { name: '标签操作' });
    for (const action of ['重命名', '全部关闭', '关闭其他', '关闭左侧', '关闭右侧'])
      await expect(tabMenu.getByRole('menuitem', { name: action, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await second.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
    await page.getByLabel('会话名称').fill('Codex 2 评审');
    await page.getByRole('dialog').getByRole('button', { name: '保存' }).click();
    await tablist.getByLabel('关闭标签 Codex 2 评审').click();
    await expect(tablist.getByRole('tab')).toHaveCount(1);
    expect((await snapshot()).terminalProcesses.find((p) => p.id === emptyId)?.status).toBe('running');
    const secondRow = page.locator('.project-session').filter({ hasText: 'Codex 2' });
    await secondRow.click();
    await expect(second).toHaveAttribute('aria-selected', 'true');
    await input.fill('进度检查');
    await page.getByRole('button', { name: '发送指令' }).click();
    await expect(secondRow.getByRole('img', { name: '进行中' })).toBeVisible();
    await tablist.getByRole('tab', { name: 'Codex 1' }).click();
    await expect(secondRow.getByRole('img', { name: '已完成' })).toBeVisible();
    await second.click();
    await page.locator('.tree-entry').filter({ hasText: 'example.html' }).click();
    await page.getByLabel('编辑文件', { exact: true }).click();
    const htmlEditor = page.getByRole('textbox', { name: '编辑文件内容' });
    const colors = page.locator('.file-editor-colors');
    await expect(colors.locator('.hljs-name').first()).toHaveText('p');
    await expect(colors.locator('.hljs-attr')).toHaveText('title');
    await htmlEditor.fill('<main>中文 &amp; 文本</main>');
    await htmlEditor.press('Control+End');
    await htmlEditor.pressSequentially('<br>');
    await expect(colors.locator('.hljs-name')).toHaveText(['main', 'main', 'br']);
    await expect(colors.locator('main, br')).toHaveCount(0);
    const pane = page.locator('.dock-group');
    const fileTab = page.getByRole('tab', { name: /example\.html/ });
    await hoverDockGuide(page, fileTab, pane, 'right');
    await page.mouse.up();
    await expect(pane).toHaveCount(2);
    await expect(pane.last().getByLabel('编辑文件内容')).toHaveValue('<main>中文 &amp; 文本</main><br>');
    await expect(pane.first().getByRole('tab', { selected: true })).toBeVisible();
    const divider = page.getByRole('separator', { name: '调整分屏大小' });
    await expect(divider).toHaveAttribute('aria-orientation', 'vertical');
    await divider.press('ArrowLeft');
    await expect(divider).toHaveAttribute('aria-valuenow', '45');
    await hoverDockGuide(page, fileTab, pane.first(), 'center');
    await page.mouse.up();
    await expect(pane).toHaveCount(1);
    await expect(htmlEditor).toHaveValue('<main>中文 &amp; 文本</main><br>');
    await fileTab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '向下分屏' }).click();
    await expect(divider).toHaveAttribute('aria-orientation', 'horizontal');
    await fileTab.dragTo(pane.first().locator('.session-strip'), { targetPosition: { x: 6, y: 10 } });
    await expect(pane).toHaveCount(1);
    await htmlEditor.press('Control+s');
    expect(await page.locator('.file-preview > pre').textContent()).toBe('<main>中文 &amp; 文本</main><br>');
    expect(readFileSync(join(dir, 'example.html'), 'utf8')).toBe('<main>中文 &amp; 文本</main><br>');
    await page.getByLabel('关闭标签 example.html').click();
    for (let i = 0; i < 10; i++) await page.locator('.tree-entry').filter({hasText:'preview-' + i + '.txt'}).click();
    const overflow = strip.getByRole('button', { name: '更多窗口' });
    const wideCount = await tablist.getByRole('tab').count();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 680));
    await expect.poll(() => tablist.getByRole('tab').count()).toBeLessThan(wideCount);
    expect(await overflow.evaluate(button => {
      const rail = button.parentElement!;
      return Math.abs(rail.getBoundingClientRect().right - button.getBoundingClientRect().right) <= 1 &&
        rail.scrollWidth === rail.clientWidth;
    })).toBe(true);
    await overflow.click();
    await page.getByRole('menu',{name:'其他打开的窗口'}).getByRole('menuitem',{name:'preview-0.txt'}).click();
    await expect(page.getByRole('tabpanel',{name:'文件预览'})).toContainText('preview 0');
    await page.getByLabel('编辑文件', { exact: true }).click();
    await page.getByLabel('编辑文件内容').fill('edited preview');
    await page.locator('.tree-entry').filter({ hasText: 'preview-1.txt' }).click();
    await page.locator('.tree-entry').filter({ hasText: 'preview-0.txt' }).click();
    await expect(page.getByLabel('编辑文件内容')).toHaveValue('edited preview');
    await page.getByLabel('编辑文件内容').press('Control+s');
    await expect(page.locator('.file-preview > pre')).toContainText('edited preview');
    expect(readFileSync(join(dir, 'preview-0.txt'), 'utf8')).toBe('edited preview');
    const doc = tablist.getByRole('tab',{name:'preview-0.txt'});
    await doc.click({button:'right'});
    await page.getByRole('menuitem',{name:'关闭右侧'}).click();
    await doc.click({button:'right'});
    await page.getByRole('menuitem',{name:'关闭其他'}).click();
    await expect(tablist.getByRole('tab')).toHaveCount(1);
    await expect(page.getByRole('tabpanel',{name:'文件预览'})).toContainText('edited preview');
    await doc.click({button:'right'});
    await page.getByRole('menuitem',{name:'全部关闭'}).click();
    await expect(tablist.getByRole('tab')).toHaveCount(0);
    await expect(overflow).toHaveCount(0);
    expect((await snapshot()).terminals).toHaveLength(2);
    const surface = pane.locator('.dock-surface');
    const newSession = surface.getByRole('button', { name: '新建会话' });
    await expect(newSession).toBeVisible();
    const alignment = await surface.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const first = el.querySelector('.empty-icon')!.getBoundingClientRect();
      const last = el.querySelector('button')!.getBoundingClientRect();
      return [Math.abs(last.left + last.right - bounds.left - bounds.right),
        Math.abs(first.top + last.bottom - bounds.top - bounds.bottom)];
    });
    for (const error of alignment) expect(error).toBeLessThan(3);
    await page.screenshot({ path: test.info().outputPath('new-session-centered.png') });

    writeFileSync(join(dir, 'long-history'), '');
    await page.locator('.project-session').filter({ hasText: 'Codex 1' }).click();
    const desktopMode = page.getByRole('button', { name: '切换到桌面端' });
    await desktopMode.click();
    await expect(page.locator('.acp-user').first()).toContainText('长会话内容', { timeout: 15000 });
    await expect.poll(distanceFromBottom).toBeLessThanOrEqual(1);
    const readingTop = await transcript.evaluate(el => { el.scrollTop = 170; return el.scrollTop; });
    expect(readingTop).toBeGreaterThan(150);
    await expect(scrollBottom).toBeVisible();
    await page.getByRole('button', { name: '切换到终端' }).click();
    await expect(page.locator('.xterm')).toBeVisible();
    await desktopMode.click();
    await expect(page.locator('.acp-user').first()).toContainText('长会话内容', { timeout: 15000 });
    await expect.poll(() => transcript.evaluate(el => el.scrollTop)).toBeCloseTo(readingTop, 0);
  } finally {
    await app.close();
  }
});
