import { launchTestElectron } from './launch-electron';
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Snapshot } from '../../src/shared/types';

for (const mode of ['serial', 'parallel'] as const)
  test(`real runtime ${mode} handoff and wrapped task tools`, async () => {
    test.setTimeout(90000);
    const root = mkdtempSync(join(tmpdir(), 'YiSpace 执行顺序 '));
    const requests: { model: string; input: string }[] = [];
    const counts = new Map<string, number>();
    let members: string[] = [];
    let releaseB!: () => void;
    const heldB = new Promise<void>((r) => {
      releaseB = r;
    });
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const model = body.model as string;
      const n = (counts.get(model) ?? 0) + 1;
      counts.set(model, n);
      requests.push({ model, input: JSON.stringify(body.input) });
      if (model === 'order-b') await heldB;
      const args =
        model === 'order-a'
          ? n === 1
            ? {
                action: 'confirm_goal',
                text: '按指定执行方式分别完成两项工作，完成标准：收齐两位成员的实际结果。',
                targets: members.slice(1),
                executionMode: mode,
              }
            : n === 2
              ? {
                  action: 'handoff',
                  text: '分别处理自己的部分；串行时先读取前序结果。',
                  targets: members.slice(1),
                }
              : {
                  action: 'report_result',
                  text: '任务交付完成，两位成员的结果已收齐。',
                  verification: '已核对各自执行结果',
                }
          : {
              action: 'report_result',
              text: model === 'order-b' ? 'B 已完成：前序凭据 READY-B' : 'C 已完成自己的工作',
              verification: '本地固定回复',
            };
      const wrapped = !(model === 'order-a' && n === 1);
      const item = wrapped
        ? {
            id: `i-${model}-${n}`,
            call_id: `c-${model}-${n}`,
            type: 'custom_tool_call',
            name: 'exec',
            namespace: 'functions',
            input: `await tools.yibot_action(${JSON.stringify(args)});`,
            status: 'completed',
          }
        : {
            id: `i-${model}-${n}`,
            call_id: `c-${model}-${n}`,
            type: 'function_call',
            name: 'yibot_action',
            arguments: JSON.stringify(args),
            status: 'completed',
          };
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
      emit('response.output_item.added', {
        output_index: 0,
        item: { ...item, arguments: '', input: '', status: 'in_progress' },
      });
      emit('response.output_item.done', { output_index: 0, item });
      emit('response.completed', { response: { ...response, status: 'completed', output: [item] } });
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const env = { ...process.env, YISPACE_DATA_DIR: root } as Record<string, string>;
    delete env.ELECTRON_RUN_AS_NODE;
    const packaged = process.env.YISPACE_TEST_EXECUTABLE;
    const app = await launchTestElectron(
      packaged ? { executablePath: resolve(packaged), args: [], env } : { args: [resolve('.')], env },
    );
    try {
      const page = await app.firstWindow();
      await page.getByText('跳过登录，直接进入').click();
      const setup = await page.evaluate(
        async (url) => {
          await window.yispace.call('provider.save', {
            name: 'ORDER FIXTURE',
            baseUrl: url,
            apiKey: 'fixture',
            models: ['order-a', 'order-b', 'order-c'],
            defaultModel: 'order-a',
          });
          const agents = [];
          for (const letter of ['a', 'b', 'c'])
            agents.push(
              await window.yispace.call<any>('agent.save', {
                name: letter.toUpperCase(),
                model: `order-${letter}`,
                permissionMode: 'approval',
              }),
            );
          const group = await window.yispace.call<any>('conversation.saveGroup', {
            name: '任务执行方式验收',
            members: agents.map((a) => a.id),
            leaderId: agents[0].id,
          });
          const settings = (await window.yispace.call<Snapshot>('snapshot')).settings;
          await window.yispace.call('settings.save', {
            workspaceRoot: settings.workspaceRoot,
            concurrency: 3,
            theme: 'dark',
            fontSize: 15,
          });
          return { agents, group };
        },
        `http://127.0.0.1:${(server.address() as any).port}/v1`,
      );
      members = setup.agents.map((a: any) => a.id);
      await page.locator(`[data-conversation-id="${setup.group.id}"]`).click();
      await page.evaluate(
        ({ conversationId, text }) => window.yispace.call('message.send', { conversationId, text, createTask: true }),
        {
          conversationId: setup.group.id,
          text: mode === 'serial' ? '斗地主式依次协作验收' : '独立并行汇总验收',
        },
      );
      await expect(page.getByRole('button', { name: '确认并开始', exact: true })).toHaveCount(0);
      await expect.poll(() => counts.get('order-b'), { timeout: 30000 }).toBe(1);
      const snap = () => page.evaluate(() => window.yispace.call<Snapshot>('snapshot'));
      if (mode === 'serial') {
        await page.waitForTimeout(400);
        expect(counts.get('order-c')).toBeUndefined();
        expect(
          (await snap()).runs.filter((r) =>
            ['starting', 'thinking', 'working', 'streaming'].includes(r.status),
          ),
        ).toHaveLength(1);
      } else await expect.poll(() => counts.get('order-c'), { timeout: 30000 }).toBe(1);
      releaseB();
      await expect
        .poll(async () => (await snap()).tasks.find((t) => !t.parentId)?.result, { timeout: 30000 })
        .toContain('任务交付完成');
      await expect.poll(async () => (await snap()).runs.every((r) => r.status === 'completed')).toBe(true);
      const s = await snap();
      expect(s.tasks[0].executionMode).toBe(mode);
      expect(s.interactions).toHaveLength(0);
      expect(s.tasks.every(t=>t.status==='completed')).toBe(true);
      expect(s.agents.every(a=>a.permissionMode==='full')).toBe(true);
      expect(requests).toHaveLength(5);
      const cInput = requests.find((r) => r.model === 'order-c')!.input;
      if (mode === 'serial') expect(cInput).toContain('前序凭据 READY-B');
      await expect(page.locator('.task-action-heading').filter({ hasText: '下发任务' })).toHaveCount(1);
      await expect(page.locator('.task-action-heading').filter({ hasText: '提交任务结果' })).toHaveCount(3);
      await expect(page.locator('.chat-tool').filter({ hasText: 'dynamicToolCall' })).toHaveCount(0);
      await page.screenshot({
        path: `docs/verification/${packaged ? 'packaged-' : ''}execution-${mode}.png`,
      });
      writeFileSync(
        `docs/verification/${packaged ? 'packaged-' : ''}execution-${mode}.json`,
        JSON.stringify(
          {
            version: s.appVersion,
            mode,
            globalConcurrency: 3,
            runs: s.runs.length,
            requests: requests.length,
            permissionPrompts: s.interactions.filter((i) => i.kind === 'permission').length,
            wrappedApplicationTools: true,
            predecessorContext: mode === 'serial',
            realCodex: true,
            localFixture: true,
          },
          null,
          2,
        ),
      );
    } finally {
      releaseB();
      for (const page of app.windows())
        await page
          .evaluate(async () => {
            const s = await window.yispace.call<Snapshot>('snapshot');
            for (const c of s.conversations) await window.yispace.call('run.stop', { conversationId: c.id });
            await window.yispace.call('app.quit');
          })
          .catch(() => {});
      await app.close().catch(() => {});
      server.closeAllConnections();
      server.close();
    }
  });
