import { launchTestElectron } from './launch-electron';
import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store, addMessage, newTask } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';

const packaged = process.env.YISPACE_TEST_EXECUTABLE;
const prefix = packaged ? 'packaged-' : '';
async function contained(page: Page) {
  expect(
    await page.locator('.task-modal').evaluate((el) => {
      const box = el.getBoundingClientRect();
      const footer = el.querySelector('.task-footer, .task-resume')!.getBoundingClientRect();
      return (
        box.left >= 0 &&
        box.right <= innerWidth &&
        box.bottom <= innerHeight &&
        footer.bottom <= box.bottom &&
        el.scrollWidth <= el.clientWidth + 1
      );
    }),
  ).toBe(true);
}

test('task panel organizes results, member navigation, execution batches and continuation in both themes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 任务面板 '));
  const store = new Store(root);
  store.mutate((s) => {
    s.settings.onboarded = true;
    s.settings.theme = 'dark';
    const conversation = {
      id: 'panel-group',
      kind: 'group' as const,
      name: '斗地主 · 协作测试',
      avatar: '',
      members: ['a', 'b', 'c'],
      leaderId: 'a',
      announcement: '按顺序出牌，每个人独立决定自己的行动。',
      remark: '三人轮流协作',
      createdAt: 1,
      updatedAt: 1,
      readSeq: 0,
    };
    s.conversations.push(conversation);
    for (const [i, name] of ['财务', '老板', '产品'].entries())
      s.agents.push({
        id: conversation.members[i],
        name,
        avatar: ['🧮', '👔', '🎨'][i],
        model: '',
        modelPending: true,
        workspace: root,
        personality: '',
        description: '',
        memoryEnabled: true,
        revision: 1,
        deleted: false,
        createdAt: 1,
      });
    const source = addMessage(s, {
      conversationId: conversation.id,
      sender: 'user',
      senderId: 'user',
      senderName: '我',
      avatar: '我',
      text: '你们三人来一局斗地主，老板是地主，每位成员独立出牌，直到最后有一方胜利。',
      kind: 'text',
      mentions: [],
      attachments: [],
    });
    const task = newTask(s, conversation, source, 'a');
    task.result =
      '已完成本轮出牌，等待核对。\n\n| 成员 | 本轮行动 | 剩余手牌 |\n| --- | --- | --- |\n| 老板 | 单张 4 | 19 张 |\n| 产品 | 单张 6 | 16 张 |\n| 财务 | 过牌 | 17 张 |\n\n**下一步：** 由老板独立决定下一手。';
    task.verification = '逐条核对成员实际回复，出牌顺序与剩余手牌数量一致。';
    task.unresolved = '本局尚未分出胜负，可从现有牌局继续。';
    task.plan = [
      { step: '确定地主与出牌顺序', status: 'completed' },
      { step: '成员分别完成本轮出牌', status: 'completed' },
      { step: '继续轮流出牌直到分出胜负', status: 'pending' },
    ];
    task.changes = [{ at: Date.now(), text: '用户补充：不允许代打，由各成员独立决定每一手。' }];
    for (const member of ['b', 'c']) {
      const child = newTask(s, conversation, source, member, task);
      child.goal = `${member === 'b' ? '老板' : '产品'}：根据当前牌局独立决定这一手并报告剩余手牌。`;
      child.result = member === 'b' ? '老板出单张 4，剩余 19 张。' : '产品出单张 6，剩余 16 张。';
      child.status = 'review';
      s.runs.push({
        id: `run-${member}`,
        taskId: child.id,
        agentId: member,
        conversationId: conversation.id,
        status: 'completed',
        model: 'fixture',
        workspace: root,
        startedAt: Date.now() - 30000,
        updatedAt: Date.now(),
        activeTools: [],
      });
    }
    const child = s.tasks.find((t) => t.agentId === 'b')!;
    const nested = newTask(s, conversation, source, 'c', child);
    nested.goal = '核对本轮记录';
    nested.result = '记录一致';
    nested.status = 'review';
    for (let i = 0; i < 2; i++) {
      const id = `root-run-${i}`;
      s.runs.push({
        id,
        taskId: task.id,
        agentId: 'a',
        conversationId: conversation.id,
        status: 'completed',
        model: 'fixture',
        workspace: join(root, '测试工作区', '牌局记录'),
        startedAt: Date.now() - (2 - i) * 20000,
        updatedAt: Date.now(),
        activeTools: [],
        permissionMode: 'readonly',
      });
      s.traces.push({
        id: `trace-${i}`,
        runId: id,
        at: Date.now() - 10000,
        kind: 'tool',
        title: 'commandExecution',
        detail: `读取第 ${i + 1} 轮牌局状态\n` + '已核对记录\n'.repeat(30),
        status: 'completed',
      });
      s.traces.push({
        id: `reason-${i}`,
        runId: id,
        at: Date.now() - 11000,
        kind: 'reasoning',
        title: 'reasoning',
        detail: '先核对上一位成员的实际出牌，再确定下一位出牌人。',
        status: 'completed',
      });
      addMessage(s, {
        conversationId: conversation.id,
        sender: 'agent',
        senderId: 'a',
        senderName: '财务',
        avatar: '🧮',
        kind: 'text',
        text: `第 ${i + 1} 次执行：已核对成员回复，继续组织下一回合。`,
        attachments: [],
        mentions: ['user'],
        taskId: task.id,
        runId: id,
        runtimeItemId: `msg-${i}`,
      });
    }
    task.status = 'review';
  });
  store.close();
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await launchTestElectron(
    packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
  );
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.locator('[data-conversation-id="panel-group"]').click();
    await page.getByRole('button', { name: '查看结果或继续任务' }).click();
    const modal = page.getByRole('dialog', { name: '任务与执行过程' });
    await expect(modal.getByRole('tab', { name: '任务概览' })).toHaveAttribute('aria-selected', 'true');
    await expect(modal.getByRole('table')).toBeVisible();
    await expect(modal.getByRole('button', { name: '停止整个任务及子任务' })).toHaveCount(0);
    await contained(page);
    await page.screenshot({
      path: `docs/verification/${prefix}task-overview-dark.png`,
      animations: 'disabled',
    });
    await modal.getByRole('tab', { name: '成员任务' }).click();
    await expect(modal.locator('.task-member')).toHaveCount(2);
    await modal.getByRole('button', { name: '查看子任务' }).first().click();
    await expect(modal.getByText('老板出单张 4，剩余 19 张。', { exact: true })).toBeVisible();
    await modal.getByRole('tab', { name: '成员任务' }).click();
    await modal.getByRole('button', { name: '查看子任务' }).click();
    await modal.getByRole('button', { name: '返回上级任务' }).click();
    await modal.getByRole('button', { name: '返回原任务' }).click();
    await modal.getByRole('tab', { name: '执行记录' }).click();
    await expect(modal.getByLabel('执行批次')).toHaveValue('root-run-1');
    await modal.getByLabel('执行批次').selectOption('root-run-0');
    await expect(
      modal.getByText('第 1 次执行：已核对成员回复，继续组织下一回合。', { exact: true }),
    ).toBeVisible();
    await expect(
      modal.getByText('第 2 次执行：已核对成员回复，继续组织下一回合。', { exact: true }),
    ).toHaveCount(0);
    const tool = modal.locator('details.task-event').filter({ hasText: '运行命令' });
    await expect(tool).toHaveAttribute('open');
    await expect(tool.locator('pre')).toContainText('读取第 1 轮牌局状态');
    await contained(page);
    await page.screenshot({
      path: `docs/verification/${prefix}task-execution-dark.png`,
      animations: 'disabled',
    });
    await page.evaluate(async () => {
      const s = await window.yispace.call<Snapshot>('snapshot');
      await window.yispace.call('settings.save', {
        workspaceRoot: s.settings.workspaceRoot,
        concurrency: s.settings.concurrency,
        theme: 'light',
        fontSize: s.settings.fontSize,
      });
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await modal.getByRole('tab', { name: '任务概览' }).click();
    await page.screenshot({
      path: `docs/verification/${prefix}task-overview-light.png`,
      animations: 'disabled',
    });
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setMinimumSize(600, 500);
      win.setSize(760, 650);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(760);
    await modal.getByRole('button', { name: '继续这个任务' }).click();
    await modal.getByLabel('任务恢复点', { exact: true }).fill('沿用当前牌局，由老板独立决定下一手。');
    await expect(modal.getByRole('button', { name: '按指定恢复点继续' })).toBeEnabled();
    await contained(page);
    await page.screenshot({
      path: `docs/verification/${prefix}task-resume-small.png`,
      animations: 'disabled',
    });
    await modal.getByRole('button', { name: '取消', exact: true }).click();
    await modal.getByRole('button', { name: '关闭面板' }).click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 850));
    await page.getByRole('button', { name: '成员与会话详情' }).click();
    const field = page.locator('.editable-profile-row').filter({ hasText: '群公告' });
    await field.hover();
    await page.screenshot({
      path: `docs/verification/${prefix}group-profile-hover.png`,
      animations: 'disabled',
    });
    await field.click();
    await expect(page.locator('.profile-field textarea')).toHaveValue(
      '按顺序出牌，每个人独立决定自己的行动。',
    );
    expect(errors).toEqual([]);
    writeFileSync(
      `docs/verification/${prefix}task-detail.json`,
      JSON.stringify(
        {
          themes: ['dark', 'light'],
          nestedNavigation: true,
          runSelection: true,
          compactExpandedTools: true,
          continuation: true,
          smallWindow: true,
          pageErrors: errors,
        },
        null,
        2,
      ),
    );
  } finally {
    await page.evaluate(() => window.yispace.call('app.quit')).catch(() => {});
    await app.close().catch(() => {});
  }
});
