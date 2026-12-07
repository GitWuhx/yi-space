import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { basename, join, normalize } from 'node:path';
import { EventEmitter } from 'node:events';
import { syncScheduleHistory } from './schedules';
import { migrateTerminalCommand } from '../shared/terminal-command';
import { randomUUID } from 'node:crypto';
import { builtinPlugins } from '../shared/plugins';
import type { AppState, Conversation, Message, Task } from '../shared/types';
import { liveStatuses } from '../shared/types';
import { reconcileTaskStates } from './task-state';
import { databasePath } from './data-paths';
import { defaultUserProfile } from '../shared/profile';
import { BUILTIN_DEFAULT_MODEL, BUILTIN_PROVIDER_BASE, BUILTIN_PROVIDER_NAME } from '../shared/provider';
import { repairModelReadiness } from './model-readiness';
import { DEFAULT_REASONING_EFFORT, reasoningEfforts } from '../shared/reasoning';
import { normalizeUpdateSource } from '../shared/update-source';
export const id = () => randomUUID();
const tables = [
  'agents',
  'conversations',
  'attachments',
  'messages',
  'deliveries',
  'tasks',
  'runs',
  'traces',
  'interactions',
  'memories',
  'mappings',
  'queues',
  'handoffs',
  'terminalProjects',
  'terminals',
  'repositories',
  'schedules',
  'plugins',
] as const;
export function emptyState(root: string): AppState {
  return {
    plugins: [],
    provider: {
      name: BUILTIN_PROVIDER_NAME,
      baseUrl: BUILTIN_PROVIDER_BASE,
      protocol: 'responses',
      models: [BUILTIN_DEFAULT_MODEL],
      defaultModel: BUILTIN_DEFAULT_MODEL,
      revision: 1,
      verified: {},
      hasKey: false,
    },
    settings: {
      updateSource: 'default',
      onboarded: false,
      workspaceRoot: join(root, 'workspaces'),
      concurrency: 3,
      theme: 'dark',
      fontSize: 15,
      terminalFontSize: 16,
      userProfile: { ...defaultUserProfile },
    },
    agents: [],
    conversations: [],
    attachments: [],
    messages: [],
    deliveries: [],
    tasks: [],
    runs: [],
    traces: [],
    interactions: [],
    memories: [],
    mappings: [],
    queues: [],
    handoffs: [],
    terminalProjects: [],
    terminals: [],
    repositories: [],
    schedules: [],
  };
}
export function terminalProjectFor(state: AppState, workspace: string, name?: string) {
  const key = (path: string) => normalize(path).replace(/[\\/]+$/, '').toLowerCase();
  const existing = state.terminalProjects.find(p => key(p.workspace) === key(workspace));
  if (existing) {
    if (name) throw new Error('此工作目录已有项目「' + existing.name + '」');
    return existing;
  }
  const project = { id: id(), workspace, name: name ?? (basename(workspace) || workspace), listOrder: state.terminalProjects.length };
  state.terminalProjects.push(project);
  return project;
}

