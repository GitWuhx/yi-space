import { launchTestElectron } from './launch-electron';
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store, addMessage, newTask } from '../../src/main/store';
import type { Snapshot } from '../../src/shared/types';

const packaged = process.env.YISPACE_TEST_EXECUTABLE;
const evidence = packaged ? 'packaged-group-scheduling' : 'group-scheduling';
const snapshot = (page: Page) => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
async function launch(root: string) {
  const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  if (packaged) return launchTestElectron({ executablePath: resolve(packaged), args: [], env });
  const boot = join(root, 'boot.cjs');
  writeFileSync(boot, `require('electron').app.setAsDefaultProtocolClient = () => false; require(${JSON.stringify(resolve('dist/main/index.js'))});`);
  return launchTestElectron({ args: [boot], env });
}
async function quit(app: ElectronApplication) {
  const page = await app.firstWindow();
  await page
    .evaluate(async () => {
      const s = await window.yispace.call<Snapshot>('snapshot');
      for (const c of s.conversations) await window.yispace.call('run.stop', { conversationId: c.id });
      await window.yispace.call('app.quit');
    })
    .catch(() => {});
  await app.close().catch(() => {});
}

async function openCompletedTask(page: Page, goal: string) {
  await page.getByRole('button', { name: '任务', exact: true }).click();
  await page.locator('.task-card').filter({ has: page.getByRole('heading', { name: goal, exact: true }) }).click();
}

