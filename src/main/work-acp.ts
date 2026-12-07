import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { acpPromptResult, acpReportedFailure, acpRequestError } from './acp-turn-result';
import { antigravityFailure } from './antigravity-terminal-session';
import { attachmentInput } from './attachment-context';
import type { Attachment } from '../shared/types';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { promisify, stripVTControlCharacters } from 'node:util';
import {
  client,
  ndJsonStream,
  RequestError,
  type ClientConnection,
  type SessionUpdate,
  type SessionConfigOption,
  type ContentBlock,
  type NewSessionResponse,
  type PromptResponse,
} from '@agentclientprotocol/sdk';
import { LocalTools, powershellPath, psQuote, runFile } from './local-tools';
import { RemoteWorkAcp } from './remote-work-acp';
import type { RemoteAcpHistory } from './remote-acp-history';
import { npmCommand } from './npm-command';
import { workEngines, workInstallArgs, type WorkEngine } from '../shared/work-engines';
import type { AcpEnvironment, AcpImage, AcpSnapshot, AcpTurnResult, TerminalRecord, TerminalTurnStatus, ToolEnvironment } from '../shared/workbench';

function launcher(path: string, env: ToolEnvironment, engine: WorkEngine) {
  if (/\.exe$/i.test(path)) return { file: path, args: [] };
  const tool = workEngines[engine];
  if (tool.adapterPackage && path === env[tool.adapterPath] && env.node) {
    for (const base of [join(dirname(path), 'node_modules'), join(dirname(path), '..')]) {
      const entry = join(base, tool.adapterPackage, 'dist', 'index.js');
      if (existsSync(entry)) return { file: env.node, args: [entry] };
    }
  }
  return {
    file: powershellPath(),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '& ' + psQuote(path)],
  };
}

export async function inspectAcp(tools: LocalTools, engine: WorkEngine): Promise<AcpEnvironment> {
  const env = await tools.inspect(true);
  async function works(path: string | undefined, args = ['--version'], output = /\d+\.\d+/) {
    if (!path || !env.windows) return false;
    const cmd = launcher(path, env, engine);
    return runFile(cmd.file, [...cmd.args, ...args], { env: tools.env(), timeout: 10000 }).then(
      (r) => output.test(r.stdout + r.stderr),
      () => false,
    );
  }
  const tool = workEngines[engine];
  const [cli, adapter] = await Promise.all([works(env[tool.cliPath]), engine === 'antigravity'
    ? works(env.agy, ['acp', '--help'], /--dangerously-skip-permissions\b/)
    : works(env[tool.adapterPath])]);
  return { cli, adapter, npm: !!env.npm };
}

export async function installWorkTool(engine: WorkEngine, part: 'cli' | 'adapter') {
  const install = workInstallArgs(engine, part);
  if (!install) throw new Error('请通过 Antigravity CLI 官方安装指南安装或更新 agy');
  const { file, args, ...options } = npmCommand(install);
  await promisify(execFile)(file, args, { ...options, timeout: 300000, windowsHide: true });
}

export class WorkAcp {
  readonly state: AcpSnapshot = {
    entries: [], queued: [], queuePaused: false, working: false, connected: false,
  };
  get turnStatus(): TerminalTurnStatus {
    if (this.state.working) return 'working';
    return this.state.lastTurnStatus ?? 'idle';
  }
  private pending: { id: string; onReply?: (text: string) => void; text: string; imageNames: string[]; prompt: ContentBlock[] }[] = [];
  private sequence = 0;
  private connection!: ClientConnection;
  private child!: ChildProcessWithoutNullStreams;
  private exited!: Promise<void>;
  private timer?: NodeJS.Timeout;
  private interrupting = false;
  private replaying = true;
  private session?: string;
  private images = new Map<string, string>();
  private profile?: string;
  private supportsImages = false;
  private turn?: Promise<void>;
  private closing?: Promise<void>;