export class Store extends EventEmitter {
  private db: DatabaseSync;
  private current: AppState;
  private databaseFile: string;
  constructor(readonly root: string) {
    super();
    for (const dir of ['config', 'attachments', 'memories', 'logs', 'workspaces', 'runtime', 'backups'])
      mkdirSync(join(root, dir), { recursive: true });
    const path = databasePath(root);
    this.databaseFile = path;
    const existed = existsSync(path);
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
    const version = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (version > 3) {
      this.db.close();
      throw new Error('数据库来自较新版本，不能降级打开。请安装新版本；数据未修改。');
    }
    if (version < 3) {
      if (existed) {
        this.db.exec('PRAGMA wal_checkpoint(FULL)');
        copyFileSync(path, join(root, 'backups', `pre-migration-${Date.now()}.sqlite`));
      }
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec(
          'CREATE TABLE IF NOT EXISTS metadata (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)));',
        );
        for (const name of tables)
          this.db.exec(
            `CREATE TABLE IF NOT EXISTS ${name} (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)));`,
          );
        this.db.exec(
          "CREATE INDEX IF NOT EXISTS messages_conversation_seq ON messages(json_extract(data,'$.conversationId'), json_extract(data,'$.seq')); CREATE INDEX IF NOT EXISTS deliveries_state ON deliveries(json_extract(data,'$.state')); PRAGMA user_version=3; COMMIT;",
        );
      } catch (e) {
        this.db.exec('ROLLBACK');
        this.db.close();
        throw new Error(`数据库迁移失败，备份位于 ${join(root, 'backups')}：${e}`);
      }
    }
    this.current = emptyState(root);
    this.db.exec('CREATE TABLE IF NOT EXISTS terminalProjects (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)))');
    this.db.exec('CREATE TABLE IF NOT EXISTS plugins (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)))');
    for (const name of tables)
      (this.current[name] as unknown[]) = this.db
        .prepare(`SELECT data FROM ${name}`)
        .all()
        .map((r) => JSON.parse(r.data as string));
    for (const name of ['provider', 'settings'] as const) {
      const row = this.db.prepare('SELECT data FROM metadata WHERE id=?').get(name);
      if (row) (this.current[name] as unknown) = { ...this.current[name], ...JSON.parse(row.data as string) };
    }
    this.mutate((s) => {
      for (const plugin of builtinPlugins()) if (!s.plugins.some(p => p.id === plugin.id)) s.plugins.push(plugin);
      for (const terminal of s.terminals) {
        migrateTerminalCommand(terminal);
        terminal.projectId = terminalProjectFor(s, terminal.workspace).id;
      }
      // Only fixed official routes are allowed; old editable URLs are discarded.
      const legacySettings = s.settings as typeof s.settings & { updateUrl?: unknown; autoUpdate?: unknown };
      delete legacySettings.updateUrl;
      delete legacySettings.autoUpdate;
      s.settings.updateSource = normalizeUpdateSource(s.settings.updateSource);
      if (s.provider.name === BUILTIN_PROVIDER_NAME && !s.provider.defaultModel.trim()) {
        s.provider.defaultModel = BUILTIN_DEFAULT_MODEL;
        s.provider.models = [...new Set([BUILTIN_DEFAULT_MODEL, ...s.provider.models])];
        for (const agent of s.agents)
          if (agent.presetId && !agent.model && agent.modelPending) {
            agent.model = BUILTIN_DEFAULT_MODEL;
            agent.modelPending = false;
            agent.revision++;
          }
      }
      for (const agent of s.agents) {
        if (!agent.reasoningEffort || !reasoningEfforts.includes(agent.reasoningEffort))
          agent.reasoningEffort = DEFAULT_REASONING_EFFORT;
        if (agent.permissionMode !== 'full') {
          agent.permissionMode = 'full';
          agent.revision++;
        }
      }
      for (const conversation of s.conversations) delete conversation.commandGrants;
      const recoveredModelQueues = repairModelReadiness(s);
      for (const task of s.tasks)
        if (task.collaboration) {
          task.collaboration.grants = [];
          task.collaboration.confirmed = true;
        }
      for (const run of s.runs)
        if (liveStatuses.includes(run.status)) {
          run.status = 'interrupted';
          run.error = '应用曾异常退出；没有自动重放操作';
          run.updatedAt = Date.now();
          pauseQueue(s, run.conversationId, run.agentId, '恢复后等待用户处理');
        }
      for (const d of s.deliveries) {
        if (d.state === 'sending') {
          d.state = 'uncertain';
          d.error = '崩溃前未收到投递确认';
        }
        if (
          ['queued', 'uncertain', 'failed'].includes(d.state) &&
          !recoveredModelQueues.has(queueId(d.conversationId, d.agentId))
        )
          pauseQueue(s, d.conversationId, d.agentId, '恢复后待处理');
      }
      for (const task of s.tasks)
        if (
          ['running', 'planning', 'waiting_user', 'awaiting_confirmation', 'pending'].includes(task.status) &&
          !s.deliveries.some(
            (d) => d.taskId === task.id && recoveredModelQueues.has(queueId(d.conversationId, d.agentId)),
          )
        )
          task.status = 'interrupted';
      for (const interaction of s.interactions)
        if (interaction.state === 'pending') interaction.state = 'expired';
      pruneIdleQueues(s);
      reconcileTaskStates(s);
    });
  }
  get state(): Readonly<AppState> {
    return this.current;
  }
  recordContextEstimate(runId: string, used: number, window?: number) {
    const index = this.current.runs.findIndex((run) => run.id === runId);
    const run = this.current.runs[index];
    if (!run || (run.contextEstimate?.used === used && run.contextEstimate.window === window)) return;
    const updated = { ...run, contextEstimate: { used, window, at: Date.now() } };
    try {
      this.db.prepare('UPDATE runs SET data=? WHERE id=?').run(JSON.stringify(updated), runId);
    } catch {
      // A missing display sample must never interrupt a running agent.
      return;
    }
    const runs = this.current.runs.slice();
    runs[index] = updated;
    this.current = { ...this.current, runs };
    this.emit('changed');
  }
  // The initial item and its lifecycle changes use mutate(). Subsequent chunks
  // only change its text and timestamps; do not serialize unrelated history.
  appendRunOutput(runId: string, itemId: string, kind: 'text' | 'thinking' | 'tool', delta: string): boolean {
    const s = this.current;
    const runIndex = s.runs.findIndex((run) => run.id === runId);
    const run = s.runs[runIndex];
    if (!run || !liveStatuses.includes(run.status)) return true;
    const outputStatus =
      kind === 'tool' || run.activeTools.length ? 'working' : kind === 'text' ? 'streaming' : 'thinking';
    if (run.status !== outputStatus && run.status !== 'waiting_user' && run.status !== 'stopping')
      return false;
    const now = Date.now();
    const table = kind === 'text' ? 'messages' : 'traces';
    const index =
      kind === 'text'
        ? s.messages.findIndex((m) => m.runId === runId && m.runtimeItemId === itemId)
        : s.traces.findIndex((t) => t.runId === runId && t.itemId === itemId);
    if (index < 0) return false;
    const next = { ...s, runs: s.runs.slice() };
    next.runs[runIndex] = { ...run, updatedAt: now };
    if (kind === 'text') {
      next.messages = s.messages.slice();
      const message = s.messages[index];
      next.messages[index] = { ...message, text: message.text + delta };
    } else {
      next.traces = s.traces.slice();
      const trace = s.traces[index];
      next.traces[index] = { ...trace, detail: (trace.detail + delta).slice(-24000), updatedAt: now };
    }
    const row = next[table][index];
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`UPDATE ${table} SET data=? WHERE id=?`).run(JSON.stringify(row), row.id);
      this.db.prepare('UPDATE runs SET data=? WHERE id=?').run(JSON.stringify(next.runs[runIndex]), runId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.current = next;
    this.emit('changed');
    return true;
  }
  mutate<T>(fn: (state: AppState) => T): T {
    const next = structuredClone(this.current);
    const result = fn(next);
    syncScheduleHistory(next);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const name of tables) {
        const before = new Map(this.current[name].map((row: any) => [row.id, JSON.stringify(row)]));
        const upsert = this.db.prepare(
          `INSERT INTO ${name}(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`,
        );
        for (const row of next[name]) {
          const json = JSON.stringify(row);
          if (before.get(row.id) !== json) upsert.run(row.id, json);
          before.delete(row.id);
        }
        const remove = this.db.prepare(`DELETE FROM ${name} WHERE id=?`);
        for (const rowId of before.keys()) remove.run(rowId);
      }
      for (const name of ['provider', 'settings'] as const)
        this.db
          .prepare(
            'INSERT INTO metadata(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
          )
          .run(name, JSON.stringify(next[name]));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.current = next;
    this.emit('changed');
    return result;
  }
  backup(destination?: string) {
    const path = destination ?? join(this.root, 'backups', `yispace-${Date.now()}.sqlite`);
    this.db.exec('PRAGMA wal_checkpoint(FULL)');
    copyFileSync(this.databaseFile, path);
    return path;
  }
  close() {
    this.db.close();
  }
}
export const queueId = (conversationId: string, agentId: string) => `${conversationId}:${agentId}`;
export function pauseQueue(s: AppState, conversationId: string, agentId: string, reason: string) {
  const key = queueId(conversationId, agentId);
  let q = s.queues.find((x) => x.id === key);
  if (!q) {
    q = { id: key, paused: true };
    s.queues.push(q);
  }
  q.paused = true;
  q.reason = reason;
}
export function pruneIdleQueues(s: AppState, only?: ReadonlySet<string>) {
  const busy = new Set([
    ...s.deliveries
      .filter((d) => ['queued', 'failed', 'uncertain', 'sending'].includes(d.state))
      .map((d) => queueId(d.conversationId, d.agentId)),
    ...s.runs.filter((r) => liveStatuses.includes(r.status)).map((r) => queueId(r.conversationId, r.agentId)),
  ]);
  s.queues = s.queues.filter((q) => (only && !only.has(q.id)) || busy.has(q.id));
}
export function addMessage(s: AppState, data: Omit<Message, 'id' | 'seq' | 'createdAt'>): Message {
  const conversation = s.conversations.find((x) => x.id === data.conversationId);
  if (!conversation) throw new Error('会话不存在');
  const seq =
    Math.max(0, ...s.messages.filter((x) => x.conversationId === data.conversationId).map((x) => x.seq)) + 1;
  const message = { ...data, id: id(), seq, createdAt: Date.now() };
  s.messages.push(message);
  conversation.updatedAt = Date.now();
  return message;
}
export function systemMessage(
  s: AppState,
  conversationId: string,
  text: string,
  kind: 'system' | 'pat' = 'system',
) {
  return addMessage(s, {
    conversationId,
    sender: 'system',
    senderId: 'system',
    senderName: 'YiSpace',
    avatar: '',
    text,
    kind,
    attachments: [],
    mentions: [],
  });
}
export function newTask(
  s: AppState,
  conversation: Conversation,
  source: Message,
  agentId: string,
  parent?: Task,
): Task {
  const taskId = id();
  const task: Task = {
    id: taskId,
    conversationId: conversation.id,
    sourceMessageId: source.id,
    agentId,
    goal: source.text,
    status: 'pending',
    plan: [],
    changes: [],
    parentId: parent?.id,
    rootId: parent?.rootId ?? taskId,
    chain: parent ? [...parent.chain, agentId] : [agentId].filter(Boolean),
    artifacts: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  s.tasks.push(task);
  return task;
}