for (const mode of ['goal', 'invite'] as const)
  test(`simplified collaboration uses one owner, explicit ${mode} approval, and no redundant supplier calls`, async () => {
    test.setTimeout(120000);
    const root = mkdtempSync(join(tmpdir(), 'YiSpace 群调度 '));
    const calls = new Map<string, number>();
    const requests: { model: string; text: string }[] = [];
    let ids: string[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const model = body.model as string;
      const n = (calls.get(model) ?? 0) + 1;
      calls.set(model, n);
      requests.push({ model, text: JSON.stringify(body.input) });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const emit = (type: string, fields: object) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
      const response = {
        id: `r-${model}-${n}`,
        object: 'response',
        model,
        status: 'in_progress',
        output: [],
      };
      emit('response.created', { response });
      const output: any[] = [];
      const tool = (action: string, text: string, targets?: string[]) => {
        const index = output.length;
        const item = {
          id: `t-${model}-${n}`,
          type: 'function_call',
          call_id: `call-${model}-${n}`,
          name: 'yibot_action',
          arguments: JSON.stringify({
            action,
            text,
            executionMode:'serial',
            ...(targets ? { targets } : {}),
            ...(action === 'report_result' ? { verification: '已核对本轮出牌记录' } : {}),
          }),
          status: 'completed',
        };
        emit('response.output_item.added', {
          output_index: index,
          item: { ...item, arguments: '', status: 'in_progress' },
        });
        emit('response.function_call_arguments.delta', {
          item_id: item.id,
          output_index: index,
          delta: item.arguments,
        });
        emit('response.output_item.done', { output_index: index, item });
        output.push(item);
      };
      const message = (text: string) => {
        const index = output.length;
        const item = {
          id: `m-${model}-${n}`,
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text, annotations: [] }],
        };
        emit('response.output_item.added', {
          output_index: index,
          item: { ...item, content: [], status: 'in_progress' },
        });
        emit('response.content_part.added', {
          item_id: item.id,
          output_index: index,
          content_index: 0,
          part: { type: 'output_text', text: '', annotations: [] },
        });
        emit('response.output_text.delta', {
          item_id: item.id,
          output_index: index,
          content_index: 0,
          delta: text,
        });
        emit('response.output_item.done', { output_index: index, item });
        output.push(item);
      };
      const step = model === 'fixture-a' && mode === 'goal' ? n - 1 : n;
      if (step > 0) message('本轮过程：先核对上一手，再独立决定自己的行动。');
      if (model === 'fixture-a' && mode === 'goal' && n === 1)
        tool(
          'confirm_goal',
          '目标：三位成员独立完成两轮出牌；完成标准：逐手记录行动，由老板核对后提交结果。',
          [ids[1], ids[2]],
        );
      else if (model === 'fixture-a' && step === 1)
        tool('handoff', '老板出了单张3，财务请独立决定本轮出牌。', [ids[1]]);
      else if (model === 'fixture-b' && step === 1) tool('report_result', '财务第一轮出4，剩16张。');
      else if (model === 'fixture-a' && step === 2)
        tool('handoff', '财务出4，产品请独立决定第一轮出牌。', [ids[2]]);
      else if (model === 'fixture-c' && step === 1) tool('report_result', '产品第一轮过牌，剩17张。');
      else if (model === 'fixture-a' && step === 3)
        tool('handoff', '老板第二轮出5，财务请独立决定第二轮出牌。', [ids[1]]);
      else if (model === 'fixture-b' && step === 2) tool('report_result', '财务第二轮出6，剩15张。');
      else if (model === 'fixture-a' && step === 4)
        tool('handoff', '财务出6，产品请独立决定第二轮出牌。', [ids[2]]);
      else if (model === 'fixture-c' && step === 2) tool('report_result', '产品第二轮出7，剩16张。');
      else if (model === 'fixture-a' && step === 5)
        tool('report_result', '老板选择过牌。两位成员各自完成两轮行动，本次两轮协作测试结束。');
      else message('Unexpected additional supplier call');
      emit('response.completed', { response: { ...response, status: 'completed', output } });
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const app = await launch(root);
    try {
      const page = await app.firstWindow();
      await page.getByText('跳过登录，直接进入').click();
      const fixture = await page.evaluate(
        async (url) => {
          await window.yispace.call('provider.save', {
            name: 'LOCAL GROUP FIXTURE',
            baseUrl: url,
            apiKey: 'local-fixture',
            models: ['fixture-a', 'fixture-b', 'fixture-c'],
            defaultModel: 'fixture-a',
          });
          const agents = [];
          for (const [i, name] of ['老板', '财务', '产品'].entries())
            agents.push(
              await window.yispace.call<any>('agent.save', {
                name,
                avatar: ['👔', '🧮', '🎨'][i],
                model: `fixture-${['a', 'b', 'c'][i]}`,
                permissionMode: 'full',
              }),
            );
          const c = await window.yispace.call<any>('conversation.saveGroup', {
            name: '斗地主调度验收',
            members: agents.map((a) => a.id),
            leaderId: agents[0].id,
          });
          const s = (await window.yispace.call<Snapshot>('snapshot')).settings;
          await window.yispace.call('settings.save', {
            workspaceRoot: s.workspaceRoot,
            concurrency: 1,
            theme: 'dark',
            fontSize: s.fontSize,
          });
          return { agents, c };
        },
        `http://127.0.0.1:${(server.address() as any).port}/v1`,
      );
      ids = fixture.agents.map((a: any) => a.id);
      const row = page.locator(`[data-conversation-id="${fixture.c.id}"]`);
      await row.click();
      await page.evaluate(
        ({ conversationId, mentions }) =>
          window.yispace.call('message.send', {
            conversationId,
            text: '三人玩两轮斗地主，老板主持，每位成员独立决定出牌。',
            mentions,
            createTask: true,
          }),
        { conversationId: fixture.c.id, mentions: mode === 'goal' ? [] : [ids[0]] },
      );
      await expect
        .poll(async () => (await snapshot(page)).tasks.find((t) => !t.parentId)?.result, { timeout: 60000 })
        .toContain('协作测试结束');
      await expect
        .poll(async () => (await snapshot(page)).runs.filter((r) => r.status !== 'completed').length)
        .toBe(0);
      const s = await snapshot(page);
      expect(s.runs).toHaveLength(9);
      expect(s.tasks).toHaveLength(5);
      expect(s.tasks.every((t) => t.status === 'completed')).toBe(true);
      expect(s.deliveries.filter((d) => d.autoContinuation)).toHaveLength(4);
      expect(s.interactions).toHaveLength(0);
      expect(s.interactions.every((i) => i.state === 'answered')).toBe(true);
      expect(requests).toHaveLength(mode === 'goal' ? 10 : 9);
      expect(s.tasks.find((t) => !t.parentId)?.collaboration?.grants).toHaveLength(0);
      expect(requests.filter((r) => r.model === 'fixture-a').at(-1)?.text).toContain('产品第二轮出7');
      for (const model of ['fixture-a', 'fixture-b', 'fixture-c']) {
        const first = requests.find((r) => r.model === model)!.text;
        expect(first).toContain('Group participation contract');
        expect(first).toContain('actingMemberId');
        expect(first).toContain('not the entire game');
      }
      expect(s.runs.filter((r) => r.agentId === ids[1])).toHaveLength(2);
      expect(s.runs.filter((r) => r.agentId === ids[2])).toHaveLength(2);
      await expect(row.locator('.conversation-activity')).toHaveCount(0);
      await expect(row.locator('.conversation-activity .spin')).toHaveCount(0);
      await expect(page.locator('.header-activity')).toHaveCount(0);
      // Each action ends locally; no supplier request for a redundant final summary.
      for (const run of s.runs) {
        await expect(page.locator(`[data-reply-run="${run.id}"]`)).toHaveCount(1);
      }
      await expect(page.locator('.result-return')).toHaveCount(4);
      const reply = page.locator(`[data-reply-run="${s.runs.find((r) => r.agentId === ids[1])!.id}"]`);
      await expect(reply.locator('.bubble')).toContainText('财务第一轮出4');
      const history = reply.locator('.turn-history');
      await expect(history).not.toHaveAttribute('open');
      await history.locator('summary').click();
      await expect(
        history.getByText('本轮过程：先核对上一手，再独立决定自己的行动。', { exact: true }),
      ).toBeVisible();
      for (const run of s.runs) {
        const bubble = page.locator(`[data-reply-run="${run.id}"] .bubble`);
        const actualReply = s.messages
          .filter((m) => m.runId === run.id && m.sender === 'agent' && m.text.trim())
          .at(-1)!;
        await expect(bubble).toContainText(actualReply.text);
        expect(await bubble.locator('p').allTextContents()).not.toEqual(['…']);
        expect((await bubble.innerText()).trim()).not.toBe('');
      }
      await history.locator('summary').click();
      await page.screenshot({
        path: test.info().outputPath(`${evidence}-${mode}-settled.png`),
        animations: 'disabled',
      });
      await openCompletedTask(page, s.tasks.find(t => !t.parentId)!.goal);
      await page.getByRole('tab', { name: '成员任务' }).click();
      await page.getByRole('button', { name: '查看子任务', exact: true }).first().click();
      await expect(page.getByRole('button', { name: '返回原任务' })).toBeVisible();
      await page.getByRole('button', { name: '返回原任务' }).click();
      await expect(page.getByRole('button', { name: '核对结果后，确认验收' })).toHaveCount(0);
      expect((await snapshot(page)).tasks.every((t) => t.status === 'completed')).toBe(true);
      await page.getByRole('button', { name: '关闭面板' }).click();
      writeFileSync(
        test.info().outputPath(`${evidence}-${mode}.json`),
        JSON.stringify(
          {
            version: s.appVersion,
            runs: 9,
            tasks: 5,
            parentContinuations: 4,
            roundsPerParticipant: 2,
            participationContractDelivered: true,
            approvalMode: mode,
            supplierRequests: requests.length,
            rawReplies: s.messages.filter((m) => m.sender === 'agent').length,
            terminalFollowupRequests: 0,
            visibleReplies: 9,
            expandableOriginals: true,
            noPerChildAcceptance: true,
            automaticCompletion: true,
            idleSpinner: false,
            realCodexRuntime: true,
            localResponsesFixture: true,
          },
          null,
          2,
        ),
      );
    } finally {
      await quit(app);
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

test('legacy group ledger is repaired on upgrade without replay, and offers an explicit continuation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'YiSpace 旧群任务 '));
  const store = new Store(root);
  store.mutate((s) => {
    s.settings.onboarded = true;
    const c = {
      id: 'old-group',
      name: '测试斗地主群',
      kind: 'group' as const,
      avatar: '',
      members: ['a', 'b', 'c'],
      leaderId: 'a',
      createdAt: 1,
      updatedAt: 1,
      readSeq: 0,
    };
    s.conversations.push(c);
    for (const [i, name] of ['老板', '财务', '产品'].entries())
      s.agents.push({
        id: c.members[i],
        name,
        avatar: '🤖',
        model: '',
        workspace: join(root, c.members[i]),
        personality: '',
        description: '',
        memoryEnabled: true,
        revision: 1,
        modelPending: true,
        deleted: false,
        createdAt: 1,
      });
    const source = addMessage(s, {
      conversationId: c.id,
      sender: 'user',
      senderId: 'user',
      senderName: '我',
      avatar: '我',
      text: '你们三人斗地主，老板是地主',
      kind: 'text',
      attachments: [],
      mentions: ['all'],
    });
    const a = newTask(s, c, source, 'a');
    const b = newTask(s, c, source, 'b', a);
    const d = newTask(s, c, source, 'c', b);
    for (const t of [a, b, d]) {
      t.status = t === d ? 'completed' : 'waiting_children';
      t.result = t === d ? '产品过牌，轮到老板。' : '已出牌，等成员结果后继续。';
      s.runs.push({
        id: `run-${t.agentId}`,
        taskId: t.id,
        conversationId: c.id,
        agentId: t.agentId,
        model: 'fixture',
        workspace: root,
        status: 'completed',
        startedAt: 1,
        updatedAt: 1,
        activeTools: [],
      });
      s.deliveries.push({
        id: `delivery-${t.agentId}`,
        messageId: source.id,
        conversationId: c.id,
        agentId: t.agentId,
        taskId: t.id,
        runId: `run-${t.agentId}`,
        seq: source.seq,
        state: 'accepted',
        independent: true,
        createdAt: 1,
      });
    }
  });
  store.close();
  const app = await launch(root);
  try {
    const page = await app.firstWindow();
    const row = page.locator('[data-conversation-id="old-group"]');
    await row.click();
    await expect(row.locator('.conversation-activity')).toHaveCount(0);
    await expect(row.locator('.spin')).toHaveCount(0);
    const s = await snapshot(page);
    expect(s.tasks.map((t) => t.status)).toEqual(['completed', 'completed', 'completed']);
    expect(s.runs).toHaveLength(3);
    expect(s.deliveries).toHaveLength(3);
    await openCompletedTask(page, s.tasks.find(t => !t.parentId)!.goal);
    await page.getByText('继续这个任务', { exact: true }).click();
    await expect(page.getByLabel('任务恢复点', { exact: true })).toBeVisible();
    await page
      .getByLabel('任务恢复点', { exact: true })
      .fill('沿用现有手牌和出牌记录，从老板下一手继续，不要重新发牌。');
    await expect(page.getByRole('button', { name: '按指定恢复点继续' })).toBeEnabled();
    await page.screenshot({ path: test.info().outputPath(`${evidence}-legacy.png`), animations: 'disabled' });
    writeFileSync(
      test.info().outputPath(`${evidence}-legacy.json`),
      JSON.stringify(
        {
          repairedStatuses: s.tasks.map((t) => t.status),
          addedRuns: 0,
          addedDeliveries: 0,
          continuationEntry: true,
        },
        null,
        2,
      ),
    );
  } finally {
    await quit(app);
  }
});
