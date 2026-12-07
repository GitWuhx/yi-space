import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Snapshot } from '../../src/shared/types';

test('logout clears keys and retains content; portraits, menus, mentions and code render correctly', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 体验验收 '));
  const reply =
    '@小陈 已整理示例。\n\n```typescript\nconst message: string = "hello";\nconsole.log(message);\n```';
  let requests = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
      /* consume fixture request without logging it */
    }
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fixture-model' }, { id: 'another-model' }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const n = ++requests;
    const response = {
      id: `r${n}`,
      object: 'response',
      model: 'fixture-model',
      status: 'in_progress',
      output: [],
    };
    const emit = (type: string, data: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit('response.created', { response });
    if (n > 1) {
      const timer = setInterval(() => res.write(': waiting\n\n'), 500);
      res.on('close', () => clearInterval(timer));
      return;
    }
    const item = { id: 'answer', type: 'message', role: 'assistant', status: 'in_progress', content: [] };
    emit('response.output_item.added', { output_index: 0, item });
    emit('response.content_part.added', {
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] },
    });
    emit('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: reply });
    const done = {
      ...item,
      status: 'completed',
      content: [{ type: 'output_text', text: reply, annotations: [] }],
    };
    emit('response.output_item.done', { output_index: 0, item: done });
    emit('response.completed', { response: { ...response, status: 'completed', output: [done] } });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const executable = process.env.YISPACE_TEST_EXECUTABLE;
  const launch = () =>
    launchTestElectron(
      executable ? { executablePath: resolve(executable), args: [], env } : { args: [resolve('.')], env },
    );
  let app = await launch();
  const restoreClipboard = () =>
    app.evaluate(async ({ clipboard }) => {
      const backup = (globalThis as any).experienceClipboardBackup;
      if (backup) await clipboard.write(backup);
      delete (globalThis as any).experienceClipboardBackup;
    });
  try {
    await app.evaluate(async ({ clipboard, ClipboardItem }) => {
      const original = await clipboard.read();
      (globalThis as any).experienceClipboardBackup = await Promise.all(
        original.map(
          async (item) =>
            new ClipboardItem(
              Object.fromEntries(
                await Promise.all(item.types.map(async (type) => [type, await item.getType(type)])),
              ),
            ),
        ),
      );
    });
    let page = await app.firstWindow();
    await expect(page.getByText('一个 AI 空间，装下所有可能。')).toBeVisible();
    const initial = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(initial.agents.map((a) => a.name)).toEqual([
      '高级软件工程师',
      '测试工程师',
      '产品经理',
      'UIUX设计师',
      '老板',
      '善解人意的好妹妹',
      '二十年老财务',
    ]);
    const agentId = initial.agents[0].id;
    await page.evaluate(async (baseUrl) => {
      await window.yispace.call('provider.save', {
        name: 'LOCAL FIXTURE',
        baseUrl,
        apiKey: 'fixture-key-to-delete',
        defaultModel: 'fixture-model',
        models: ['fixture-model', 'another-model'],
      });
    }, baseUrl);
    await app.evaluate(({ shell, dialog }) => {
      shell.openExternal = (async (url: string) => {
        (globalThis as any).openedSite = url;
      }) as any;
      dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as any;
    });
    await page.getByRole('button', { name: '打开意心 Ai 用户中心' }).click();
    expect(await app.evaluate(() => (globalThis as any).openedSite)).toBe('https://yxai.chat/console/user');
    await page.getByRole('button', { name: '通讯录', exact: true }).click();
    expect(initial.settings.userProfile).toEqual({ name: '我', avatar: 'builtin:logo', description: '' });
    await expect(page.locator('.contact-list > button').first()).toHaveAttribute('data-contact-id', 'user');
    await expect(
      page.locator('.self-profile').getByRole('button', { name: '发消息', exact: true }),
    ).toHaveCount(0);
    await expect(
      page.locator('.self-profile').getByRole('button', { name: '删除联系人', exact: true }),
    ).toHaveCount(0);
    const protectedSelf = await page.evaluate(async () => {
      const result = [];
      for (const method of ['agent.delete', 'conversation.direct'])
        result.push(
          await window.yispace.call(method, 'user').then(
            () => false,
            () => true,
          ),
        );
      return result;
    });
    expect(protectedSelf).toEqual([true, true]);
    await page.getByRole('button', { name: '编辑我的资料', exact: true }).click();
    await page.getByLabel('我的名字', { exact: true }).fill('小陈');
    await page.getByLabel('我的个性签名', { exact: true }).fill('把想法变成作品');
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as any;
    }, resolve('src/renderer/public/icon.png'));
    await page.getByRole('button', { name: '上传头像', exact: true }).click();
    await expect(page.locator('.self-profile-form .avatar img')).toHaveAttribute('src', /^data:image/);
    await page.getByRole('button', { name: '保存资料', exact: true }).click();
    await expect(page.locator('.self-contact')).toContainText('小陈');
    await expect(page.locator('.self-profile')).toContainText('把想法变成作品');
    await expect(page.locator('.contact-list .avatar img')).toHaveCount(8);
    expect(
      await page
        .locator('.contact-list .avatar img')
        .evaluateAll((imgs) =>
          imgs.every(
            (img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0,
          ),
        ),
    ).toBe(true);
    await page.screenshot({ path: 'docs/verification/contacts-portraits-dark.png' });
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await expect(page.getByRole('button', { name: '退出 YiSpace', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    await settings.getByLabel('默认模型', { exact: true }).click();
    await expect(page.getByRole('listbox', { name: '默认模型选项' })).toBeVisible();
    await page.screenshot({ path: 'docs/verification/model-options-dark.png', animations: 'disabled' });
    await page.getByRole('option', { name: 'another-model', exact: true }).click();
    await expect(settings.getByLabel('默认模型', { exact: true })).toHaveValue('another-model');
    await expect(page.getByRole('listbox', { name: '默认模型选项' })).toHaveCount(0);
    await settings.getByRole('button', { name: '外观', exact: true }).click();
    const theme = settings.locator('select');
    expect(await theme.evaluate((element) => getComputedStyle(element).appearance)).toBe('base-select');
    await theme.selectOption('light');
    await settings.getByRole('button', { name: '应用外观', exact: true }).click();
    await theme.click();
    await expect(theme).toHaveJSProperty('value', 'light');
    await expect
      .poll(() => theme.evaluate((element) => getComputedStyle(element, '::picker(select)').opacity))
      .toBe('1');
    await page.screenshot({ path: 'docs/verification/select-picker-light.png', animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(settings).toBeVisible();
    await settings.getByRole('button', { name: '关闭面板' }).click();
    const conversation = await page.evaluate(
      async (agentId) => window.yispace.call<any>('conversation.direct', agentId),
      agentId,
    );
    await page.getByRole('button', { name: '聊天', exact: true }).click();
    await page.locator(`[data-conversation-id="${conversation.id}"]`).click();
    const pastedFile = join(root, '粘贴附件.txt');
    writeFileSync(pastedFile, 'local paste fixture');
    const pasteScript = `Add-Type -AssemblyName System.Windows.Forms; $items = New-Object System.Collections.Specialized.StringCollection; [void]$items.Add('${pastedFile.replace(/'/g, "''")}'); [System.Windows.Forms.Clipboard]::SetFileDropList($items)`;
    execFileSync(
      join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-WindowStyle',
        'Hidden',
        '-EncodedCommand',
        Buffer.from(pasteScript, 'utf16le').toString('base64'),
      ],
      { windowsHide: true },
    );
    await page.getByLabel('消息输入').press('Control+v');
    await expect(page.locator('.draft-file-card')).toHaveCount(1);
    await expect(page.getByText('正在添加并读取文件…')).toHaveCount(0);
    await page.getByRole('button', { name: '移除附件 粘贴附件.txt', exact: true }).click();
    await app.evaluate(async ({ clipboard }) => {
      await clipboard.writeText('给我一个代码示例');
    });
    await page.getByLabel('消息输入').press('Control+v');
    await expect(page.getByLabel('消息输入')).toHaveValue('给我一个代码示例');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.locator('.copyable-code .hljs-keyword').first()).toBeVisible({ timeout: 30000 });
    const bubble = page.locator('.bubble').filter({ hasText: '已整理示例。' });
    await expect(bubble.locator('.message-mentions')).toHaveCount(0);
    expect((await bubble.innerText()).match(/@小陈/g)).toHaveLength(1);
    await bubble.getByRole('button', { name: '复制代码', exact: true }).click();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain(
      'const message: string = "hello";',
    );
    await page.screenshot({ path: 'docs/verification/code-highlight-light.png' });
    const before = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(before.messages.some((m) => m.text === reply)).toBe(true);
    await page.getByLabel('消息输入').fill('继续等我检查');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect.poll(() => requests).toBe(2);
    writeFileSync(join(root, 'config', 'credentials.bin.tmp'), 'stale-credential-temp');
    await page.getByRole('button', { name: '设置菜单', exact: true }).click();
    await page.getByRole('button', { name: '退出登录', exact: true }).click();
    await expect(page.getByText('已退出登录，本地内容保留', { exact: false })).toBeVisible({
      timeout: 25000,
    });
    await expect(page.getByRole('button', { name: '跳过登录，直接进入' })).toBeVisible();
    expect(existsSync(join(root, 'config', 'credentials.bin'))).toBe(false);
    expect(existsSync(join(root, 'config', 'credentials.bin.tmp'))).toBe(false);
    const loggedOut = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(loggedOut.provider.hasKey).toBe(false);
    expect(
      loggedOut.runs.every(
        (r) =>
          !['starting', 'thinking', 'working', 'streaming', 'stopping', 'waiting_user'].includes(r.status),
      ),
    ).toBe(true);
    expect(loggedOut.agents).toHaveLength(7);
    expect(loggedOut.messages.some((m) => m.text === reply)).toBe(true);
    expect(await page.evaluate(() => window.yispace.call('onboard.skip'))).toBe(true);
    const skipped = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(skipped.settings.onboarded).toBe(true);
    expect(skipped.provider.hasKey).toBe(false);
    await page.evaluate(() => window.yispace.call('provider.logout'));
    await page.screenshot({ path: 'docs/verification/signed-out-login.png' });
    await restoreClipboard();
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await expect(page.getByText('已退出登录，本地内容保留', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: '使用 API Key 登录', exact: true }).click();
    await expect(page.getByLabel('API Key', { exact: true })).toHaveValue('');
    await expect(page.getByRole('button', { name: '保存并进入 YiSpace' })).toBeDisabled();
    const emptyKeyError = await page.evaluate(
      (baseUrl) =>
        window.yispace
          .call('provider.save', {
            name: 'LOCAL FIXTURE',
            baseUrl,
            defaultModel: 'fixture-model',
            models: ['fixture-model'],
          })
          .then(
            () => '',
            (e) => e.message,
          ),
      baseUrl,
    );
    expect(emptyKeyError).toContain('API Key');
    await page.getByLabel('API Key', { exact: true }).fill('fixture-replacement-key');
    await page.getByLabel('API Key', { exact: true }).blur();
    await expect(page.getByRole('button', { name: '保存并进入 YiSpace' })).toBeEnabled();
    await page.getByRole('button', { name: '保存并进入 YiSpace' }).click();
    await expect(page.getByRole('button', { name: '聊天', exact: true })).toBeVisible();
    const restored = await page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    expect(restored.agents).toHaveLength(7);
    expect(restored.settings.userProfile?.name).toBe('小陈');
    expect(restored.settings.userProfile?.description).toBe('把想法变成作品');
    expect(restored.settings.userProfile?.avatar).toMatch(/^data:image/);
    expect(restored.messages.find((m) => m.sender === 'user')?.senderName).toBe('小陈');
    expect(restored.conversations.find((c) => c.id === conversation.id)).toBeTruthy();
    expect(restored.messages.some((m) => m.text === reply)).toBe(true);
    expect(
      readFileSync(join(root, 'config', 'credentials.bin')).includes(Buffer.from('fixture-replacement-key')),
    ).toBe(false);
    writeFileSync(
      `docs/verification/${executable ? 'packaged-' : ''}experience-${restored.appVersion}.json`,
      JSON.stringify(
        {
          version: restored.appVersion,
          packaged: !!executable,
          localResponses: true,
          realProviderVerified: false,
          activeLogoutStopsRuntime: true,
          savedAndTemporaryKeyDeleted: true,
          signedOutSurvivesRestart: true,
          contentPreserved: true,
          skipAllowedWithoutRestoringKey: true,
          newKeyReenters: true,
          sevenPortraitPresets: true,
          selfProfileEditableAndProtected: true,
          selfProfileSurvivesLogoutAndRestart: true,
          onlyLogoutInMenu: true,
          siteLink: true,
          selectPicker: true,
          searchableModelList: true,
          mentionDeduplicated: true,
          safeSyntaxHighlightAndCopy: true,
          nativeTextAndFilePaste: true,
        },
        null,
        2,
      ),
    );
  } finally {
    await restoreClipboard().catch(() => {});
    await app.close().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
