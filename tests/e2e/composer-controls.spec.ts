import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';

test('explains model changes during a turn and uses the selection on the next execution', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'yispace-next-model-'));
  const models: string[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { model } = JSON.parse(body);
    models.push(model);
    const response = { id: 'r' + models.length, object: 'response', model, status: 'in_progress', output: [] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, fields: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    emit('response.created', { response });
    if (models.length === 1) await held;
    const item = { id: 'm' + models.length, type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: '回复 ' + model, annotations: [] }] };
    emit('response.output_item.added', { output_index: 0, item });
    emit('response.output_item.done', { output_index: 0, item });
    emit('response.completed', { response: { ...response, status: 'completed', output: [item] } });
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test server address');
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    await page.getByText('跳过登录，直接进入').click();
    const id = await page.evaluate(async baseUrl => {
      await window.yispace.call('provider.save', { name: 'test', baseUrl, apiKey: 'fixture',
        models: ['first-model', 'second-model'], defaultModel: 'first-model' });
      const agent = await window.yispace.call<{ id: string }>('agent.save', { name: '测试伙伴', avatar: '🌱', model: 'first-model' });
      const chat = await window.yispace.call<{ id: string }>('conversation.direct', agent.id);
      return chat.id;
    }, `http://127.0.0.1:${address.port}/v1`);
    await page.locator(`[data-conversation-id="${id}"] .conversation-open`).click();
    const send = async (text: string) => {
      await page.getByLabel('消息输入').fill(text);
      await page.getByRole('button', { name: '发送', exact: true }).click();
    };
    await send('第一轮');
    await expect.poll(() => models.slice(), { timeout: 30000 }).toEqual(['first-model']);
    await page.getByRole('button', { name: /^选择模型，/ }).click();
    await expect(page.locator('.model-picker .model-timing')).toContainText('下一轮执行生效');
    await page.getByRole('button', { name: '浏览全部模型' }).click();
    const dialog = page.getByRole('dialog', { name: '切换模型' });
    await expect(dialog.locator('.model-timing')).toBeVisible();
    await dialog.getByRole('button', { name: /^second-model/ }).click();
    await expect(page.getByText('已保存，下一轮执行生效')).toBeVisible();
    release();
    await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0, { timeout: 30000 });
    await expect(page.getByText('已保存，下一轮执行生效')).toHaveCount(0);
    await send('第二轮');
    await expect.poll(() => models.slice(), { timeout: 30000 }).toEqual(['first-model', 'second-model']);
    await expect(page.locator('.message .bubble').last()).toContainText('回复 second-model');
  } finally {
    release();
    await app.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('edits Markdown, saves conversation model choices and switches the workspace branch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-controls-'));
  const repo = join(root, '测试仓库');
  const nested = join(repo, '工作区');
  mkdirSync(nested, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, windowsHide: true });
  git('init', '-b', 'main');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'init',
  );
  git('branch', 'design');
  const data = join(root, 'data');
  const store = new Store(data);
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.provider.models = ['gpt-fixture', 'messages-only'];
    for (const [name, workspace] of [
      ['project', nested],
      ['ordinary', root],
    ]) {
      state.conversations.push({
        id: name,
        name,
        workspace: workspace || undefined,
        kind: name === 'project' ? 'direct' : 'group',
        members: [],
        leaderId: '',
        avatar: '',
        readSeq: 0,
        createdAt: 1,
        updatedAt: 1,
      });
    }
  });
  store.close();
  const bootstrap = join(root, 'bootstrap.cjs');
  const catalogRows = [
    ...Array.from({ length: 50 }, (_, i) => ({ modelId: 'scroll-fixture-' + i, modelApiType: 'Responses' })),
    { modelId: 'shared', modelApiType: 'Messages' },
    { modelId: 'shared', modelName: '测试模型', modelApiType: 'Responses', providerName: '测试厂商',
      modelMultiplier: 0.045, iconUrl: 'https://cos.ccnetcore.com/fixture.svg' },
    { modelId: 'messages-only', modelApiType: 'Messages' },
  ];
  writeFileSync(
    bootstrap,
    `const {app}=require('electron');app.setPath('userData',${JSON.stringify(join(root, 'profile'))});app.setAsDefaultProtocolClient=()=>false;
    global.fetch=async (url,init)=>{if(url!=='https://yxai.chat/prod-api/ai-chat/model'||new Headers(init.headers).has('authorization'))throw Error('unexpected catalog request');return Response.json(${JSON.stringify(catalogRows)});};
    require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env: NodeJS.ProcessEnv = { ...process.env, YISPACE_DATA_DIR: data };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [bootstrap], env: env as Record<string, string> });
  try {
    const page = await app.firstWindow();
    await page.route('https://cos.ccnetcore.com/fixture.svg', (route) =>
      route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="8"/></svg>' }));
    const select = (id: string) => page.locator(`[data-conversation-id="${id}"] .conversation-open`).click();
    await select('project');
    await expect(page.getByRole('button', { name: '选择项目目录' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '当前 Git 分支 main' })).toBeVisible();
    const input = page.getByRole('textbox', { name: '消息输入' });
    await input.fill('# 草稿\n\n**加粗**');
    const preview = page.getByRole('region', { name: 'Markdown 展示' });
    const toggle = page.getByRole('button', { name: '切换 Markdown 展示' });
    await expect(preview).toHaveCount(0);
    await input.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(3, 4));
    await toggle.click();
    await expect(input).toBeHidden();
    await expect(preview.getByRole('heading', { name: '草稿' })).toBeVisible();
    await expect(preview.locator('strong')).toHaveText('加粗');
    await toggle.click();
    await expect(preview).toHaveCount(0);
    await expect(input).toHaveValue('# 草稿\n\n**加粗**');
    await expect(input).toBeFocused();
    expect(
      await input.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd]),
    ).toEqual([3, 4]);
    const models = page.getByRole('button', { name: /^选择模型，/ });
    await expect(models).toBeVisible();
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    const custom = settings.getByLabel('自定义模型 ID（每行一个）');
    await custom.fill('gpt-fixture');
    await custom.press('End');
    await custom.press('Enter');
    await custom.pressSequentially('my-added-model');
    await settings.getByRole('button', { name: '获取模型' }).click();
    await expect(custom).toHaveValue('gpt-fixture\nmy-added-model');
    await settings.getByRole('button', { name: '保存配置' }).click();
    await expect(settings.getByRole('status')).toContainText('已保存');
    await settings.getByRole('button', { name: '关闭面板' }).click();
    await expect(page.getByRole('button', { name: '思考强度，跟随成员' })).toBeDisabled();
    await models.click();
    await expect(page.getByRole('button', { name: '跟随成员设置' })).toBeFocused();
    const popup = page.locator('.model-picker:popover-open');
    await expect(popup.locator('h4')).toHaveText(['意心Ai模型库', '自定义模型']);
    await expect(popup.getByRole('group', { name: '自定义模型' }).getByRole('button', { name: /^my-added-model/ })).toBeVisible();
    expect(await popup.evaluate(el => {
      const list = el.querySelector('.composer-model-list')!;
      return el.scrollHeight <= el.clientHeight + 1 && list.scrollHeight > list.clientHeight;
    })).toBe(true);
    const builtin = page.getByRole('button', { name: '测试模型 测试厂商 0.045×' });
    await expect(builtin.locator('img')).toHaveJSProperty('naturalWidth', 20);
    await expect(page.getByRole('button', { name: /messages-only/ })).toHaveCount(0);
    await builtin.click();
    await expect(models).toHaveAccessibleName('选择模型，当前为测试模型');
    await models.click();
    await page.getByRole('button', { name: '浏览全部模型' }).click();
    const catalog = page.getByRole('dialog', { name: '切换模型' });
    await expect(catalog.getByRole('button', { name: /0\.045×/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(catalog.getByRole('button', { name: /messages-only/ })).toHaveCount(0);
    await catalog.getByRole('button', { name: /^my-added-model/ }).click();
    await expect(catalog).toHaveCount(0);
    await models.click();
    const selected = page.getByRole('button', { name: /^my-added-model/ });
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
    await expect(selected).toBeFocused();
    await selected.press('Escape');
    const reasoning = page.getByRole('button', { name: /^思考强度，/ });
    await reasoning.click();
    const slider = page.getByRole('slider', { name: '思考强度' });
    await expect(slider).toBeFocused();
    await slider.press('End');
    await expect(slider).toHaveAttribute('aria-valuetext', 'Ultra');
    await page.getByRole('button', { name: '关闭思考' }).click();
    await expect(slider).toHaveAttribute('aria-valuetext', '关闭');
    await page.getByRole('button', { name: '模型默认' }).click();
    await expect(slider).toHaveAttribute('aria-valuetext', '模型默认');
    const bounds = (await slider.boundingBox())!;
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width - 4, bounds.y + bounds.height / 2, { steps: 6 });
    await expect(slider).toHaveAttribute('aria-valuetext', 'Ultra');
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(slider).toHaveAttribute('aria-valuetext', '高（high）');
    await slider.press('Escape');
    await expect(reasoning).toHaveAccessibleName('思考强度，当前为高');
    await select('ordinary');
    const emptyGit = page.getByRole('button', { name: '当前 Git 分支 无' });
    await expect(emptyGit).toBeVisible();
    await expect(emptyGit).toBeDisabled();
    const state = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    const invalid = await page.evaluate(async () => {
      try {
        await window.yispace.call('conversation.configureModel', {
          id: 'project', settings: { model: 'messages-only', reasoningEffort: 'high' },
        });
      } catch (error) {
        return String(error);
      }
      return '';
    });
    expect(invalid).toContain('不支持 Responses');
    expect(state.conversations.find((chat) => chat.id === 'project')?.modelOverride).toEqual({
      model: 'my-added-model',
      reasoningEffort: 'high',
    });
    expect(state.conversations.find((chat) => chat.id === 'ordinary')?.modelOverride).toBeUndefined();
    await select('project');
    await models.click();
    await page.getByRole('button', { name: '跟随成员设置' }).click();
    await expect(page.getByRole('button', { name: '思考强度，跟随成员' })).toBeDisabled();
    await expect.poll(async () => (await page.evaluate(() => window.yispace.call<Snapshot>('snapshot')))
      .conversations.find(chat => chat.id === 'project')?.modelOverride).toBeUndefined();
    await page.getByRole('button', { name: '当前 Git 分支 main' }).click();
    await page.getByRole('button', { name: 'design', exact: true }).click();
    const branch = page.getByRole('button', { name: '当前 Git 分支 design' });
    await expect(branch).toBeVisible();
    expect(git('branch', '--show-current').toString().trim()).toBe('design');
    await branch.click();
    await page.getByRole('button', { name: '打开 Git 工作台' }).click();
    await expect(page.locator('.git-page .workbench-item.selected')).toContainText('测试仓库');
  } finally {
    await app.close();
  }
});
