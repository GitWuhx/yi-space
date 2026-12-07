import { WorkAcp, installWorkTool, inspectAcp } from './work-acp';
import { RemoteWorkAcp, remoteEndpoint } from './remote-work-acp';
import { RemoteAcpHistory } from './remote-acp-history';
import { safeStorage } from 'electron';
import { engineIds, workEngines, type WorkEngine } from '../shared/work-engines';
import { workRuntimes } from './work-engine-runtime';
import type { WorkMode } from '../shared/workbench';
import { EventEmitter } from 'node:events';
import { mkdirSync, readdirSync, existsSync, realpathSync } from 'node:fs';
import { readFile, writeFile, readdir, rm, rmdir } from 'node:fs/promises';
import { previewWorkspaceFile, saveWorkspaceFile } from './workspace-file';
import { dirname, join, relative, isAbsolute, resolve, sep } from 'node:path';
import { type TerminalActivity, sessionUuid as UUID } from './terminal-session';
import type { IPty } from 'node-pty';
import { z } from 'zod';
import { Store, id, terminalProjectFor } from './store';
import { LocalTools, directory, psQuote } from './local-tools';
import { parseTerminalArguments } from '../shared/terminal-command';
import { TerminalConfig } from './terminal-config';
import { reasoningEfforts } from '../shared/reasoning';
import { unsupportedModel } from '../shared/model-catalog';
import { compareListOrder, moveListEntry } from '../shared/list-order';
import type {
  TerminalRecord,
  TerminalBuffer,
  TerminalEvent,
  TerminalProcess,
  TreeEntry,
} from '../shared/workbench';

const ID = z.string().min(1).max(150);

type Live = {
  pty: IPty;
  exited: Promise<void>;
  submitted: boolean;
  buffer: string;
  sequence: number;
  truncated: boolean;
  status: 'running' | 'exited';
  exitCode?: number;
  timer: NodeJS.Timeout;
  dbDir: string;
  session: TerminalActivity;
  error?: string;
  command: string;
};
function closeTab(tabs: { ids: string[]; selected?: string }, id: string) {
  const index = tabs.ids.indexOf(id);
  if (index < 0) return;
  tabs.ids.splice(index, 1);
  if (tabs.selected === id) tabs.selected = tabs.ids[Math.min(index, tabs.ids.length - 1)];
}