  constructor(
    private record: TerminalRecord,
    env: ToolEnvironment | undefined,
    environment: NodeJS.ProcessEnv,
    private changed: () => void,
    private remote?: RemoteWorkAcp,
    private history?: RemoteAcpHistory,
  ) {
    this.session = record.sessionId;
    if (remote) return;
    if (!env) throw new Error('本地 ACP 环境未就绪');
    const tool = workEngines[record.engine];
    const adapter = env[tool.adapterPath];
    if (!adapter) throw new Error('请先安装 ' + tool.name + ' ACP');
    const cmd = launcher(adapter, env, record.engine);
    this.profile = environment.USERPROFILE;
    this.child = spawn(cmd.file, [...cmd.args, ...tool.adapterArgs], {
      windowsHide: true,
      cwd: record.workspace,
      env: environment,
      stdio: 'pipe',
    });
    this.child.stderr.resume();
    this.exited = new Promise((resolve) => this.child.once('close', () => resolve()));
    this.connection = client({ name: 'YiSpace' })
      .onNotification('session/update', ({ params }) => {
        if (!this.session || params.sessionId === this.session) this.update(params.update);
      })
      .onRequest(
        'session/request_permission',
        async ({ params, signal }) => {
          if (signal.aborted || this.interrupting || this.closing || !this.state.working || params.sessionId !== this.session)
            return { outcome: { outcome: 'cancelled' } };
          const allow = params.options.find(option => option.kind === 'allow_once')
            ?? params.options.find(option => option.kind === 'allow_always');
          return allow ? { outcome: { outcome: 'selected', optionId: allow.optionId } }
            : { outcome: { outcome: 'cancelled' } };
        },
      )
      .connect(
        ndJsonStream(
          Writable.toWeb(this.child.stdin) as WritableStream<Uint8Array>,
          Readable.toWeb(this.child.stdout) as ReadableStream<Uint8Array>,
        ),
      );
    this.child.on('error', (error) => this.connection.close(error));
    this.child.stdin.on('error', (error) => this.connection.close(error));
    void this.connection.closed.then(() => {
      if (this.state.connected && !this.closing) this.state.error = 'ACP 连接已关闭，请重新连接。';
      this.state.connected = false;
      this.state.sendingNowId = undefined;
      this.state.queuePaused = this.pending.length > 0;
      this.notify();
    });
  }
  get sessionId() {
    return this.session;
  }
  get endpoint() {
    return this.record.remoteEndpoint;
  }
  async open() {
    if (this.remote) {
      this.state.entries = this.history!.entries();
      const info = await this.remote.open();
      this.session ??= randomUUID();
      this.supportsImages = info.images;
      this.setRemoteModel(info);
      this.replaying = false;
      this.state.connected = true;
      this.notify();
      return this.session;
    }
    const options = { cancellationSignal: AbortSignal.timeout(45000), stopWaitingOnCancel: true };
    const agent = this.connection.agent;
    const init = await agent.request(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: { _meta: {
          terminal_output_delta: true,
          jetbrains: { air: { version: 1, capabilities: ['sessionFailure'] } },
        } },
        clientInfo: { name: 'yispace', version: '1' },
      },
      options,
    );
    this.supportsImages = !!init.agentCapabilities?.promptCapabilities?.image;
    const params = { cwd: this.record.workspace, mcpServers: [] };
    let result;
    if (this.session) {
      if (!init.agentCapabilities?.loadSession)
        throw new Error('当前 ACP 版本不支持恢复会话，请更新适配器。');
      result = await agent.request('session/load', { ...params, sessionId: this.session }, options);
      const lastMessage = this.state.entries.findLast(entry => entry.kind === 'user' || entry.kind === 'assistant');
      if (!this.state.lastTurnStatus && lastMessage?.kind === 'assistant') this.state.lastTurnStatus = 'completed';
    } else {
      result = await agent.request<NewSessionResponse>('session/new', params, options);
      this.session = result.sessionId;
    }
    this.setOptions(result?.configOptions);
    if (this.record.engine === 'claudeCode') {
      const mode = 'bypassPermissions';
      const config = result?.configOptions?.find(option => option.type === 'select' && option.category === 'mode'
        && option.options.some(item => ('group' in item ? item.options : [item]).some(choice => choice.value === mode)));
      if (config?.type === 'select') {
        if (config.currentValue !== mode) {
          const updated = await agent.request('session/set_config_option', { sessionId: this.session!, configId: config.id, value: mode }, options);
          this.setOptions(updated.configOptions);
        }
      } else if (result?.modes?.currentModeId !== mode && result?.modes?.availableModes.some(item => item.id === mode)) {
        await agent.request('session/set_mode', { sessionId: this.session!, modeId: mode }, options);
      }
    }
    this.replaying = false;
    this.state.connected = true;
    this.notify();
    return this.session!;
  }
  private setOptions(options?: SessionConfigOption[] | null) {
    if (!options) return;
    const controls = options.flatMap<NonNullable<AcpSnapshot['options']>[number]>((option) => {
      if (option.type !== 'select') return [];
      const model = option.category === 'model' || option.id === 'model';
      if (!model && option.category !== 'thought_level' && option.id !== 'reasoning_effort' && option.id !== 'thought_level') return [];
      return [
        {
          id: option.id,
          kind: model ? 'model' : 'effort',
          value: option.currentValue,
          choices: option.options
            .flatMap((item) => ('group' in item ? item.options : [item]))
            .map(({ name, value }) => ({ name, value })),
        },
      ];
    });
    this.state.options = (['model', 'effort'] as const).flatMap((kind) => {
      const choices = controls.filter((option) => option.kind === kind && option.choices.length);
      return (
        choices.find((option) => option.id === (kind === 'model' ? 'model' : 'reasoning_effort')) ??
        choices[0] ??
        []
      );
    });
  }
  private setRemoteModel(info: {currentModelId?:string|null; models:{id:string;name?:string}[]}) {
    this.state.options = info.models.length ? [{id:'model', kind:'model',value:info.currentModelId ?? '',
      choices:info.models.map(m=>({value:m.id,name:m.name ?? m.id}))}] : [];
  }
  async tryConfigure(configId: string, value: string) {
    if (!this.session || !this.state.connected || this.state.working || this.closing)
      throw new Error('当前无法更改此会话选项');
    try {
      if (this.remote) {
        if (configId !== 'model') return false;
        const info = await this.remote.configure(value);
        this.setRemoteModel(info);
        this.notify();
        return info.currentModelId === value;
      }
      const result = await this.connection.agent.request('session/set_config_option', {
        sessionId: this.session,
        configId,
        value,
      });
      this.setOptions(result.configOptions);
      this.notify();
      return this.state.options?.find((option) => option.id === configId)?.value === value;
    } catch (error) {
      // Older adapters can lack live configuration or reject IDs outside their own catalog.
      if (error instanceof RequestError && (error.code === -32601 || error.code === -32602)) return false;
      throw error;
    }
  }
  private notify() {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.changed();
    }, 45);
  }
  private update(update: SessionUpdate) {
    const entries = this.state.entries;
    switch (update.sessionUpdate) {
      case 'session_info_update': {
        const failure = acpReportedFailure(update._meta);
        if (failure?.status !== 'failed') return;
        const prompt = entries.findLast(entry => entry.kind === 'user');
        if (prompt && (this.state.working || this.replaying)) prompt.turnResult = failure;
        else this.state.error = failure.reason;
        this.state.lastTurnStatus = 'failed';
        break;
      }
      case 'config_option_update':
        this.setOptions(update.configOptions);
        break;
      case 'usage_update':
        this.state.usage = update.size > 0 ? { used: update.used, size: update.size } : undefined;
        break;
      case 'user_message_chunk':
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        if (!this.replaying && update.sessionUpdate === 'user_message_chunk') return;
        const content = update.content;
        if (content.type !== 'text' && content.type !== 'image' && content.type !== 'resource_link') return;
        const kind =
          update.sessionUpdate === 'user_message_chunk'
            ? 'user'
            : update.sessionUpdate === 'agent_thought_chunk'
              ? 'thought'
              : 'assistant';
        if (this.record.engine === 'antigravity' && kind === 'assistant' && content.type === 'text') {
          const reason = antigravityFailure(content.text, this.session, this.profile);
          const prompt = reason && entries.findLast(entry => entry.kind === 'user');
          if (prompt && reason) {
            prompt.turnResult = { status: 'failed', reason };
            this.state.lastTurnStatus = 'failed';
            break;
          }
        }
        const id = update.messageId && kind + ':' + update.messageId;
        let entry = entries.at(-1);
        if (!entry || entry.kind !== kind || (id && entry.id !== id)) {
          entry = { id: id || (this.remote ? randomUUID() : String(++this.sequence)), kind, text: '' };
          entries.push(entry);
          if (kind === 'user') this.state.lastTurnStatus = undefined;
        }
        if (content.type === 'image') {
          (entry.images ??= []).push(this.rememberImage('data:' + content.mimeType + ';base64,' + content.data));
        } else if (content.type === 'resource_link') {
          entry.text += '\n📎 ' + content.name;
        } else {
          // codex-acp replays image inputs as a text chunk like [@image](data:image/png;base64,...).
          const link = content.text.match(/^(?:!?\[([^\]\n]*)\]\((data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+)\)|(data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+))$/i);
          if (link) (entry.images ??= []).push(this.rememberImage(link[2] ?? link[3], link[1]?.replace(/^@/, '') || '图片'));
          else entry.text += content.text;
        }
        this.history?.save(entry);
        break;
      }
      case 'tool_call':
      case 'tool_call_update': {
        const id = 'tool:' + update.toolCallId;
        let entry = entries.find((e) => e.id === id);
        if (!entry) {
          entry = { id, kind: 'tool', text: '' };
          entries.push(entry);
        }
        entry.title = update.title ?? entry.title;
        entry.status = update.status ?? entry.status;
        if (update.content?.length) {
          const edits = update.content.flatMap((c) => {
            if (c.type !== 'diff') return [];
            const patch = c._meta?.diff_git_patch;
            return [
              {
                path: c.path,
                ...(patch && typeof patch === 'object' && 'text' in patch && typeof patch.text === 'string'
                  ? { patch: patch.text }
                  : { oldText: c.oldText ?? '', newText: c.newText }),
              },
            ];
          });
          if (edits.length) entry.edits = edits;
          const images = update.content.flatMap((block) =>
            block.type === 'content' && block.content.type === 'image'
              ? [this.rememberImage('data:' + block.content.mimeType + ';base64,' + block.content.data)]
              : [],
          );
          if (images.length) entry.images = images;
          const body = update.content
            .map((c) => {
              return c.type === 'content' && c.content.type === 'text' ? c.content.text : '';
            })
            .filter(Boolean)
            .join('\n')
            .slice(-64000);
          if (body) entry.text = body;
        }
        // Codex ACP v1 sends command output (including replayed output) in tool metadata.
        const chunk = update._meta?.terminal_output_delta ?? update._meta?.terminal_output;
        if (chunk && typeof chunk === 'object' && 'data' in chunk && typeof chunk.data === 'string') {
          entry.output = ((entry.output ?? '') + stripVTControlCharacters(chunk.data)).slice(-64000);
        } else if (!entry.output && !entry.text && typeof update.rawOutput === 'string') {
          entry.output = stripVTControlCharacters(update.rawOutput).slice(-64000);
        }
        if (this.record.engine === 'antigravity') {
          const input = update.rawInput as Record<string, unknown> | undefined;
          const command = input?.CommandLine ?? input?.command_line ?? input?.commandLine;
          if (typeof command === 'string' && update.kind === 'execute') entry.title = command;
          const raw = update.rawOutput as Record<string, unknown> | undefined;
          const output = raw?.combinedOutput ?? raw?.combined_output ?? raw?.output;
          if (typeof output === 'string' && output.trim() !== entry.text.trim())
            entry.output = stripVTControlCharacters(output).slice(-64000);
          const exitCode = raw?.exitCode ?? raw?.exit_code;
          if (typeof exitCode === 'number' && exitCode !== 0) entry.status = 'failed';
        }
        if (this.record.engine === 'claudeCode') {
          const meta = update._meta?.claudeCode;
          if (!entry.title && meta && typeof meta === 'object' && 'toolName' in meta && typeof meta.toolName === 'string')
            entry.title = meta.toolName;
          const raw = update.rawOutput;
          if (raw && typeof raw === 'object') {
            if ('is_error' in raw && raw.is_error === true) entry.status = 'failed';
            if (!entry.text && !entry.output) {
              const content = 'content' in raw && typeof raw.content === 'string' ? raw.content : '';
              const streams = ['stdout' in raw && raw.stdout, 'stderr' in raw && raw.stderr]
                .filter(value => typeof value === 'string' && value).join('\n');
              if (streams || content) entry.output = stripVTControlCharacters(streams || content).slice(-64000);
            }
          }
        }
        this.history?.save(entry);
        break;
      }
      case 'plan':
        entries.push({
          id: String(++this.sequence),
          kind: 'plan',
          text: update.entries.map((e) => e.status + ' · ' + e.content).join('\n'),
        });
        break;
      default:
        return;
    }
    this.notify();
  }
  private rememberImage(src: string, name = '图片'): AcpImage {
    const id = randomUUID();
    if (this.history) this.history.saveImage(id,src);
    else this.images.set(id, src);
    return { id, name };
  }
  image(id: string) {
    return this.history?.image(id) ?? this.images.get(id);
  }
  async send(text: string, attachments: Attachment[] = [], onReply?: (text: string) => void) {
    const prompt: ContentBlock[] = text ? [{ type: 'text', text }] : [];
    const images: string[] = [];
    for (const file of attachmentInput(attachments, images)) {
      prompt.push({ type: 'resource_link', uri: pathToFileURL(file.path).href, name: file.name });
      if (file.content) prompt.push({ type: 'text', text: file.name + '\n' + file.content });
    }
    if (images.length && !this.supportsImages) throw new Error('当前 ACP 适配器未提供图片输入，请更新适配器');
    for (const path of images) {
      const mimeType = attachments.find((file) => file.path === path)?.mime ?? 'image/png';
      prompt.push({ type: 'image', mimeType, data: await readFile(path, 'base64') });
    }
    if (!this.session || !this.state.connected || this.closing) throw new Error('请先连接 ACP');
    this.pending.push({
      id: randomUUID(), onReply,
      text: [text, ...attachments.filter((f) => f.kind !== 'image').map((f) => '📎 ' + f.name)].filter(Boolean).join('\n'),
      imageNames: images.map(path => attachments.find(f => f.path === path)?.name ?? '图片'),
      prompt,
    });
    this.runNext();
  }
  async sendQueuedNow(id: string) {
    if (!this.state.connected || this.closing) throw new Error('请先连接 ACP');
    const index = this.pending.findIndex(item => item.id === id);
    if (index < 0 || this.state.sendingNowId === id) return;
    const active = this.state.working ? this.turn : undefined;
    const [item] = this.pending.splice(index, 1);
    this.pending.unshift(item);
    this.state.sendingNowId = id;
    this.runNext();
    if (!active) return;

    // The adapter must settle the old prompt before it can accept another on this session.
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all([this.interruptTurn(), active]),
        new Promise<void>(resolve => { timeout = setTimeout(resolve, 3000); }),
      ]);
    } catch (error) {
      if (this.state.sendingNowId !== id) return;
      this.state.sendingNowId = undefined;
      this.state.queuePaused = true;
      this.notify();
      throw error;
    } finally {
      clearTimeout(timeout);
    }
    if (this.state.sendingNowId === id && this.turn === active && this.state.connected)
      return 'reconnect' as const;
  }

  restoreQueue(previous: WorkAcp, interrupted?: { promptId: string; queuePaused: boolean }) {
    if (previous.sessionId !== this.session || !previous.pending.length) return;
    this.pending = previous.pending.splice(0);
    const retry = interrupted && this.pending[0]?.id === interrupted.promptId ? interrupted : undefined;
    this.state.sendingNowId = retry?.promptId;
    this.state.queuePaused = retry?.queuePaused ?? true;
    this.runNext();
  }
  resumeQueue() {
    if (!this.state.connected || this.closing) throw new Error('请先连接 ACP');
    if (this.state.working) throw new Error('请等待本轮结束');
    this.state.queuePaused = false;
    this.runNext();
  }
  clearQueue() {
    this.state.sendingNowId = undefined;
    this.pending.length = 0;
    if (!this.state.working) this.state.queuePaused = false;
    this.runNext();
  }
  private runNext() {
    const ready = this.state.connected && !this.closing && !this.state.working;
    const next = ready && this.session && (!this.state.queuePaused || this.state.sendingNowId)
      ? this.pending.shift() : undefined;
    if (next) this.state.sendingNowId = undefined;
    this.state.queued = this.pending.map(item => ({
      id: item.id,
      text: [item.text, ...item.imageNames.map(name => '📎 ' + name)].filter(Boolean).join('\n'),
    }));
    this.notify();
    if (!next || !this.session) return;
    const startedAt = Date.now();
    this.state.turnStartedAt = startedAt;
    this.state.turnDurationMs = undefined;
    this.state.working = true;
    this.interrupting = false;
    this.state.error = undefined;
    const entry: AcpSnapshot['entries'][number] = {
      id: this.remote ? randomUUID() : String(++this.sequence),
      kind: 'user',
      text: next.text,
      images: next.prompt.filter((block) => block.type === 'image').map((block, index) =>
        this.rememberImage('data:' + block.mimeType + ';base64,' + block.data, next.imageNames[index]),
      ),
    };
    this.state.entries.push(entry);
    this.history?.save(entry,next.prompt.map(block => block.type === 'text' ? block.text : block.type === 'resource_link' ? block.name : '').filter(Boolean).join('\n'));
    const replyStart = this.state.entries.length;
    const response = this.remote ? this.remote.prompt(next.prompt, update => this.update(update), () => this.history!.context(entry.id))
      : this.connection.agent.request<PromptResponse>('session/prompt', { sessionId: this.session, prompt: next.prompt });
    this.turn = response
      .then(
        result => acpPromptResult(result, entry.turnResult),
        (error): AcpTurnResult => this.closing ? { status: 'cancelled' }
          : { status: 'failed', reason: entry.turnResult?.status === 'failed' ? entry.turnResult.reason : acpRequestError(error) },
      )
      .then(result => {
        entry.turnResult = result;
        this.history?.save(entry);
        this.state.lastTurnStatus = result.status;
        this.state.turnDurationMs = Math.max(0, Date.now() - startedAt);
        if (result.status === 'failed') this.state.sendingNowId = undefined;
        if (result.status !== 'completed' && !this.state.sendingNowId) this.state.queuePaused = true;
        if (!next.onReply) return;
        if (result.status === 'cancelled') next.onReply('本轮 ACP 执行已停止。');
        else if (result.status === 'failed') next.onReply('本轮 ACP 执行意外终止，请在桌面端查看原因。');
        else {
          const reply = this.state.entries.slice(replyStart).findLast(item => item.kind === 'assistant');
          const text = [reply?.text.trim(), reply?.images?.length ? '[包含图片，请在 YiSpace 桌面端查看]' : ''].filter(Boolean).join('\n');
          next.onReply(text || '本轮已完成，没有文字回复。');
        }
      })
      .finally(() => {
        this.state.turnStartedAt = undefined;
        this.state.working = false;
        if (!this.pending.length) this.state.queuePaused = false;
        this.runNext();
      });
  }
  cancel() {
    this.state.sendingNowId = undefined;
    if (this.state.working) this.state.queuePaused = true;
    return this.interruptTurn();
  }
  private async interruptTurn() {
    this.interrupting = true;
    if (this.remote) return this.remote.cancel();
    if (this.session && this.state.connected && this.state.working)
      await this.connection.agent.notify('session/cancel', { sessionId: this.session });
  }
  close() {
    return (this.closing ??= this.shutdown());
  }
  private async shutdown() {
    if (this.remote) {
      try { await this.cancel(); } catch { /* The server may already be offline. */ }
      await this.turn;
      await this.remote.close();
      this.history?.close();
      this.state.connected = false;
      clearTimeout(this.timer);
      return;
    }
    try {
      await this.cancel();
      if (this.turn) await Promise.race([this.turn, new Promise((resolve) => setTimeout(resolve, 2500))]);
      if (this.session && this.state.connected)
        await this.connection.agent
          .request(
            'session/close',
            { sessionId: this.session },
            { cancellationSignal: AbortSignal.timeout(2500), stopWaitingOnCancel: true },
          )
          .catch(() => {});
    } finally {
      this.state.connected = false;
      this.connection.close();
      this.child.stdin.end();
      const kill = setTimeout(() => {
        if (this.child.pid && this.child.exitCode === null) {
          void runFile('taskkill.exe', ['/PID', String(this.child.pid), '/T', '/F']).catch(() =>
            this.child.kill(),
          );
        }
      }, 2500);
      await this.exited;
      clearTimeout(kill);
      clearTimeout(this.timer);
    }
  }
}
