import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store, addMessage } from '../../src/main/store';

test('groups adjacent reasoning rows and toggles them with command output', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yispace-reasoning-groups-'));
  const data = join(root, 'data');
  const store = new Store(data);
  store.mutate((state) => {
    state.settings.onboarded = true;
    state.conversations.push({
      id: 'group',
      name: '摘要测试',
      kind: 'group',
      avatar: '',
      members: [],
      leaderId: '',
      createdAt: 1,
      updatedAt: 1,
      readSeq: 0,
    });
    for (const runId of ['one', 'two'])
      state.runs.push({
        id: runId,
        agentId: runId,
        conversationId: 'group',
        status: 'completed',
        model: 'fixture',
        workspace: root,
        startedAt: 1,
        updatedAt: 5,
        activeTools: [],
      });
    const message = addMessage(state, {
      conversationId: 'group',
      sender: 'user',
      senderId: 'user',
      senderName: '我',
      avatar: '',
      text: '继续',
      kind: 'text',
      attachments: [],
      mentions: [],
    });
    for (const [id, kind, runId, seq] of [
      ['第一条', 'reasoning', 'one', 0],
      ['第二条', 'reasoning', 'one', 0],
      ['第三条', 'reasoning', 'one', 0],
      ['用户消息后', 'reasoning', 'one', message.seq],
      ['执行工具', 'tool', 'one', message.seq],
      ['工具之后', 'reasoning', 'one', message.seq],
      ['另一执行', 'reasoning', 'two', message.seq],
    ] as const)
      state.traces.push({
        id,
        runId,
        at: 1,
        afterMessageSeq: seq,
        kind,
        title: kind,
        detail: id,
        status: 'completed',
      });
  });
  store.close();
  const bootstrap = join(root, 'bootstrap.cjs');
  writeFileSync(
    bootstrap,
    `const {app}=require('electron');app.setPath('userData',${JSON.stringify(join(root, 'profile'))});app.setAsDefaultProtocolClient=()=>false;require(${JSON.stringify(resolve('dist/main/index.js'))});`,
  );
  const env = { ...process.env, YISPACE_DATA_DIR: data } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron({ args: [bootstrap], env });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-conversation-id="group"]').click();
    const groups = page.locator('.reasoning-message');
    await expect(groups).toHaveCount(4);
    await expect(groups.first().locator('.reasoning-row')).toHaveText(['第一条', '第二条', '第三条']);
    await expect(groups.first().getByRole('button', { name: '复制思考摘要' })).toHaveCount(1);
    const fold = page.getByRole('button', { name: '折叠命令和思考摘要' });
    await fold.click();
    await expect(groups).toHaveCount(0);
    await expect(page.locator('.latest-tool-summary')).toHaveCount(1);
    await expect(page.locator('.bubble').filter({ hasText: '继续' })).toBeVisible();
    await fold.click();
    await expect(groups).toHaveCount(4);
    await expect(page.locator('.chat-tool')).toHaveCount(1);
  } finally {
    await app.close();
  }
});
