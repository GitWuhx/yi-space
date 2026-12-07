import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Snapshot } from '../../src/shared/types';
import { Store, addMessage, newTask, pauseQueue } from '../../src/main/store';

test('preset login, key update and archive-new task all run without model confirmation or resume clicks', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'YiSpace archive delivery '));
  let requests = 0;
  const bodies: string[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    bodies.push(body);
    const n = ++requests;
    const item = {
      id: `m${n}`,
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: `完成第 ${n} 次会话任务`, annotations: [] }],
    };
    const response = {
      id: `r${n}`,
      object: 'response',
      model: 'gpt-6.1-sol',
      status: 'in_progress',
      output: [],
    };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type: string, fields: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    emit('response.created', { response });
    emit('response.output_item.added', { output_index: 0, item });
    emit('response.output_item.done', { output_index: 0, item });
    emit('response.completed', { response: { ...response, status: 'completed', output: [item] } });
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
  try {
    let page = await app.firstWindow();
    await page.getByRole('button', { name: '跳过登录，直接进入' }).click();
    const snapshot = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
    const saveProvider = (apiKey: string) =>
      page.evaluate(
        async ({ baseUrl, apiKey }) => {
          await window.yispace.call('provider.save', {
            name: 'fixture',
            baseUrl,
            apiKey,
            models: ['gpt-6.1-sol'],
            defaultModel: 'gpt-6.1-sol',
          });
        },
        { baseUrl, apiKey },
      );
    await saveProvider('fixture-first');
    const first = await snapshot();
    expect(first.agents.filter((a) => a.presetId).every((a) => !a.modelPending && !!a.model)).toBe(true);
    const agentId = first.agents.find((a) => a.presetId === 'engineer')!.id;
    const group = await page.evaluate(
      async (id) =>
        window.yispace.call<any>('conversation.saveGroup', {
          name: '归档后新任务',
          members: [id],
          leaderId: id,
        }),
      agentId,
    );
    await page.locator(`[data-conversation-id="${group.id}"]`).click();
    await page.getByLabel('消息输入').fill('OLD_CONTEXT_MARKER 旧会话简单回复');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect
      .poll(async () => (await snapshot()).runs.at(-1)?.status, { timeout: 30000 })
      .toBe('completed');
    await saveProvider('fixture-updated');
    expect((await snapshot()).agents.find((a) => a.id === agentId)?.modelPending).toBe(false);
    await page.locator(`[data-conversation-id="${group.id}"]`).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '归档并开启新会话', exact: true }).click();
    await expect(page.locator(`[data-conversation-id="${group.id}"]`)).toHaveCount(0);
    const fresh = (await snapshot()).conversations.find((c) => !c.archivedAt)!;
    await expect(page.locator(`[data-conversation-id="${fresh.id}"]`)).toHaveClass(/selected/);
    await page.getByLabel('发布任务', { exact: true }).check();
    await page.getByLabel('消息输入').fill('NEW_CONTEXT_MARKER 请完成这个简单任务');
    await page.getByRole('button', { name: '发布任务', exact: true }).click();
    await expect
      .poll(async () => (await snapshot()).runs.find((r) => r.conversationId === fresh.id)?.status, {
        timeout: 30000,
      })
      .toBe('completed');
    await expect.poll(async () => (await snapshot()).tasks.find((t) => t.conversationId === fresh.id)?.status,
      { timeout: 15000 }).toBe('completed');
    const final = await snapshot();
    expect(final.tasks.find((t) => t.conversationId === fresh.id)?.status).toBe('completed');
    expect(final.queues.filter((q) => q.id.startsWith(fresh.id) && q.paused)).toEqual([]);
    expect(final.deliveries.find((d) => d.conversationId === fresh.id)?.state).toBe('accepted');
    expect(final.runs[0].threadId).not.toBe(final.runs[1].threadId);
    expect(requests).toBe(2);
    expect(bodies[1]).toContain('NEW_CONTEXT_MARKER');
    expect(bodies[1]).not.toContain('OLD_CONTEXT_MARKER');
    await expect(page.locator('.queue-banner')).toHaveCount(0);
    await page.screenshot({ path: 'docs/verification/archive-delivery-0.1.27.png' });
    await app.close();
    // Persist exactly the 0.1.26 failure: a valid model marked pending, a failed
    // message with no run, and the generic model pause reason after clicking resume.
    const legacy = new Store(root);
    const migrationTaskId = legacy.mutate((s) => {
      s.agents.find((a) => a.id === agentId)!.modelPending = true;
      const c = { ...fresh, id: 'migration-fresh', createdAt: Date.now(), updatedAt: Date.now(), readSeq: 0 };
      s.conversations.push(c);
      const message = addMessage(s, {
        conversationId: c.id,
        sender: 'user',
        senderId: 'user',
        senderName: '我',
        avatar: '',
        kind: 'task',
        text: 'MIGRATION_PENDING_TASK',
        attachments: [],
        mentions: [],
      });
      const task = newTask(s, c, message, agentId);
      s.deliveries.push({
        id: 'migration-delivery',
        messageId: message.id,
        conversationId: c.id,
        agentId,
        seq: message.seq,
        taskId: task.id,
        state: 'failed',
        independent: true,
        createdAt: Date.now(),
      });
      pauseQueue(s, c.id, agentId, '联系人或模型不可用');
      return task.id;
    });
    legacy.close();
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.yispace);
    await expect
      .poll(async () => (await snapshot()).tasks.find((t) => t.id === migrationTaskId)?.status, {
        timeout: 30000,
      })
      .toBe('completed');
    const migrated = await snapshot();
    expect(requests).toBe(3);
    expect(migrated.deliveries.find((d) => d.id === 'migration-delivery')?.state).toBe('accepted');
    expect(migrated.queues.filter((q) => q.id.startsWith('migration-fresh') && q.paused)).toEqual([]);
    expect(
      migrated.messages.filter((m) => m.conversationId === 'migration-fresh' && m.sender === 'user'),
    ).toHaveLength(1);
    writeFileSync(
      'docs/verification/archive-delivery-0.1.27.json',
      JSON.stringify(
        {
          version: final.appVersion,
          packaged: !!executable,
          localResponsesFixture: true,
          requests,
          automaticNewTask: true,
          keyUpdateKeepsConfiguredModels: true,
          independentThread: true,
          noOldContext: true,
          resumeClicks: 0,
          legacyNeverStartedTaskAutomaticallyRecovered: true,
        },
        null,
        2,
      ),
    );
  } finally {
    await app.close().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