export class TerminalManager extends EventEmitter {
  private config: TerminalConfig;
  private live = new Map<string, Live>();
  private acp = new Map<string, WorkAcp>();
  private transitions = new Map<string, Promise<unknown>>();
  private deletingProjects = new Set<string>();
  private openingSessions = new Map<string, string>();
  private pendingModes = new Map<string, WorkMode>();
  private processErrors = new Map<string, string>();
  private opening = new Set<string>();
  private installing?: Promise<void>;
  private starting = new Set<string>();
  private closed = false;
  constructor(
    private store: Store,
    private tools: LocalTools,
    private runtimeExecutable = '',
  ) {
    super();
    this.config = new TerminalConfig(() => this.tools.env());
  }
  get busy() {
    return [...this.live.values()].some((v) => v.status === 'running') || this.starting.size > 0 || this.acp.size > 0 || this.transitions.size > 0;
  }
  isOpenAcp(id: string) {
    const record = this.store.state.terminals.find(t => t.id === id);
    return record?.mode === 'acp' && !!this.store.state.settings.terminalTabs?.ids.includes(id)
      && !this.closed && !this.opening.has(id) && !this.deletingProjects.has(record.projectId ?? '')
      && !!this.acp.get(id)?.state.connected;
  }
  states(): TerminalProcess[] {
    const processes: TerminalProcess[] = [];
    for (const { id, engine } of this.store.state.terminals) {
      const acp = this.acp.get(id);
      const terminal = this.live.get(id);
      const opening = this.opening.has(id);
      const connectionError = acp && !acp.state.connected ? acp.state.error : undefined;
      const error = this.processErrors.get(id) ?? (acp ? connectionError : terminal?.error);
      if (!acp && !terminal && !opening && !error) continue;
      const status = acp ? (acp.state.connected ? 'running' : 'exited') : terminal?.status;
      processes.push({
        id,
        status: opening ? 'starting' : status ?? 'exited',
        acpConnected: this.isOpenAcp(id),
        turnStatus: acp?.turnStatus ?? terminal?.session.turnStatus ?? 'idle',
        exitCode: acp ? undefined : terminal?.exitCode,
        command: acp ? [workEngines[engine].adapter, ...workEngines[engine].adapterArgs].join(' ') : terminal?.command,
        pendingMode: this.pendingModes.get(id),
        error,
      });
    }
    return processes;
  }
  private turnActive(id: string) {
    const terminal = this.live.get(id);
    const acp = this.acp.get(id)?.state;
    return acp?.working || !!acp?.queued.length || (terminal?.status === 'running' && terminal.session.working);
  }
  private finishPendingSwitch(id: string) {
    const mode = this.pendingModes.get(id);
    if (!mode || this.closed || this.turnActive(id)) return;
    this.pendingModes.delete(id);
    void this.call('terminal.switch', { id, mode }).catch(error => {
      this.processErrors.set(id, String(error));
      this.emit('changed');
    });
  }
  private record(value: unknown) {
    const key = ID.parse(value);
    const record = this.store.state.terminals.find((t) => t.id === key);
    if (!record) throw new Error('终端记录不存在');
    return record;
  }
  private moveSession(id: string, position: 'first' | 'last' | 'pin') {
    const record = this.record(id);
    const pinned = position === 'pin' ? !record.pinned : !!record.pinned;
    const peers = this.store.state.terminals.filter(t => t.id !== id && t.projectId === record.projectId && !!t.pinned === pinned).sort(compareListOrder);
    const target = position === 'last' ? peers.at(-1) : peers[0];
    if (position !== 'pin' && (!target || (position === 'last' ? compareListOrder(record, target) > 0 : compareListOrder(record, target) < 0))) return;
    const order = peers.map(t => t.id);
    if (position === 'last') order.push(id); else order.unshift(id);
    this.store.mutate(s => {
      const ranks = new Map(order.map((key, index) => [key, index]));
      for (const t of s.terminals) {
        if (t.id === id) t.pinned = pinned;
        const rank = ranks.get(t.id);
        if (rank !== undefined) t.listOrder = rank;
      }
    });
  }
  private assertSessionOwner(id: string, sessionId?: string, endpoint = this.store.state.terminals.find(t => t.id === id)?.remoteEndpoint) {
    if (!sessionId) return;
    const uuid = sessionId.toLowerCase();
    // Use the first saved owner for legacy records already sharing a thread.
    const owner = this.store.state.terminals.find(t => t.remoteEndpoint === endpoint && t.sessionId?.toLowerCase() === uuid);
    if (owner && owner.id !== id) throw new Error('此会话已在项目列表中，请打开「' + owner.name + '」。');
    const opening = this.openingSessions.get(uuid);
    if (!endpoint && opening && opening !== id) throw new Error('此会话正在其他会话记录中打开。');
    for (const [key, session] of this.acp)
      if (key !== id && session.endpoint === endpoint && session.sessionId?.toLowerCase() === uuid) throw new Error('此会话已在其他会话记录中打开。');
  }
  private captureSession(record: TerminalRecord, current: Live) {
    if (this.closed || this.live.get(record.id) !== current || current.error) return;
    const saved = this.record(record.id).sessionId;
    const previous = current.session.turnStatus;
    const sessionId = current.session.savedId(current.dbDir, saved);
    if (previous !== current.session.turnStatus) {
      if (current.session.working) this.moveSession(record.id, 'first');
      this.emit('changed');
    }
    if (!sessionId) return;
    try {
      this.saveSession(record.id, sessionId);
    } catch (error) {
      current.error = (error as Error).message;
      // The native history picker can select an already owned thread. Close this second attachment.
      this.stopProcess(current);
      this.emit('changed');
      return;
    }
    return sessionId;
  }
  private saveSession(terminalId: string, sessionId: string) {
    this.assertSessionOwner(terminalId, sessionId);
    if (this.closed || this.record(terminalId).sessionId === sessionId) return;
    this.store.mutate((s) => {
      const entry = s.terminals.find(t => t.id === terminalId)!;
      entry.sessionId = sessionId;
      entry.updatedAt = Date.now();
    });
  }
  private async start(record: TerminalRecord, cols: number, rows: number) {
    if (this.closed) throw new Error('应用正在退出');
    this.assertSessionOwner(record.id, record.sessionId);
    if (this.live.get(record.id)?.status === 'running') return this.buffer(record.id);
    if (this.starting.has(record.id)) throw new Error('终端正在启动');
    const tool = workEngines[record.engine];
    this.starting.add(record.id);
    try {
      const env = await this.tools.inspect(true);
      if (!env.windows || !env.powershell) throw new Error('终端目前仅支持 Windows PowerShell');
      const executable = env[tool.cliPath];
      if (!executable) {
        const install = tool.cliPackage ? '请按环境引导使用 npm 安装' : '请按官方指南安装 Antigravity CLI';
        throw new Error('未找到 ' + tool.name + ' 命令，' + install + '后重新检测');
      }
      const workspace = directory(record.workspace);
      const dbDir = join(this.store.root, 'terminal-state', record.id);
      mkdirSync(dbDir, { recursive: true });
      const { session, args, displayArgs, environment } = workRuntimes[record.engine].terminal(record, workspace, dbDir);
      const command = `& ${psQuote(executable)} ${args.map(psQuote).join(' ')}`;
      const script = `[Console]::OutputEncoding = [Text.UTF8Encoding]::new(); $OutputEncoding = [Console]::OutputEncoding; Set-Location -LiteralPath ${psQuote(workspace)}; ${command}; $Host.UI.RawUI.WindowTitle = ${psQuote(session.exitTitle)}`;
      const pty = await import('node-pty');
      if (this.closed) throw new Error('应用正在退出');
      const terminalEnv = this.tools.env();
      for (const key of Object.keys(terminalEnv))
        if (['NO_COLOR', 'FORCE_COLOR', 'CLICOLOR', 'TERM', 'COLORTERM'].includes(key.toUpperCase()))
          delete terminalEnv[key];

      const child = pty.spawn(
        env.powershell,
        ['-NoLogo', '-NoExit', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        {
          name: 'xterm-256color',
          cols,
          rows,
          cwd: workspace,
          env: {
            ...terminalEnv,
            ...environment,
            TERM: 'xterm-256color',
            COLORTERM: 'truecolor',
            CLICOLOR: '1',
            FORCE_COLOR: '1',
            TERM_PROGRAM: 'YiSpace',
          } as Record<string, string>,
          useConpty: true,
        },
      );
      let resolveExit!: () => void;
      const current: Live = {
        exited: new Promise<void>(resolve => { resolveExit = resolve; }),
        submitted: false,
        pty: child,
        buffer: '',
        sequence: 0,
        truncated: false,
        status: 'running',
        dbDir,
        session,
        command: [tool.command, ...displayArgs].join(' '),
        timer: setInterval(() => {
          try {
            this.captureSession(record, current);
            this.finishPendingSwitch(record.id);
          } catch {}
        }, 1500),
      };
      current.timer.unref();
      this.live.set(record.id, current);
      child.onData((data) => {
        if (this.live.get(record.id) !== current) return;
        const prefix = session.prefix;
        const finished = session.finished;
        const previousTurn = session.turnStatus;
        session.observe(data);
        if (previousTurn !== session.turnStatus) {
          if (session.turnStatus === 'working') this.moveSession(record.id, 'first');
          this.emit('changed');
        }
        if (prefix !== session.prefix || finished !== session.finished) this.captureSession(record, current);
        this.finishPendingSwitch(record.id);
        current.sequence++;
        current.buffer += data;
        if (current.buffer.length > 1024 * 1024) {
          current.buffer = current.buffer.slice(-1024 * 1024);
          current.truncated = true;
        }
        this.emit('data', { id: record.id, sequence: current.sequence, data } satisfies TerminalEvent);
      });
      child.onExit(({ exitCode }) => {
        resolveExit();
        const naturallyExited = current.status === 'running';
        current.status = 'exited';
        current.exitCode = exitCode;
        clearInterval(current.timer);
        if (naturallyExited) {
          try {
            child.kill();
          } catch {
            /* Release ConPTY handles after shell exit. */
          }
        }
        if (!this.closed && this.live.get(record.id) === current) {
          try {
            this.captureSession(record, current);
          } catch {}
          this.finishPendingSwitch(record.id);
          this.emit('changed');
        }
      });
      this.store.mutate((s) => {
        const t = s.terminals.find((t) => t.id === record.id)!;
        t.startedAt ??= Date.now();
        t.updatedAt = Date.now();
      });
      this.emit('changed');
      return this.buffer(record.id);
    } finally {
      this.starting.delete(record.id);
    }
  }
  private buffer(id: string): TerminalBuffer {
    const live = this.live.get(id);
    return { data: live?.buffer ?? '', sequence: live?.sequence ?? 0, truncated: live?.truncated ?? false };
  }
  stop(id: string) {
    const current = this.live.get(id);
    if (!current || current.status !== 'running') return;
    try {
      this.captureSession(this.record(id), current);
    } catch {}
    this.stopProcess(current);
    this.emit('changed');
  }
  private stopProcess(current: Live) {
    if (current.status !== 'running') return;
    clearInterval(current.timer);
    current.status = 'exited';
    current.pty.kill();
  }
  dispose() {
    this.closed = true;
    return this.stopAll();
  }
  async stopAll() {
    this.pendingModes.clear();
    for (const id of this.live.keys()) this.stop(id);
    await Promise.allSettled([...this.transitions.values()]);
    for (const id of this.live.keys()) this.stop(id);
    await Promise.all([...this.acp.keys()].map(id => this.closeAcp(id)));
  }
  async call(method: string, raw: unknown, accepting?: () => boolean, onReply?: (text: string) => void): Promise<unknown> {
    if (method === 'terminal.acp.check') return inspectAcp(this.tools, z.enum(engineIds).default('codex').parse(raw ?? undefined));
    if (method === 'terminal.acp.install') {
      const { engine, part } = z.object({ engine: z.enum(engineIds), part: z.enum(['cli', 'adapter']) }).parse(
        typeof raw === 'string' ? { engine: 'codex', part: raw === 'codex' ? 'cli' : raw } : raw,
      );
      if (this.installing) throw new Error('安装正在进行');
      this.installing = installWorkTool(engine, part);
      try { await this.installing; return await inspectAcp(this.tools, engine); }
      finally { this.installing = undefined; }
    }
    const key = typeof raw === 'string' ? raw : (raw as { id?: string } | null)?.id;
    const owner = key && this.store.state.terminals.find(t => t.id === key)?.projectId;
    if (owner && this.deletingProjects.has(owner)) throw new Error('项目正在删除');
    // Serialize submissions with session changes so attachment reads preserve send order.
    if (key && [
      'terminal.open', 'terminal.acp.open', 'terminal.acp.configure', 'terminal.acp.send',
      'terminal.acp.sendQueuedNow', 'terminal.acp.resumeQueue', 'terminal.acp.clearQueue', 'terminal.switch', 'terminal.restart',
      'terminal.stop', 'terminal.delete', 'terminal.save', 'terminal.project.delete', 'terminal.acp.stopTurns',
    ].includes(method)) {
      const previous = this.transitions.get(key);
      const operation = (previous ?? Promise.resolve()).catch(() => {}).then(async () => {
        if (accepting && (!accepting() || !this.isOpenAcp(key))) throw new Error('绑定已更换或桌面端会话未开启');
        const starting =
          (method === 'terminal.open' && this.live.get(key)?.status !== 'running') ||
          (method === 'terminal.acp.open' && !this.acp.get(key)?.state.connected);
        if (!starting) return this.dispatch(method, raw, onReply);
        this.processErrors.delete(key);
        this.opening.add(key);
        this.emit('changed');
        try {
          return await this.dispatch(method, raw);
        } catch (error) {
          this.processErrors.set(key, (error as Error).message);
          throw error;
        } finally {
          this.opening.delete(key);
          this.emit('changed');
        }
      });
      this.transitions.set(key, operation);
      try { return await operation; }
      finally { if (this.transitions.get(key) === operation) this.transitions.delete(key); }
    }
    return this.dispatch(method, raw);
  }
  private async requireAcp(engine: WorkEngine) {
    const env = await inspectAcp(this.tools, engine);
    if ((!env.cli || !env.adapter) && workEngines[engine].adapterArgs.length)
      throw new Error('请安装或更新 Antigravity CLI，并确认 agy acp 可用后重新检测。');
    if (!env.cli || !env.adapter) throw new Error('ACP 环境未就绪，请安装 ' + workEngines[engine].name + ' CLI 和 ACP 适配器后重新检测。');
  }
  private async connectAcp(record: TerminalRecord, interrupted?: { promptId: string; queuePaused: boolean }) {
    if (this.closed) throw new Error('应用正在退出');
    this.assertSessionOwner(record.id, record.sessionId);
    const previous = this.acp.get(record.id);
    if (previous?.state.connected) return { sessionId: previous.sessionId!, state: previous.state };
    if (previous) await previous.close();
    const env = record.remoteEndpoint ? undefined : await this.tools.inspect();
    const dbDir = join(this.store.root, 'terminal-state', record.id);
    mkdirSync(dbDir, { recursive: true });
    if (this.closed) throw new Error('应用正在退出');
    const environment = record.remoteEndpoint ? {} : workRuntimes[record.engine].acpEnvironment(record, this.tools.env(), dbDir);
    let remote: RemoteWorkAcp | undefined;
    if (record.remoteEndpoint) {
      const credentials = JSON.parse(safeStorage.decryptString(await readFile(join(dbDir, 'remote-key.bin'))));
      if (credentials.endpoint !== record.remoteEndpoint) throw new Error('会话地址与保存的密钥不匹配');
      remote = new RemoteWorkAcp(credentials.endpoint, credentials.apiKey, record.workspace, this.runtimeExecutable);
    }
    let previousTurn = 'idle';
    let connected = false;
    const session = new WorkAcp(record, env, environment, () => {
      if (this.acp.get(record.id) !== session) return;
      if (previousTurn !== session.turnStatus || connected !== session.state.connected) {
        previousTurn = session.turnStatus;
        connected = session.state.connected;
        this.emit('changed');
      }
      this.emit('work-update', record.id);
      this.finishPendingSwitch(record.id);
    }, remote, remote ? new RemoteAcpHistory(join(dbDir,'history.sqlite')) : undefined);
    this.acp.set(record.id, session);
    try {
      const sessionId = await session.open();
      if (!UUID.test(sessionId) || this.closed) throw new Error('无法获取有效的会话 ID');
      this.assertSessionOwner(record.id, sessionId, record.remoteEndpoint);
      // A resumed adapter may report its previous selection before applying launch preferences.
      for (const kind of ['model', 'effort'] as const) {
        const desired = kind === 'model' ? record.acpModel : record.acpReasoningEffort;
        if (!desired || (kind === 'effort' && desired === 'default')) continue;
        const option = session.state.options?.find(o => o.kind === kind);
        // Native model availability follows the signed-in account. Keep the agent's current
        // choice when a previously selected model or effort is no longer offered.
        if (workEngines[record.engine].protocol === 'native' && !option?.choices.some(choice => choice.value === desired)) continue;
        if ((!option && record.engine === 'claudeCode') || (option && option.value !== desired && !await session.tryConfigure(option.id, desired)))
          throw new Error(kind === 'model' ? '当前供应商没有接受此模型 ID' : '当前供应商没有接受此思考等级');
      }
      if (record.engine === 'antigravity' && this.store.state.terminals.some(t => t.id === record.id))
        this.saveSession(record.id, sessionId);
      if (previous) session.restoreQueue(previous, interrupted);
      return { sessionId, state: session.state };
    } catch (error) {
      await this.closeAcp(record.id);
      if (previous?.state.queued.length) this.acp.set(record.id, previous);
      const details = (error as { data?: { details?: unknown } })?.data?.details;
      if (typeof details === 'string') throw new Error(workEngines[record.engine].name + ' ACP：' + details.slice(0, 1600));
      throw error;
    }
  }
  private async closeAcp(id: string) {
    const session = this.acp.get(id);
    if (!session) return;
    await session.close();
    if (this.acp.get(id) === session) this.acp.delete(id);
    this.emit('work-update', id);
    this.emit('changed');
  }
  private async removeSessionStorage(record: TerminalRecord) {
    this.pendingModes.delete(record.id);
    this.processErrors.delete(record.id);
    await this.closeAcp(record.id);
    const live = this.live.get(record.id);
    if (live) {
      this.stop(record.id);
      await live.exited;
      this.live.delete(record.id);
    }
    await this.removeSessionIndex(record.id);
  }
  private async removeSessionIndex(recordId: string) {
    const base = resolve(this.store.root, 'terminal-state');
    const dir = resolve(base, recordId);
    if (dirname(dir) !== base) throw new Error('会话存储路径无效');
    if (!existsSync(dir)) return;
    const expected = join(realpathSync(this.store.root), 'terminal-state', recordId);
    if (realpathSync(dir) !== expected || this.store.state.terminalProjects.some(project => {
      const path = relative(dir, project.workspace);
      return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
    })) throw new Error('会话存储目录与工作目录重叠或已被重定向，无法删除');
    // Codex writes its SQLite indexes here. Leave unrelated files and subdirectories intact.
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isFile() && (/\.sqlite(?:-wal|-shm|-journal)?$/i.test(entry.name) ||
        entry.name === 'agy-terminal.log' || entry.name === 'remote-key.bin' || entry.name === 'history.sqlite-journal' || /^claude-(?:hooks|signal-[\da-f-]{36})\.json$/i.test(entry.name)))
        await rm(join(dir, entry.name), { force: true });
    }
    if (!(await readdir(dir)).length) await rmdir(dir);
  }
  private async saveRecord(raw: unknown, openProjectId?: string, remote?: {endpoint:string; apiKey:string}) {
    const p = z
      .object({
        id: ID.optional(),
        name: z.string().trim().min(1).max(80),
        mode: z.enum(['terminal','acp']).optional(),
        engine: z.enum(engineIds),
        workspace: z.string().max(4000),
        extraArgs: z
          .string()
          .trim()
          .max(8000)
          .refine((value) => !value.includes('\0'))
          .optional(),
        sessionId: z.string().trim().regex(UUID, '会话 ID 格式无效，请填写会话的 UUID').optional(),
        resumePicker: z.boolean().optional(),
        yolo: z.boolean().optional(),
        noDaemon: z.boolean().optional(),
      })
      .strict()
      .parse(raw);
    const workspace = directory(p.workspace);
    const old = p.id ? this.record(p.id) : undefined;
    if (old && p.engine !== old.engine) throw new Error('已有会话不能更换工具，请新建会话');
    if (p.engine !== 'codex' && p.resumePicker)
      throw new Error('请在「从终端恢复」中填写 ' + workEngines[p.engine].name + ' 会话 ID');
    if (p.engine !== 'codex' && old && p.sessionId && p.sessionId.toLowerCase() !== old.sessionId?.toLowerCase())
      throw new Error('请通过「从终端恢复」打开其他 ' + workEngines[p.engine].name + ' 会话');
    const projectId = openProjectId ?? old?.projectId ?? this.store.state.terminalProjects.find(
      project => relative(project.workspace, workspace) === '',
    )?.id;
    if (projectId && this.deletingProjects.has(projectId)) throw new Error('项目正在删除');
    const extraArgs = p.extraArgs ?? old?.extraArgs ?? '';
    parseTerminalArguments(extraArgs);
    if (old && old.workspace !== workspace) throw new Error('已有终端的工作区不能修改，请新增终端');
    if (
      old &&
      (this.live.get(old.id)?.status === 'running' || this.acp.has(old.id)) &&
      p.sessionId !== undefined &&
      p.sessionId.toLowerCase() !== old.sessionId?.toLowerCase()
    )
      throw new Error('请先停止终端再更换会话编号');
    if (old && p.mode && (old.mode ?? 'terminal') !== p.mode) throw new Error('请通过模式切换操作修改');
    const key = old?.id ?? id();
    const mode: WorkMode = old?.mode ?? p.mode ?? 'terminal';
    let sessionId = (p.sessionId ?? old?.sessionId)?.toLowerCase();
    this.assertSessionOwner(key, sessionId);
    try {
      if (remote) {
        if (p.engine !== 'antigravity' || mode !== 'acp' || old) throw new Error('远程桌面端仅支持新建 Antigravity ACP 会话');
        if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据存储不可用');
        const dir = join(this.store.root, 'terminal-state', key);
        mkdirSync(dir, { recursive:true });
        await writeFile(join(dir, 'remote-key.bin'), safeStorage.encryptString(JSON.stringify(remote)), {flag:'wx',mode:0o600});
      }
      // A fresh project tab opens its adapter from the workspace after the tab is visible.
      if (mode === 'acp' && !old && (!openProjectId || sessionId || remote)) {
        if (sessionId) this.openingSessions.set(sessionId, key);
        if (!remote) await this.requireAcp(p.engine);
        const pending = { ...p, remoteEndpoint:remote?.endpoint, sessionId, id: key, mode, workspace, createdAt: Date.now(), updatedAt: Date.now() };
        const opened = await this.connectAcp(pending);
        if (p.engine === 'antigravity') sessionId = opened.sessionId;
      }
      const updated = this.store.mutate((s) => {
        const project = projectId ? s.terminalProjects.find(p => p.id === projectId) : terminalProjectFor(s, workspace);
        if (!project || this.deletingProjects.has(project.id)) throw new Error('项目已删除或正在删除');
        const siblings = s.terminals.filter(t => t.projectId === project.id);
        let name = p.name;
        if (openProjectId) {
          let number = 1;
          const prefix = workEngines[p.engine].name + ' ';
          while (siblings.some(t => t.name === prefix + number)) number++;
          name = prefix + number;
        }
        const record: TerminalRecord = {
          ...old,
          ...p,
          ...(remote ? {remoteEndpoint:remote.endpoint} : {}),
          id: key, mode, name, projectId: project.id,
          listOrder: old?.listOrder ?? Math.max(-1, ...siblings.map(t => t.listOrder ?? -1)) + 1,
          workspace,
          extraArgs,
          sessionId,
          createdAt: old?.createdAt ?? Date.now(),
          updatedAt: Date.now(),
        };
        delete record.startupCommand;
        delete record.legacyCommandNeedsReview;
        if (old) s.terminals[s.terminals.findIndex((t) => t.id === old.id)] = record;
        else s.terminals.push(record);
        if (openProjectId) {
          const tabs = s.settings.terminalTabs ??= { ids: [] };
          tabs.ids.push(key);
          tabs.selected = key;
        }
        return record;
      });
      if (old && old.sessionId?.toLowerCase() !== sessionId) this.live.delete(key);
      return updated;
    } catch (error) {
      if (!old) {
        await this.closeAcp(key);
        await this.removeSessionIndex(key);
      }
      throw error;
    } finally {
      if (sessionId && this.openingSessions.get(sessionId) === key) this.openingSessions.delete(sessionId);
    }
  }
  private async dispatch(method: string, raw: unknown, onReply?: (text: string) => void): Promise<unknown> {
    if (method === 'terminal.stop' || method === 'terminal.restart') {
      const id = this.record(raw).id;
      this.pendingModes.delete(id);
      this.processErrors.delete(id);
    }
    switch (method) {
      case 'terminal.acp.open': {
        const record = this.record(raw);
        if (record.mode !== 'acp') throw new Error('会话已切换到终端');
        if (!record.remoteEndpoint && !this.acp.get(record.id)?.state.connected) await this.requireAcp(record.engine);
        const { state } = await this.connectAcp(record);
        this.emit('changed');
        return state;
      }
      case 'terminal.acp.state': {
        const record = this.record(raw);
        const session = this.acp.get(record.id);
        if (session?.state.connected || !record.remoteEndpoint) return session?.state;
        const path = join(this.store.root,'terminal-state',record.id,'history.sqlite');
        if (!existsSync(path)) return session?.state;
        const history = new RemoteAcpHistory(path);
        try { return history.snapshot(); } finally { history.close(); }
      }
      case 'terminal.acp.image': {
        const { id, imageId } = z.object({ id: ID, imageId: ID }).parse(raw);
        const record = this.record(id);
        const session = this.acp.get(record.id);
        if (session?.state.connected || !record.remoteEndpoint) return session?.image(imageId);
        const path = join(this.store.root,'terminal-state',record.id,'history.sqlite');
        if (!existsSync(path)) return;
        const history = new RemoteAcpHistory(path);
        try { return history.image(imageId); } finally { history.close(); }
      }
      case 'terminal.acp.send': {
        const { id, text, attachments } = z.object({ id: ID, text: z.string().trim().max(128000), attachments: z.array(ID).max(10).default([]) }).parse(raw);
        if (!text && !attachments.length) throw new Error('请输入指令或添加文件');
        const files = attachments.map(key => {
          const file = this.store.state.attachments.find(f => f.id === key);
          if (!file) throw new Error('附件已不存在，请重新添加');
          return file;
        });
        const session = this.acp.get(id);
        if (!session?.state.connected) throw new Error('ACP 尚未就绪');
        if (session.sessionId) this.saveSession(id, session.sessionId);
        await session.send(text, files, onReply);
        this.moveSession(id, 'first');
        return true;
      }
      case 'terminal.acp.configure': {
        const p = z.object({id: ID, configId: ID, value: z.string().min(1).max(1024)}).parse(raw);
        const session = this.acp.get(p.id);
        if (!session?.state.connected || session.state.working || session.state.queued.length)
          throw new Error('请在当前执行结束后切换配置');
        const option = session.state.options?.find(o => o.id === p.configId);
        const kinds = { model: 'model', reasoning_effort: 'effort' } as const;
        const kind = option?.kind ?? (Object.hasOwn(kinds, p.configId) ? kinds[p.configId as keyof typeof kinds] : undefined);
        if (!kind) throw new Error('适配器未提供此选项');
        const record = this.record(p.id);
        const protocol = workEngines[record.engine].protocol;
        if (protocol === 'native') {
          if (!option?.choices.some(choice => choice.value === p.value))
            throw new Error('请选择当前会话提供的模型或思考等级');
          if (!await session.tryConfigure(option.id, p.value)) throw new Error('Antigravity CLI 未接受此选项');
          this.store.mutate(s => {
            const entry = s.terminals.find(t => t.id === record.id)!;
            if (kind === 'model') {
              entry.acpModel = p.value;
              delete entry.acpReasoningEffort;
            } else entry.acpReasoningEffort = p.value;
          });
          return session.state;
        }
        const claude = protocol === 'Messages';
        if (kind === 'model' && claude && !this.store.state.provider.yxCatalog?.messagesModels?.some(m => m.id === p.value))
          throw new Error('请选择模型库中支持 Messages 的模型');
        if (kind === 'model' && !claude && unsupportedModel(this.store.state.provider, p.value))
          throw new Error('这个模型不支持 Responses');
        if (kind === 'effort' && claude && !option?.choices.some(choice => choice.value === p.value))
          throw new Error('当前模型不支持此思考等级');
        const setting = kind === 'model'
          ? { acpModel: p.value }
          : { acpReasoningEffort: claude ? p.value : z.enum(reasoningEfforts).parse(p.value) };
        // "default" clears the launch override. Send other values by ID even when they aren't listed.
        const resetEffort = !claude && kind === 'effort' && p.value === 'default';
        const applied = !resetEffort && option && await session.tryConfigure(option.id, p.value);
        if (claude && kind === 'effort' && !applied) throw new Error('适配器未接受此思考等级');
        // Claude advertises model-dependent effort levels again after each model change.
        if (claude && kind === 'model') Object.assign(setting, { acpReasoningEffort: undefined });
        const desiredEffort = !claude && record.acpReasoningEffort;
        const effortChanged = kind === 'model' && desiredEffort && desiredEffort !== 'default'
          && session.state.options?.find(o => o.kind === 'effort')?.value !== desiredEffort;
        if (!applied || effortChanged) {
          await this.closeAcp(record.id);
          try {
            await this.connectAcp({ ...record, ...setting });
          } catch (error) {
            await this.closeAcp(record.id);
            await this.connectAcp(record);
            throw error;
          }
        }
        this.store.mutate(s => Object.assign(s.terminals.find(t => t.id === record.id)!, setting));
        return this.acp.get(record.id)!.state;
      }
      case 'terminal.session.order': {
        const p = z.object({ id: ID, position: z.enum(['first', 'last', 'pin']) }).parse(raw);
        this.moveSession(p.id, p.position);
        return true;
      }
      case 'terminal.session.rename': {
        const p = z.object({id: ID, name: z.string().trim().min(1).max(80)}).parse(raw);
        this.record(p.id);
        this.store.mutate(s => { s.terminals.find(t => t.id === p.id)!.name = p.name; });
        return true;
      }
      case 'terminal.acp.sendQueuedNow': {
        const { id, promptId } = z.object({ id: ID, promptId: ID }).parse(raw);
        const record = this.record(id);
        const session = this.acp.get(id);
        if (!session) throw new Error('请先连接 ACP');
        const queuePaused = session.state.queuePaused;
        if (await session.sendQueuedNow(promptId) === 'reconnect') {
          // A stuck adapter can still emit old turn events. Close it before retrying on the same session.
          await session.close();
          await this.connectAcp(record, { promptId, queuePaused });
        }
        return true;
      }
      case 'terminal.acp.resumeQueue': {
        const session = this.acp.get(this.record(raw).id);
        if (!session) throw new Error('请先连接 ACP');
        session.resumeQueue();
        return true;
      }
      case 'terminal.acp.clearQueue': this.acp.get(this.record(raw).id)?.clearQueue(); return true;
      case 'terminal.acp.stopTurns': {
        const session = this.acp.get(this.record(raw).id);
        if (!session?.state.connected) throw new Error('请先连接 ACP');
        session.clearQueue();
        await session.cancel();
        return true;
      }
      case 'terminal.acp.cancel': await this.acp.get(this.record(raw).id)?.cancel(); return true;
      case 'terminal.switch': {
        const p = z.object({ id: ID, mode: z.enum(['acp','terminal']) }).strict().parse(raw);
        let record = this.record(p.id);
        if (record.remoteEndpoint) throw new Error('远程 ACP 会话仅支持远程桌面端');
        if (!workEngines[record.engine].switchModes) throw new Error('此工具的终端和桌面端需要分别新建会话');
        this.processErrors.delete(p.id);
        this.pendingModes.delete(p.id);
        if ((record.mode ?? 'terminal') === p.mode) {
          this.emit('changed');
          return record;
        }
        if (this.turnActive(p.id)) {
          this.pendingModes.set(p.id, p.mode);
          this.emit('changed');
          return record;
        }
        if (p.mode === 'acp') {
          await this.requireAcp(record.engine);
          const live = this.live.get(record.id);
          if (live) {
            const activeId = this.captureSession(record, live);
            if (live.error) throw new Error(live.error);
            if (this.turnActive(p.id)) {
              this.pendingModes.set(p.id, p.mode);
              this.emit('changed');
              return record;
            }
            if (!activeId && (live.submitted || (record.sessionId && live.session.prefix))) {
              if (record.engine !== 'codex')
                throw new Error(workEngines[record.engine].name + ' 尚未保存当前终端的会话记录，请等待本轮结束后再切换。');
              throw new Error('尚未取得当前 Codex 会话编号。请在终端输入 /exit，看到恢复编号后再切换。');
            }
            this.stop(p.id);
            await live.exited;
            record = this.record(p.id);
          }
          try {
            await this.connectAcp(record);
          } catch (error) {
            if (live) await this.start(record, 100, 30).catch(() => {});
            throw error;
          }
        } else {
          const env = await this.tools.inspect(true);
          const tool = workEngines[record.engine];
          if (!env[tool.cliPath] || !env.powershell) throw new Error('请先安装 ' + tool.name + ' CLI 并重新检测');
          await this.closeAcp(p.id);
          try { await this.start(record, 100, 30); }
          catch (error) {
            await this.connectAcp(record).catch(() => {});
            throw error;
          }
        }
        return this.store.mutate(s => {
          const entry = s.terminals.find(t => t.id === p.id)!;
          entry.mode = p.mode;
          entry.updatedAt = Date.now();
          return entry;
        });
      }
      case 'terminal.config.list': {
        const record = this.record(raw);
        if (record.engine !== 'codex') throw new Error('仅支持 Codex 配置');
        return this.config.list();
      }
      case 'terminal.config.read': {
        const p = z
          .object({ id: ID, name: z.enum(['config.toml', 'auth.json']) })
          .strict()
          .parse(raw);
        if (this.record(p.id).engine !== 'codex') throw new Error('仅支持 Codex 配置');
        return this.config.read(p.name);
      }
      case 'terminal.config.save': {
        const p = z
          .object({
            id: ID,
            name: z.enum(['config.toml', 'auth.json']),
            content: z.string().max(1024 * 1024),
            revision: z.string().min(1).max(64),
            create: z.boolean().default(false),
          })
          .strict()
          .parse(raw);
        if (this.record(p.id).engine !== 'codex') throw new Error('仅支持 Codex 配置');
        return this.config.save(p.name, p.content, p.revision, p.create);
      }
      case 'terminal.restart': {
        const record = this.record(raw);
        if (this.starting.has(record.id)) throw new Error('终端正在启动，请稍后重试');
        if (record.mode === 'acp') {
          if (!record.remoteEndpoint) await this.requireAcp(record.engine);
          await this.closeAcp(record.id);
          return (await this.connectAcp(record)).state;
        }
        const process = this.live.get(record.id);
        const cols = process?.pty.cols ?? 100;
        const rows = process?.pty.rows ?? 30;
        this.stop(record.id);
        if (record.engine !== 'codex' && process) await process.exited;
        return this.start(this.record(record.id), cols, rows);
      }
      case 'terminal.project.create': {
        const p = z.object({ name: z.string().trim().min(1).max(80), workspace: z.string().max(4000) }).parse(raw);
        const workspace = directory(p.workspace);
        return this.store.mutate(s => terminalProjectFor(s, workspace, p.name));
      }
      case 'terminal.project.rename': {
        const { id, name } = z.object({ id: ID, name: z.string().trim().min(1).max(80) }).strict().parse(raw);
        return this.store.mutate(s => {
          const project = s.terminalProjects.find(p => p.id === id);
          if (!project || this.deletingProjects.has(id)) throw new Error('项目已删除或正在删除');
          project.name = name;
          return project;
        });
      }
      case 'terminal.project.delete': {
        const id = ID.parse(raw);
        if (!this.store.state.terminalProjects.some(p => p.id === id)) throw new Error('项目不存在');
        if (this.deletingProjects.has(id)) throw new Error('项目正在删除');
        this.deletingProjects.add(id);
        try {
          const sessions = () => this.store.state.terminals.filter(t => t.projectId === id);
          await Promise.allSettled(sessions().map(t => this.transitions.get(t.id)));
          for (const record of sessions()) await this.removeSessionStorage(record);
          this.store.mutate(s => {
            const tabs = s.settings.terminalTabs;
            if (tabs) for (const t of s.terminals) if (t.projectId === id) closeTab(tabs, t.id);
            s.terminals = s.terminals.filter(t => t.projectId !== id);
            s.terminalProjects = s.terminalProjects.filter(p => p.id !== id);
          });
          return true;
        } finally {
          this.deletingProjects.delete(id);
        }
      }
      case 'terminal.project.reorder': {
        const { id, targetId } = z.object({ id: ID, targetId: ID }).parse(raw);
        this.store.mutate(s => moveListEntry(s.terminalProjects.slice().sort(compareListOrder), id, targetId));
        return true;
      }
      case 'terminal.tabs.close': {
        const { ids, select } = z.object({ ids: z.array(ID), select: ID.optional() }).parse(raw);
        const closed = new Set(ids);
        this.store.mutate(s => {
          const tabs = s.settings.terminalTabs;
          if (!tabs) return;
          const previous = tabs.ids.indexOf(tabs.selected ?? '');
          tabs.ids = tabs.ids.filter(id => !closed.has(id));
          if (select && tabs.ids.includes(select)) tabs.selected = select;
          else if (tabs.selected && closed.has(tabs.selected))
            tabs.selected = tabs.ids[Math.min(previous, tabs.ids.length - 1)];
        });
        return true;
      }
      case 'terminal.tab': {
        const p = z.object({ action: z.enum(['open','close','move']), id: ID, targetId: ID.optional() }).parse(raw);
        this.record(p.id);
        this.store.mutate(s => {
          const tabs = s.settings.terminalTabs ??= { ids: [] };
          if (p.action === 'open') {
            if (!tabs.ids.includes(p.id)) tabs.ids.push(p.id);
            tabs.selected = p.id;
          } else if (p.action === 'close') {
            closeTab(tabs, p.id);
          } else {
            const items = tabs.ids.map(id => ({ id }));
            moveListEntry(items, p.id, p.targetId ?? '');
            tabs.ids = items.sort(compareListOrder).map(item => item.id);
          }
        });
        return true;
      }
      case 'terminal.session.create': {
        const p = z.object({ projectId: ID, engine: z.enum(engineIds).default('codex'), mode: z.enum(['terminal','acp']), sessionId: z.string().trim().regex(UUID, '会话 ID 格式无效，请填写会话的 UUID').optional(),
          remote:z.object({endpoint:z.string().trim().max(4000).transform(remoteEndpoint),apiKey:z.string().trim().min(1).max(4000)}).optional() }).parse(raw);
        const project = this.store.state.terminalProjects.find(project => project.id === p.projectId);
        if (!project) throw new Error('项目不存在');
        return this.saveRecord({ name: workEngines[p.engine].name, engine: p.engine, mode: p.mode, sessionId: p.sessionId, workspace: project.workspace }, project.id, p.remote);
      }
      case 'terminal.reorder': {
        const { id, targetId } = z.object({ id: ID, targetId: ID }).strict().parse(raw);
        const { projectId, pinned } = this.record(id);
        this.store.mutate(state => moveListEntry(state.terminals.filter(t => t.projectId === projectId && !!t.pinned === !!pinned).sort(compareListOrder), id, targetId));
        return true;
      }
      case 'terminal.save': return this.saveRecord(raw);
      case 'terminal.open': {
        const p = z
          .object({
            id: ID,
            cols: z.number().int().min(20).max(500).default(100),
            rows: z.number().int().min(5).max(200).default(30),
          })
          .strict()
          .parse(raw);
        const record = this.record(p.id);
        if (record.mode === 'acp') throw new Error('会话已切换到桌面端');
        return this.start(record, p.cols, p.rows);
      }
      case 'terminal.buffer':
        return this.buffer(this.record(raw).id);
      case 'terminal.write': {
        const p = z
          .object({ id: ID, data: z.string().max(100000) })
          .strict()
          .parse(raw);
        this.record(p.id);
        const live = this.live.get(p.id);
        if (live?.status !== 'running') throw new Error('终端尚未启动或已停止');
        if (this.transitions.has(p.id)) throw new Error('会话正在切换');
        if (/[\r\n]/.test(p.data)) live.submitted = true;
        live.pty.write(p.data);
        return true;
      }
      case 'terminal.resize': {
        const p = z
          .object({ id: ID, cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) })
          .strict()
          .parse(raw);
        const live = this.live.get(this.record(p.id).id);
        if (live?.status === 'running') live.pty.resize(p.cols, p.rows);
        return true;
      }
      case 'terminal.stop':
        await this.closeAcp(this.record(raw).id);
        this.stop(this.record(raw).id);
        return true;
      case 'terminal.delete': {
        const record = this.record(raw);
        await this.removeSessionStorage(record);
        this.store.mutate((s) => {
          s.terminals = s.terminals.filter((t) => t.id !== record.id);
          if (s.settings.terminalTabs) closeTab(s.settings.terminalTabs, record.id);
        });
        return true;
      }
      case 'terminal.paths': {
        const paths = z
          .array(
            z
              .string()
              .min(1)
              .max(4000)
              .refine((p) => !/[\x00-\x1f\x7f]/.test(p)),
          )
          .min(1)
          .max(50)
          .parse(raw);
        if (paths.some((p) => !isAbsolute(p) || !existsSync(p)))
          throw new Error('拖入的文件或文件夹已不存在');
        return paths.map(psQuote).join(' ') + ' ';
      }
      case 'terminal.search': {
        const { id, query } = z.object({ id: ID, query: z.string().trim().min(1).max(255) }).parse(raw);
        const root = directory(this.record(id).workspace);
        const needle = query.toLowerCase();
        const pending = [root];
        const entries: TreeEntry[] = [];
        let visited = 0;
        while (pending.length && visited++ < 5000) {
          const path = pending.shift()!;
          const children = await readdir(path, {withFileTypes:true}).catch(error => {
            if (path === root) throw error;
            return [];
          });
          for (const item of children) {
            const directory = item.isDirectory(), full = join(path, item.name);
            if (directory && ['.git', 'node_modules'].includes(item.name)) continue;
            if (directory && !item.isSymbolicLink()) pending.push(full);
            if (!item.name.toLowerCase().includes(needle)) continue;
            entries.push({ path: full, name: item.name, directory, link: item.isSymbolicLink() });
            if (entries.length >= 200) return { entries, truncated:true };
          }
        }
        return { entries, truncated: !!pending.length };
      }
      case 'terminal.file.preview':
      case 'terminal.file.save': {
        const { id, path } = z.object({ id: ID, path: z.string().min(1).max(4000) }).parse(raw);
        const root = directory(this.record(id).workspace);
        if (method === 'terminal.file.preview') return previewWorkspaceFile(root, path);
        const { content, revision } = z.object({
          content: z.string().max(1024 * 1024),
          revision: z.string().regex(/^[a-f0-9]{64}$/),
        }).parse(raw);
        return saveWorkspaceFile(root, path, content, revision);
      }
      case 'terminal.tree': {
        const p = z
          .object({ id: ID, path: z.string().max(4000).optional() })
          .strict()
          .parse(raw);
        const root = directory(this.record(p.id).workspace);
        const path = directory(p.path ?? root);
        const rel = relative(root, path);
        if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('文件树只能浏览此终端的工作区');
        const entries = readdirSync(path, { withFileTypes: true }).sort(
          (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
        );
        return {
          entries: entries.slice(0, 2000).map(
            (e) =>
              ({
                name: e.name,
                path: join(path, e.name),
                directory: e.isDirectory(),
                link: e.isSymbolicLink(),
              }) satisfies TreeEntry,
          ),
          truncated: entries.length > 2000,
        };
      }
      case 'terminal.reveal': {
        const p = z
          .object({ id: ID, path: z.string().min(1).max(4000).optional() })
          .strict()
          .parse(raw);
        const root = directory(this.record(p.id).workspace);
        const path = resolve(p.path ?? root);
        const within = (candidate: string) => {
          const rel = relative(root, candidate);
          return (
            rel !== '..' &&
            !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) &&
            !isAbsolute(rel)
          );
        };
        if (!within(path)) throw new Error('只能定位此终端工作区内的文件');
        if (!existsSync(path)) throw new Error('文件或文件夹已不存在，请刷新文件树');
        // Reveal a symlink itself, but reject paths reached through an external parent junction.
        if (path !== root && !within(realpathSync(dirname(path))))
          throw new Error('文件路径已指向工作区外部');
        const { shell } = await import('electron');
        if (path === root) {
          const error = await shell.openPath(root);
          if (error) throw new Error(error);
        } else shell.showItemInFolder(path);
        return true;
      }
    }
    throw new Error('未知终端操作');
  }
}
