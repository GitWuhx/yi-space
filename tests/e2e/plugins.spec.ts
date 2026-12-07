import { launchTestElectron } from './launch-electron';
import { test, expect, type Locator } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';

async function expectSwitchTrack(control: Locator, checked: boolean) {
  const track = control.locator('.plugin-switch-track');
  expect(await track.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight])).toEqual([32, 18]);
  await expect.poll(() => track.evaluate((el) => {
    const knob = getComputedStyle(el, '::after');
    return knob.transform === 'none' ? 0 : new DOMMatrix(knob.transform).m41;
  })).toBeCloseTo(checked ? 14 : 0, 1);
  expect(await track.evaluate((el) => {
    const root = document.documentElement;
    const previous = root.dataset.theme;
    try {
      return ['light', 'dark'].every((theme) => {
        root.dataset.theme = theme;
        return getComputedStyle(el).backgroundColor !== getComputedStyle(el, '::after').backgroundColor;
      });
    } finally {
      root.dataset.theme = previous;
    }
  })).toBe(true);
}

test('manages custom skills and enables distinct plugin sets per conversation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-plugins-ui-')),
    source = join(root, 'imported');
  mkdirSync(source);
  writeFileSync(join(source, 'SKILL.md'), '---\nname: 导入的技能\n---\n测试');
  const store = new Store(root);
  store.mutate((s) => {
    s.settings.onboarded = true;
    for (const id of ['one', 'two'])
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
      });
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    const nav = page.getByRole('button', { name: '插件', exact: true });
    await nav.click();
    await expect(page.getByText('YiSpace 官方内置插件')).toHaveCount(3);
    expect(
      await page
        .locator('.plugin-title img')
        .evaluateAll((items) => items.every((img) => (img as HTMLImageElement).naturalWidth > 0)),
    ).toBe(true);
    await expect(page.getByRole('switch', { name: '开启QQ 邮箱' })).not.toBeChecked();
    await expectSwitchTrack(page.getByRole('switch', { name: '开启QQ 邮箱' }), false);
    await expect(page.getByRole('checkbox', { name: /启动 YiSpace/ })).not.toBeChecked();
    await page.getByRole('button', { name: '新增插件' }).click();
    await page.getByLabel('插件名称').fill('自定义甲');
    await page.getByLabel('技能说明（SKILL.md）').fill('自定义内容');
    await page.getByRole('button', { name: '保存插件' }).click();
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, source);
    await page.getByRole('button', { name: '导入技能文件夹' }).click();
    await page.getByRole('switch', { name: '开启导入的技能' }).click();
    await expect(page.getByRole('switch', { name: '开启导入的技能' })).toBeChecked();
    await page.getByRole('switch', { name: '开启自定义甲' }).click();
    await expectSwitchTrack(page.getByRole('switch', { name: '开启自定义甲' }), true);
    const skillOrder = await page.locator('.plugin-card:has([role="switch"][aria-checked="true"]) h2').allTextContents();
    const chat = async (id: string) => {
      await page.getByRole('button', { name: '聊天', exact: true }).click();
      await page.locator('[data-conversation-id="' + id + '"] .conversation-open').click();
      await page.getByRole('button', { name: '会话插件' }).click();
    };
    await chat('one');
    expect(
      await page.getByRole('button', { name: '会话插件' }).evaluate((el) => {
        const publish = document.querySelector('.publish-task-toggle')!;
        return (
          el.getBoundingClientRect().right <= publish.getBoundingClientRect().left &&
          getComputedStyle(el).fontSize === getComputedStyle(publish).fontSize
        );
      }),
    ).toBe(true);
    const first = page.getByRole('switch', { name: '自定义甲', exact: true });
    const second = page.getByRole('switch', { name: '导入的技能', exact: true });
    const names = page.locator('.chat-plugin-menu .plugin-name');
    await expect(names).toHaveText(skillOrder);
    await expectSwitchTrack(first, false);
    await second.click();
    await expect(second).toBeChecked();
    await expect(names).toHaveText(skillOrder);
    await first.focus();
    await first.press('Space');
    await expectSwitchTrack(first, true);
    await expect(first.locator('.plugin-logo')).toHaveCount(1);
    await first.click();
    await expect(first).not.toBeChecked();
    await expect(second).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^选择模型，/ })).toBeVisible();
    await chat('two');
    await expect(first).not.toBeChecked();
    await expect(second).not.toBeChecked();
    await first.click();
    await expect(first).toBeChecked();
    await page.keyboard.press('Escape');
    await nav.click();
    await page.getByRole('switch', { name: '开启自定义甲' }).click();
    await expect(page.getByRole('switch', { name: '开启自定义甲' })).not.toBeChecked();
    await chat('one');
    await expect(first).toHaveCount(0);
    await expect(second).toBeChecked();
    await page.keyboard.press('Escape');
    await nav.click();
    const imported = page.getByRole('article', { name: '导入的技能' });
    await imported.getByRole('button', { name: '编辑' }).click();
    await page.getByLabel('插件名称').fill('已编辑');
    await page.getByRole('button', { name: '保存插件' }).click();
    await page.getByRole('article', { name: '已编辑' }).getByRole('button', { name: '删除' }).click();
    await page.getByRole('button', { name: '确认删除' }).click();
    await expect(page.getByRole('article', { name: '已编辑' })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('guides meeting installation, QQ protocol setup and official Tencent Docs token verification', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yi-plugin-wizard-'));
  const store = new Store(root);
  store.mutate((s) => {
    s.settings.onboarded = true;
  });
  store.close();
  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(join(root, 'tmeet.exe'), '');
  writeFileSync(
    bootstrap,
    [
      "const cp = require('node:child_process'), {promisify} = require('node:util');",
      'const real = cp.execFile, run = promisify(real); let installed = false, loggedIn = false, installs = 0, logins = 0;',
      'cp.execFile = (...args) => real(...args);',
      'cp.execFile[promisify.custom] = async (file, args, opts) => {',
      " if (args.some(s => s.includes('@tencentcloud/tmeet'))) { if (++installs === 1) { while(!require('fs').existsSync(require('path').join(__dirname,'finish-install'))) await new Promise(r=>setTimeout(r,50)); throw Object.assign(Error('fixture'),{code:1}); } installed=true; return {stdout:'',stderr:''}; }",
      " if (/tmeet/i.test(file)) { if(!installed) throw Error('missing'); if(args.includes('login')) { if(loggedIn || ++logins === 1) throw Object.assign(Error('fixture'),{code:7}); loggedIn=true; }",
      " return {stdout:args.includes('status') ? (loggedIn?'Logged in':'Logged out') : 'fixture',stderr:''}; }",
      ' return run(file,args,opts); };',
      'const http = global.fetch; global.fetch = (url, init) => {',
      " if(String(url)==='https://docs.qq.com/openapi/mcp'){if(new Headers(init.headers).get('authorization')!=='test-token')return Promise.resolve(new Response(null,{status:401})); if(init.method!=='POST')return Promise.resolve(new Response(null,{status:405})); const m=JSON.parse(init.body);if(m.id===undefined)return Promise.resolve(new Response(null,{status:202})); const result=m.method==='initialize'?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:{tools:[{name:'doc.read',inputSchema:{type:'object'}}]};return Promise.resolve(Response.json({jsonrpc:'2.0',id:m.id,result}));}",
      ' return http(url,init); };',
      'require(' + JSON.stringify(resolve('dist/main/index.js')) + ');',
    ].join('\n'),
  );
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path')!;
  env[key] = root + ';' + env[key];
  const app = await launchTestElectron({ args: [bootstrap], env });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '插件', exact: true }).click();
    const meeting = page.getByRole('article', { name: '腾讯会议' });
    await meeting.getByRole('button', { name: '安装插件' }).click();
    const setup = page.getByRole('dialog', { name: '腾讯会议设置' });
    await page.clock.install();
    await setup.getByRole('button', { name: '安装并继续' }).click();
    const progress = setup.getByRole('progressbar', { name: '腾讯会议 CLI安装进度' });
    await expect(progress).toBeVisible();
    await page.clock.fastForward(20_000);
    await expect(progress).toHaveAttribute('value', '90');
    await page.clock.fastForward(40_000);
    await expect(progress).toHaveAttribute('value', '99');
    await page.clock.fastForward(15_000);
    await expect(progress).toHaveAttribute('value', '99');
    writeFileSync(join(root, 'finish-install'), '1');
    await expect(setup.getByText('npm install -g @tencentcloud/tmeet@latest')).toBeVisible();
    await expect(progress).toHaveCount(0);
    await setup.getByRole('button', { name: '安装并继续' }).click();
    await expect(progress).toHaveAttribute('value', '100');
    await setup.getByRole('button', { name: '配置并授权' }).click();
    await expect(setup.getByRole('alert')).toContainText('CLI 退出码 7');
    await setup.getByRole('button', { name: '手动授权命令' }).click();
    await expect(setup.locator('.cli-login-command pre')).toContainText('auth login --no-browser');
    await setup.getByRole('button', { name: '配置并授权' }).click();
    await setup.getByRole('button', { name: '完成' }).click();
    await expect(meeting.getByRole('switch')).toBeChecked();
    await expect(meeting.getByText('已连接', { exact: true })).toBeVisible();
    await meeting.getByRole('button', { name: '重新配置' }).click();
    await setup.getByRole('button', { name: '下一步' }).click();
    await setup.getByRole('button', { name: '配置并授权' }).click();
    await setup.getByRole('button', { name: '完成' }).click();
    await meeting.getByRole('switch').click();
    await expect(meeting.getByRole('switch')).not.toBeChecked();
    await expect(meeting.getByText('未连接', { exact: true })).toBeVisible();
    const qq = page.getByRole('article', { name: 'QQ 邮箱' });
    await qq.getByRole('button', { name: '配置插件' }).click();
    const mail = page.getByRole('dialog', { name: 'QQ 邮箱设置' });
    await mail.getByRole('button', { name: '下一步' }).click();
    await expect(mail.getByRole('button', { name: '打开 QQ 邮箱' })).toBeVisible();
    await mail.getByText('收发服务器设置').click();
    await expect(mail.getByLabel('IMAP 服务器')).toHaveValue('imap.qq.com');
    await expect(mail.getByLabel('SMTP 端口')).toHaveValue('465');
    await expect(mail.getByRole('button', { name: '验证并开启' })).toBeDisabled();
    await expect(qq.getByRole('switch')).not.toBeChecked();
    await page.keyboard.press('Escape');
    const docs = page.getByRole('article', { name: '腾讯文档' });
    await docs.getByRole('button', { name: '配置插件' }).click();
    const wizard = page.getByRole('dialog', { name: '腾讯文档设置' });
    await wizard.getByRole('button', { name: '下一步' }).click();
    await expect(wizard.getByRole('button', { name: '获取腾讯文档 Token' })).toBeVisible();
    await wizard.getByLabel('腾讯文档个人 Token').fill('test-token');
    await wizard.getByRole('button', { name: '验证并开启' }).click();
    await wizard.getByRole('button', { name: '完成' }).click();
    await expect(docs.getByRole('switch')).toBeChecked();
  } finally {
    await app.close();
  }
});
