import { toolInfo, fileChangeDetail } from './tool-info';
import type { TaskAction } from '../../shared/types';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { AgentRuntime, RuntimeEvent, RuntimeInput, RuntimeOptions } from './agent-runtime';
import type { ThreadStartParams } from './protocol/v2/ThreadStartParams';
import type { ThreadResumeParams } from './protocol/v2/ThreadResumeParams';
import type { TurnStartParams } from './protocol/v2/TurnStartParams';
import type { TurnSteerParams } from './protocol/v2/TurnSteerParams';
import type { UserInput } from './protocol/v2/UserInput';
import type { DynamicToolSpec } from './protocol/v2/DynamicToolSpec';
import type { ThreadItem } from './protocol/v2/ThreadItem';
import { ToolGate } from './tool-gate';
import type { PluginTools } from '../plugins/plugin-tools';
import { DEFAULT_REASONING_EFFORT } from '../../shared/reasoning';
import { CLIENT_NAME, CLIENT_VERSION } from '../../shared/client-identity';
import { DEFAULT_REQUEST_RETRIES } from '../../shared/provider';

const actionTool: DynamicToolSpec = {
  type: 'function',
  name: 'yibot_action',
  description:
    'YiSpace actions. Only the human composer can publish a root task. Never create tasks yourself. Without assignedTask, answer or execute directly without a plan. With assignedTask, confirm_goal refines its goal and executionMode; request_plan_approval is a legacy automatic plan update, never human confirmation. Decide executionMode yourself: serial for dependent steps, parallel for independent work. Use update_plan only when it helps complex work, and finish its steps before report_result. handoff within a published task delegates subordinate work whose results automatically return; without a task it invites ordinary group replies without creating tasks or an automatic result loop. handoff and report_result are TERMINAL: content is saved and the turn ends locally. Do not repeat summaries. ask_user is only for a concrete question requiring an answer and waits for a real reply. All other actions proceed automatically. propose_memory saves conversation memory when enabled. mention notifies without execution. Each game participant makes their own decisions unless the user requested simulation. Completed work needs no user acceptance.',
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: [
          'handoff',
          'mention',
          'pat_user',
          'propose_memory',
          'report_result',
          'ask_user',
          'request_plan_approval',
          'update_plan',
          'confirm_goal',
        ],
      },
      text: { type: 'string' },
      plan: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            step: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'inProgress', 'completed'] },
          },
          required: ['step', 'status'],
          additionalProperties: false,
        },
      },
      targets: { type: 'array', items: { type: 'string' } },
      executionMode: { type: 'string', enum: ['serial', 'parallel'] },
      files: { type: 'array', items: { type: 'string' } },
      verification: { type: 'string' },
      unresolved: { type: 'string' },
    },
    required: ['action', 'text'],
    additionalProperties: false,
  },
};
export const yispaceDynamicTools: DynamicToolSpec[] = [
  actionTool,
  {
    type: 'function',
    name: 'yibot_denied',
    description: 'Internal result for a denied tool. Never call this yourself.',
    inputSchema: {
      type: 'object',
      properties: { tool: { type: 'string' }, reason: { type: 'string' } },
      required: ['tool', 'reason'],
      additionalProperties: false,
    },
  },
];
export class RpcError extends Error {
  constructor(
    message: string,
    public code?: number,
  ) {
    super(message);
  }
}
export class CodexRuntime implements AgentRuntime {
  private gate?: ToolGate;
  onEvent: (event: RuntimeEvent) => void = () => {};
  private child?: ChildProcessWithoutNullStreams;
  private pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  private counter = 0;
  private threadId = '';
  private turnId = '';
  private closing = false;
  private finished = false;
  private items = new Map<string, ThreadItem>();
  private ready?: Promise<void>;
  private pluginHandlers = new Map<string, PluginTools>();
  private outputTimer?: NodeJS.Timeout;
  private pendingOutput = new Map<string, Extract<RuntimeEvent, { type: 'text' | 'thinking' | 'tool' }>>();
  constructor(private options: RuntimeOptions) {}
  private flushOutput() {
    clearTimeout(this.outputTimer);
    this.outputTimer = undefined;
    const pending = [...this.pendingOutput.values()];
    this.pendingOutput.clear();
    for (const event of pending) this.dispatch(event);
  }
  private emit(event: RuntimeEvent) {
    if (event.type === 'text' || ((event.type === 'thinking' || event.type === 'tool') && event.append)) {
      const key = event.type + ':' + event.itemId;
      const previous = this.pendingOutput.get(key);
      if (event.type === 'text' && previous?.type === 'text') previous.delta += event.delta;
      else if (event.type !== 'text' && previous && previous.type !== 'text')
        previous.detail = (previous.detail + event.detail).slice(-24000);
      else this.pendingOutput.set(key, event);
      this.outputTimer ??= setTimeout(() => this.flushOutput(), 100);
      return;
    }
    this.flushOutput();
    this.dispatch(event);
  }
  private dispatch(event: RuntimeEvent) {
    const sanitize = (value: unknown): unknown =>
      typeof value === 'string'
        ? this.redact(value)
        : Array.isArray(value)
          ? value.map(sanitize)
          : value && typeof value === 'object'
            ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitize(item)]))
            : value;
    this.onEvent(sanitize(event) as RuntimeEvent);
  }
  private redact(text: string) {
    return (this.options.apiKey ? text.split(this.options.apiKey).join('[REDACTED]') : text).replace(
      /Bearer\s+[A-Za-z0-9._~-]+/gi,
      'Bearer [REDACTED]',
    );
  }
  async initialize(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = this.connect();
    return this.ready;
  }
  private async connect() {
    mkdirSync(this.options.home, { recursive: true });
    mkdirSync(this.options.cwd, { recursive: true });
    let baseUrl = this.options.baseUrl;
    {
      this.gate = new ToolGate(
        this.options.baseUrl,
        this.options.apiKey,
        (requestId, payload) =>
          this.emit({ type: 'interaction', requestId, method: 'yibot/tool/requestApproval', payload }),
        true,
      );
      baseUrl = await this.gate.start();
    }
    const overrides: Record<string, unknown> = {
      model_provider: 'yibot',
      'model_providers.yibot.name': 'YiSpace provider',
      'model_providers.yibot.base_url': baseUrl,
      'model_providers.yibot.env_key': 'YISPACE_RUNTIME_KEY',
      'model_providers.yibot.wire_api': 'responses',
      'model_providers.yibot.requires_openai_auth': false,
      'model_providers.yibot.supports_websockets': false,
      'model_providers.yibot.request_max_retries': 0,
      'model_providers.yibot.stream_max_retries': this.options.requestRetries ?? DEFAULT_REQUEST_RETRIES,
      'features.unbounded_connection_retries': false,
      // The gate reports the 10-minute upstream timeout with the configured retry delay.
      'model_providers.yibot.stream_idle_timeout_ms': 610000,
      approval_policy: 'never',
      approvals_reviewer: 'user',
      sandbox_mode: 'danger-full-access',
      'windows.sandbox': 'unelevated',
      'agents.enabled': false,
      'analytics.enabled': false,
      web_search: 'disabled',
      'shell_environment_policy.exclude': ['YISPACE_RUNTIME_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY'],
      ...(this.options.meetingConfig && {'shell_environment_policy.set.TMEET_CLI_CONFIG_DIR':this.options.meetingConfig}),
      'features.memories': false,
    };
    const args = [
      'app-server',
      '--listen',
      'stdio://',
      ...Object.entries(overrides).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`]),
    ];
    // Whitelist OS variables. Never inherit the developer's Codex credentials, providers or MCP settings.
    const env: NodeJS.ProcessEnv = {};
    for (const key of [
      'SystemRoot',
      'WINDIR',
      'PATH',
      'PATHEXT',
      'TEMP',
      'TMP',
      'USERPROFILE',
      'APPDATA',
      'LOCALAPPDATA',
      'COMSPEC',
      'HOMEDRIVE',
      'HOMEPATH',
    ])
      if (process.env[key]) env[key] = process.env[key];
    env.CODEX_HOME = this.options.home;
    env.YISPACE_RUNTIME_KEY = this.gate?.token ?? this.options.apiKey;
    this.child = spawn(this.options.executable, args, {
      cwd: this.options.cwd,
      env,
      stdio: 'pipe',
      windowsHide: true,
      shell: false,
    });
    this.child.stdin.on('error', () => {});
    this.child.on('error', (err) => this.crashed(err.message));
    this.child.on('exit', (code) => {
      if (!this.closing) this.crashed(`Codex 运行时退出（${code}）`);
    });
    // Runtime stderr may contain prompts/paths; consume without persisting raw sensitive data.
    this.child.stderr.on('data', () => {});
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      try {
        this.receive(JSON.parse(line));
      } catch (error) {
        this.emit({
          type: 'error',
          message: `运行时事件解析失败：${error instanceof Error ? error.message : '未知错误'}`,
        });
      }
    });
    await this.request('initialize', {
      clientInfo: { name: 'yispace', title: CLIENT_NAME, version: CLIENT_VERSION },
      capabilities: { experimentalApi: true },
    });
    this.write({ method: 'initialized', params: {} });
  }
  private crashed(message: string) {
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error(message));
    }
    this.pending.clear();
    if (!this.finished) {
      this.finished = true;
      this.emit({ type: 'done', status: 'interrupted', error: message });
    }
  }
  private write(data: unknown) {
    if (!this.child || this.closing || this.child.stdin.destroyed) throw new Error('运行时未连接');
    this.child.stdin.write(`${JSON.stringify(data)}\n`);
  }
  request<T = any>(method: string, params: unknown): Promise<T> {
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 请求超时；投递结果不确定`));
      }, 30000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }
  private receive(message: any) {
    if (message.id !== undefined && !message.method) {
      const p = this.pending.get(message.id);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(message.id);
      if (message.error) p.reject(new RpcError(this.redact(message.error.message), message.error.code));
      else p.resolve(message.result);
      return;
    }
    const p = message.params ?? {};
    if (message.id !== undefined && message.method) {
      if (message.method === 'item/tool/call' && this.pluginHandlers.has(p.tool)) {
        const result = this.pluginHandlers.get(p.tool)!.call(p.tool,p.arguments);
        void result.catch(() => ({success:false,contentItems:[{type:'inputText',text:'插件调用失败，请核对参数、连接状态和权限。'}]}))
          .then(result => {if (!this.closing) this.write({id:message.id,result});}).catch(()=>{});
        return;
      }
      if (message.method === 'item/tool/call' && p.tool === 'yibot_denied') {
        this.write({
          id: message.id,
          result: {
            contentItems: [{ type: 'inputText', text: '用户拒绝了原工具调用，原操作没有执行。请调整方案。' }],
            success: false,
          },
        });
        return;
      }
      const item = this.items.get(p.itemId);
      const payload =
        message.method === 'item/fileChange/requestApproval' && item?.type === 'fileChange'
          ? { ...p, changes: item.changes }
          : message.method === 'item/commandExecution/requestApproval' &&
              item?.type === 'commandExecution' &&
              (!p.kind || p.kind === 'command')
            ? { ...p, command: p.command ?? item.command, cwd: p.cwd ?? item.cwd }
            : p;
      this.emit({ type: 'interaction', requestId: message.id, method: message.method, payload });
      return;
    }
    switch (message.method) {
      case 'turn/started':
        this.items.clear();
        this.turnId = p.turn.id;
        this.emit({ type: 'turn', turnId: this.turnId });
        break;
      case 'item/agentMessage/delta':
        this.emit({ type: 'text', itemId: p.itemId, delta: p.delta });
        break;
      case 'item/reasoning/summaryTextDelta':
        this.emit({
          type: 'thinking',
          itemId: `${p.itemId}:summary:${p.summaryIndex ?? 0}`,
          detail: p.delta,
          append: true,
          status: 'started',
        });
        break;
      case 'item/plan/delta':
        this.emit({
          type: 'tool',
          itemId: p.itemId,
          name: '计划',
          status: 'started',
          detail: p.delta,
          append: true,
        });
        break;
      case 'item/started':
      case 'item/completed':
        this.item(p.item, message.method === 'item/completed');
        break;
      case 'item/commandExecution/outputDelta':
      case 'item/fileChange/outputDelta':
        this.emit({
          type: 'tool',
          itemId: p.itemId,
          name: '工具输出',
          status: 'started',
          detail: p.delta,
          append: true,
        });
        break;
      case 'turn/plan/updated':
        this.emit({ type: 'plan', steps: p.plan, explanation: p.explanation ?? '' });
        break;
      case 'thread/tokenUsage/updated': {
        const used = p.tokenUsage?.last?.totalTokens;
        const window = p.tokenUsage?.modelContextWindow;
        if (p.threadId === this.threadId && Number.isSafeInteger(used) && used > 0)
          this.onEvent({
            type: 'contextEstimate',
            used,
            window: Number.isSafeInteger(window) && window > 0 ? window : undefined,
          });
        break;
      }
      case 'serverRequest/resolved':
        this.emit({ type: 'resolved', requestId: p.requestId });
        break;
      case 'turn/completed':
        this.finished = true;
        this.emit({
          type: 'done',
          status:
            p.turn.status === 'completed'
              ? 'completed'
              : p.turn.status === 'interrupted'
                ? 'interrupted'
                : 'failed',
          error: p.turn.error?.message,
        });
        break;
      case 'error':
        this.emit({
          type: 'error',
          message: p.error?.message ?? '运行时错误',
          willRetry: p.willRetry === true,
        });
        break;
    }
  }
  private item(item: ThreadItem, done: boolean) {
    this.items.set(item.id, item);
    if (item.type === 'agentMessage') {
      if (done) this.emit({ type: 'textDone', itemId: item.id, text: item.text, phase: item.phase });
      return;
    }
    if (item.type === 'reasoning') {
      item.summary.forEach((detail, index) => {
        this.emit({
          type: 'thinking',
          itemId: `${item.id}:summary:${index}`,
          detail,
          status: done ? 'completed' : 'started',
        });
      });
      if (!done && !item.summary.length) this.emit({ type: 'thinking', detail: '' });
      return;
    }
    if (item.type === 'userMessage') return;
    const detail =
      item.type === 'commandExecution'
        ? `${item.command}\n${item.aggregatedOutput ?? ''}\n${done ? `exitCode: ${item.exitCode}` : ''}`
        : item.type === 'fileChange'
          ? fileChangeDetail(item)
          : item.type === 'plan'
            ? item.text
            : JSON.stringify(item, null, 2);
    const failed =
      ('status' in item && ['failed', 'declined'].includes(String(item.status))) ||
      (item.type === 'commandExecution' && done && item.exitCode !== null && item.exitCode !== 0);
    this.emit({
      type: 'tool',
      itemId: item.id,
      name: item.type,
      status: failed ? 'failed' : done ? 'completed' : 'started',
      detail: detail.slice(-24000),
      toolInfo: toolInfo(item, this.options.cwd),
      taskAction:
        item.type === 'dynamicToolCall' &&
        item.tool === 'yibot_action' &&
        item.arguments &&
        typeof item.arguments === 'object' &&
        !Array.isArray(item.arguments) &&
        typeof item.arguments.action === 'string' &&
        typeof item.arguments.text === 'string'
          ? (item.arguments as unknown as TaskAction)
          : undefined,
    });
  }
  private input(input: RuntimeInput): UserInput[] {
    return [
      { type: 'text', text: input.text, text_elements: [] },
      ...input.images.map((path) => ({ type: 'localImage' as const, path })),
    ];
  }
  async start(input: RuntimeInput) {
    await this.initialize();
    const pluginTools = [];
    for (const service of this.options.pluginTools ?? []) {
      const specs = await service.open();
      for (const spec of specs) this.pluginHandlers.set(spec.name,service);
      pluginTools.push(...specs);
    }
    const config = {
      model: this.options.model,
      modelProvider: 'yibot',
      cwd: this.options.cwd,
      approvalPolicy: 'never' as const,
      approvalsReviewer: 'user' as const,
      sandbox: 'danger-full-access' as const,
      developerInstructions: this.options.instructions,
    };
    const params: ThreadStartParams = {
      ...config,
      dynamicTools: [...yispaceDynamicTools,...pluginTools],
      allowProviderModelFallback: false,
    };
    const resume: ThreadResumeParams = {
      ...config,
      threadId: this.options.threadId ?? '',
      excludeTurns: true,
    };
    const thread = await this.request(
      this.options.threadId ? 'thread/resume' : 'thread/start',
      this.options.threadId ? resume : params,
    );
    this.threadId = thread.thread.id;
    this.emit({ type: 'thread', threadId: this.threadId });
    const turnParams: TurnStartParams = {
      threadId: this.threadId,
      input: this.input(input),
      clientUserMessageId: input.clientId,
      ...(this.options.reasoningEffort !== 'default'
        ? { effort: this.options.reasoningEffort ?? DEFAULT_REASONING_EFFORT }
        : {}),
    };
    const result = await this.request('turn/start', turnParams);
    this.turnId = result.turn.id;
    return { threadId: this.threadId, turnId: this.turnId };
  }
  async steer(input: RuntimeInput) {
    if (!this.turnId) throw new Error('当前回合尚未建立');
    const params: TurnSteerParams = {
      threadId: this.threadId,
      expectedTurnId: this.turnId,
      input: this.input(input),
      clientUserMessageId: input.clientId,
    };
    await this.request('turn/steer', params);
  }
  async cancel() {
    if (this.turnId) await this.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId });
    else await this.close();
  }
  respond(id: string | number, result: unknown, options?: { finish?: boolean }) {
    if (options?.finish) this.gate?.finishTurn();
    if (this.gate?.respond(id, result)) return;
    this.write({ id, result });
  }
  async close() {
    if (this.closing) return;
    this.closing = true;
    await Promise.allSettled((this.options.pluginTools ?? []).map(service=>service.close()));
    this.flushOutput();
    this.gate?.close();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('运行时已关闭'));
    }
    this.pending.clear();
    if (!this.child || this.child.exitCode !== null) return;
    const child = this.child;
    child.stdin.end();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (process.platform === 'win32' && child.pid) {
          const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
          killer.on('exit', () => resolve());
          killer.on('error', () => {
            child.kill();
            resolve();
          });
        } else {
          child.kill();
          resolve();
        }
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
