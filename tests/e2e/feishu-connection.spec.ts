import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';

test('connects a Feishu group from a short window and binds private chat by CLI login', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-feishu-'));
  const bootstrap = join(root, 'bootstrap.cjs');
  const fakeCli = join(root, 'fixture.cjs');
  writeFileSync(join(root, 'lark-cli.exe'), '');
  writeFileSync(
    fakeCli,
    [
      "const fs = require('fs'), path = require('path');",
      'const args = process.argv.slice(2), flag = name => path.join(__dirname, name);',
      "if (args.includes('install') && !fs.existsSync(flag('install-retried'))) { fs.writeFileSync(flag('install-retried'),'1'); process.exit(1); }",
      "else if (args.includes('install')) fs.writeFileSync(flag('cli-ready'), '1');",
      "else if (args.includes('exec')) fs.writeFileSync(flag('im-ready'), '1');",
      "else if (process.env.HERMES_HOME || process.env.OPENCLAW_CLI || process.env.LARK_CHANNEL || process.env.LARKSUITE_CLI_CONFIG_DIR !== flag('lark-config')) process.exit(3);",
      "else if (args.includes('--version')) { if (!fs.existsSync(flag('cli-ready'))) process.exit(1); console.log('1.0.test'); }",
      "else if (args.includes('--help')) console.log('IM');",
      "else if (args.includes('init')) { console.log('https://open.feishu.cn/setup?code=test'); setTimeout(() => {}, 900); }",
      "else if (args.includes('--no-wait') && !fs.existsSync(flag('auth-retried'))) { fs.writeFileSync(flag('auth-retried'),'1'); console.error(JSON.stringify({ok:false,error:{type:'network',subtype:'transport_error',code:503,message:'connection refused https://accounts.feishu.cn/?code=private-fixture'}})); process.exit(1); }",
      "else if (args.includes('--no-wait') && args.includes('offline_access')) console.log(JSON.stringify({device_code:'fixture',verification_url:'https://accounts.feishu.cn/verify?user_code=fixture'}));",
      "else if (args.includes('--device-code') && args.includes('fixture')) { setTimeout(() => console.log(JSON.stringify({event:'authorization_complete',user_open_id:'ou_owner'})), 650); }",
      "else if (args.includes('auth')) console.log(JSON.stringify({identities:{bot:{verified:true,status:'ready',openId:'ou_test',appName:'测试机器人'}}}));",
      "else if (args.includes('+messages-send') && args.includes('--user-id') && args.includes('ou_owner')) console.log(JSON.stringify({ok:true,data:{chat_id:'oc_private'}}));",
      "else if (args.includes('get')) console.log(JSON.stringify({ok:true,data:{chat_mode:'group'}}));",
      "else if (args.includes('api')) { const q=JSON.parse(args[args.indexOf('--params')+1]); if(!['oc_private','oc_test_group'].includes(q.container_id)) process.exit(1); console.log(JSON.stringify({code:0,data:{has_more:false,items:[{message_id:'om_history',chat_id:q.container_id,create_time:String(Date.now()),sender:{sender_type:'user',id:'ou_owner'},msg_type:'text',body:{content:JSON.stringify({text:'@_user_1 测试 CLI 收取'})},mentions:[{id:'ou_test',key:'@_user_1',name:'测试机器人'}]}]}})); }",
      'else process.exit(1);',
    ].join('\n'),
  );
  writeFileSync(
    bootstrap,
    [
      "const {app} = require('electron'), cp = require('node:child_process'), fs = require('node:fs');",
      'app.setAsDefaultProtocolClient = () => false;',
      "app.setPath('userData', " + JSON.stringify(join(root, 'profile')) + ');',
      'const exists = fs.existsSync, spawn = cp.spawn;',
      'fs.existsSync = file => /lark-im[\\\\/]SKILL\\.md$/.test(String(file)) ? exists(' +
        JSON.stringify(join(root, 'im-ready')) +
        ') : exists(file);',
      "cp.spawn = (file, args, opts) => /lark-cli\\.exe$/i.test(file) || args[0]?.endsWith('npm-cli.js') ? spawn(" +
        JSON.stringify(process.execPath) +
        ', [' +
        JSON.stringify(fakeCli) +
        ', ...args], opts) : spawn(file,args,opts);',
      'require(' + JSON.stringify(resolve('dist/main/index.js')) + ');',
    ].join('\n'),
  );
  const store = new Store(join(root, 'data'));
  store.mutate((s) => {
    for (const id of ['普通', '置顶', '已归档', '定时任务'])
      s.conversations.push({
        id,
        name: id,
        kind: 'group',
        avatar: '',
        members: [],
        leaderId: '',
        readSeq: 0,
        createdAt: 1,
        updatedAt: 1,
        pinnedAt: id === '置顶' ? 1 : undefined,
        archivedAt: id === '已归档' ? 2 : undefined,
        scheduleId: id === '定时任务' ? 'schedule' : undefined,
      });
  });
  store.close();
  const env = {
    ...process.env,
    YISPACE_DATA_DIR: join(root, 'data'),
    HERMES_HOME: join(root, 'hermes'),
    OPENCLAW_CLI: '1',
    LARK_CHANNEL: '1',
    LARKSUITE_CLI_CONFIG_DIR: join(root, 'lark-config'),
  } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path')!;
  env[pathKey] = root + ';' + env[pathKey];
  const app = await launchTestElectron({ args: [bootstrap], env });
  try {
    const page = await app.firstWindow();
    await expect(page.getByText('跳过登录，直接进入')).toBeVisible();
    await page.evaluate(async () => {
      await window.yispace.call('onboard.skip');
      const a = await window.yispace.call<{ id: string }>('agent.save', { name: '测试伙伴' });
      await window.yispace.call('conversation.direct', a.id);
    });
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '连接', exact: true }).click();
    await page.getByRole('button', { name: /飞书.*CLI/ }).click();
    const modal = page.getByRole('dialog', { name: '新增连接' });
    const next = modal.getByRole('button', { name: '下一步' });
    await expect(next).toBeDisabled();
    await expect(modal.locator('.feishu-check').first()).toContainText('已安装');
    await expect(modal.getByRole('button', { name: 'Node.js 官网' })).toHaveCount(0);
    await expect(modal.locator('.feishu-check').nth(1)).toContainText('未安装');
    await modal.getByRole('button', { name: '安装飞书 CLI' }).click();
    await expect(modal.getByText('npm install -g @larksuite/cli')).toBeVisible();
    await modal.getByRole('button', { name: '安装飞书 CLI' }).click();
    await expect(modal.getByRole('progressbar')).toHaveAttribute('value', '100');
    await modal.getByRole('button', { name: '安装飞书 IM 插件' }).click();
    await expect(modal.getByRole('progressbar', {name: '飞书 IM 插件安装进度'})).toHaveAttribute('value', '100');
    await next.click();
    await expect(modal.getByLabel('飞书会话类型')).toHaveValue('p2p');
    await expect(modal.getByText(/首次连接需扫两张码/)).toBeVisible();
    await expect(modal.getByPlaceholder(/oc_/)).toHaveCount(0);
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 1000, height: 520, deviceScaleFactor: 1, mobile: false,
    });
    await modal.getByLabel('飞书会话类型').selectOption('group');
    const choices = modal.getByRole('group', { name: '选择绑定会话' }).getByRole('button');
    await expect(choices).toHaveCount(3);
    await expect(choices.first()).toContainText('置顶');
    await expect(choices.last()).toContainText('普通');
    await modal.getByRole('button', { name: /测试伙伴.*单聊/ }).click();
    const submit = modal.getByRole('button', { name: '配置飞书机器人' });
    await expect(submit).toBeDisabled();
    await modal.getByPlaceholder('oc_…').fill('oc_test_group');
    const body = modal.locator('.connection-add-body');
    expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await body.hover({ position: { x: 8, y: 40 } });
    await page.mouse.wheel(0, 900);
    await expect(submit).toBeInViewport();
    await session.send('Emulation.clearDeviceMetricsOverride');
    await submit.click();
    await expect(page.getByAltText('飞书连接二维码')).toBeVisible();
    await expect(page.getByRole('list', { name: '飞书私聊扫码进度' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '打开飞书配置页' })).toBeVisible();
    await expect(page.getByText('飞书机器人身份已验证')).toBeVisible();
    await expect(page.locator('.connection-summary')).toContainText('oc_test_group');
    await expect
      .poll(async () =>
        page.evaluate(async () => {
          const data = await window.yispace.call<{ activities: { direction: string; text: string }[] }>(
            'connection.list',
          );
          return data.activities.filter((a) => a.direction === 'in').map((a) => a.text);
        }),
      )
      .toEqual(['测试 CLI 收取']);
    await page.getByRole('button', { name: '暂停', exact: true }).click();
    await expect(page.locator('.connection-state')).toHaveText('已暂停');
    await page.getByRole('button', { name: '新增连接', exact: true }).click();
    await modal.getByRole('button', { name: /飞书.*CLI/ }).click();
    await next.click();
    await modal.getByRole('button', { name: /置顶.*群聊/ }).click();
    await modal.getByRole('button', { name: '开始连接私聊' }).click();
    const steps = page.getByRole('list', { name: '飞书私聊扫码进度' });
    const currentStep = steps.locator('[aria-current="step"]');
    await expect(page.getByAltText('飞书机器人配置二维码')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: '第 1 步，共 2 步' })).toBeVisible();
    await expect(currentStep).toHaveText(/配置机器人/);
    await expect(page.getByText(/获取飞书用户授权二维码失败.*network\/transport_error.*503.*CLI 退出码 1/)).toBeVisible();
    await expect(page.getByText(/private-fixture/)).toHaveCount(0);
    await expect(currentStep).toHaveClass('failed');
    await expect(currentStep).toHaveText(/确认私聊账号/);
    await expect(page.getByAltText('飞书机器人配置二维码')).toHaveCount(0);
    await page.getByRole('button', { name: '配置飞书机器人', exact: true }).click();
    await expect(page.getByAltText('飞书私聊账号授权二维码')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: '第 2 步，共 2 步' })).toBeVisible();
    await expect(steps.locator('li.done')).toHaveText('配置机器人');
    await expect(page.getByRole('button', { name: '打开账号授权页' })).toBeVisible();
    await expect(page.getByText('用接收私聊的飞书账号扫码并确认。')).toBeVisible();
    await expect(page.locator('.connection-summary')).toContainText('oc_private');
    await expect(page.locator('.connection-state')).toHaveText('已连接');
    await expect(steps.locator('li.done')).toHaveCount(2);
    await expect(page.getByAltText('飞书私聊账号授权二维码')).toHaveCount(0);
    await expect(page.locator('.connection-login-card .connection-footnote')).toHaveCSS('display', 'block');
    expect(await app.evaluate(() => process.env.HERMES_HOME)).toBe(env.HERMES_HOME);
  } finally {
    await app.close();
  }
});
