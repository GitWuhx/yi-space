import { app, dialog, shell, clipboard, nativeImage, safeStorage } from 'electron';
import {
  mkdirSync,
  copyFileSync,
  statSync,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, extname, basename, resolve, isAbsolute, relative } from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import { z } from 'zod';
import { Store, id, systemMessage } from './store';
import { repairModelReadiness } from './model-readiness';
import { Scheduler, overlaps } from './scheduler';
import { createSchedule } from './schedules';
import { CODEX_RUNTIME_VERSION } from '../shared/client-identity';
import { Vault } from './vault';
import { Updater } from './updater';
import { YiSpaceAuthorization } from './yxai-auth';
import { YxUsageClient } from './yxai-usage';
import { normalizeBaseUrl, discoverModels, fetchYxCatalog, testProvider, ProviderError } from './provider';
import { modelChoices, unsupportedModel, usesYxCatalog, type YxCatalog } from '../shared/model-catalog';
import type { Snapshot, Agent, Attachment, Conversation } from '../shared/types';
import { liveStatuses } from '../shared/types';
import { defaultGroupName } from '../shared/conversation';
import { clipboardFiles } from './clipboard-files';
import { prepareAttachment, recentAttachments } from './attachment-context';
import { copyFolder, textTypes } from './folder-attachment';
import { LocalTools } from './local-tools';
import { TerminalManager } from './terminal-manager';
import { GitManager } from './git-manager';
import { CodexImport } from './codex-import';
import { moveListEntry } from '../shared/list-order';
import { rewindConversation } from './rewind-conversation';
import { partitionConversations } from '../shared/conversation-list';
import {
  archiveAndNewConversation,
  archiveConversation,
  deleteArchivedConversations,
  deleteConversations,
  duplicateConversation,
  markConversationRead,
  pinConversation,
} from './conversation-list';
import { ConnectionManager } from './connections/manager';
import { Plugins } from './plugins/manager';
import { QQMail } from './plugins/qq-mail';
import { TencentDocs } from './plugins/tencent-docs';
import { Diagnostics, errorContext } from './diagnostics';
import { seedPresetAgents } from './preset-agents';
import { defaultAvatar } from '../shared/presets';
import { executeConnectionCommand } from './connections/commands';
import {
  BUILTIN_DEFAULT_MODEL,
  BUILTIN_PROVIDER_BASE,
  BUILTIN_PROVIDER_NAME,
  DEFAULT_REQUEST_RETRIES,
  MAX_REQUEST_RETRIES,
} from '../shared/provider';
import { DEFAULT_REASONING_EFFORT, reasoningEfforts } from '../shared/reasoning';
import { messageLinkTarget } from '../shared/message-link';
import { updateSources } from '../shared/update-source';
import { releasePage } from './release-source';
const ID = z.string().min(1).max(150);
const contextLimitSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable();
function updateModelContextLimits(
  current: Record<string, number> | undefined,
  model: string,
  limit?: number | null,
) {
  if (!model || limit === undefined) return current;
  if (limit !== null) return { ...current, [model]: limit };
  const limits = { ...current };
  delete limits[model];
  return limits;
}
const agentSchema = z
  .object({
    id: ID.optional(),
    name: z.string().trim().min(1).max(60),
    avatar: z.string().max(200000).default(defaultAvatar),
    description: z.string().max(500).default(''),
    personality: z.string().max(16000).default(''),
    model: z.string().trim().max(200).default(''),
    reasoningEffort: z.enum(reasoningEfforts).optional(),
    contextLimit: contextLimitSchema.optional(),
    workspace: z.string().max(2000).default(''),
    memoryEnabled: z.boolean().default(true),
    // Accept legacy clients, but every contact now runs with full access.
    permissionMode: z
      .enum(['approval', 'readonly', 'full'])
      .optional()
      .transform(() => 'full' as const),
  })
  .strict();
const providerSchema = z
  .object({
    requestRetries: z.number().int().min(0).max(MAX_REQUEST_RETRIES).optional(),
    name: z.string().trim().min(1).max(60),
    baseUrl: z.string().min(1).max(2000),
    apiKey: z.string().max(2000).optional(),
    defaultModel: z.string().trim().max(200),
    defaultModelContextLimit: contextLimitSchema.optional(),
    models: z.array(z.string().trim().min(1).max(200)).max(500),
    customModels: z.array(z.string().trim().min(1).max(200)).max(500).optional(),
  })
  .strict();
const imageTypes = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export class Service {
  readonly store: Store;
  readonly scheduler: Scheduler;
  readonly updater: Updater;
  readonly authorization: YiSpaceAuthorization;
  readonly tools: LocalTools;
  readonly terminals: TerminalManager;
  readonly git: GitManager;
  readonly codexImport: CodexImport;
  readonly connections: ConnectionManager;
  readonly plugins: Plugins;
  readonly logs: Diagnostics;
  private vault: Vault;
  private yxUsage?: YxUsageClient;
  private changingProvider = false;
  private loggingOut = false;
  private catalogRequest?: Promise<YxCatalog>;
  private catalogFetchedAt = 0;
  constructor(
    readonly root: string,
    executable: string,
  ) {
    this.store = new Store(root);
    seedPresetAgents(this.store);
    this.tools = new LocalTools();
    this.terminals = new TerminalManager(this.store, this.tools, executable);
    this.git = new GitManager(this.store, this.tools);
    this.vault = new Vault(root);
    if (this.store.state.settings.signedOut) this.vault.clear();
    this.logs = new Diagnostics(join(root, 'logs'), this.store.state.settings.logsDirectory, () => {
      try {
        return [this.vault.get()];
      } catch {
        return [];
      }
    });
    const mail = new QQMail(() => this.vault.getMailGrant(), data => this.vault.saveMailGrant(data));
    const docs = new TencentDocs(() => this.vault.getDocsToken(), data => this.vault.saveDocsToken(data));
    this.plugins = new Plugins(this.store, mail, docs);
    const pluginsReady = this.plugins.startup();
    this.scheduler = new Scheduler(this.store, executable, () => this.vault.get(), undefined, this.plugins);
    this.codexImport = new CodexImport(this.store, executable, this.tools.env(), (c, a, s) =>
      this.scheduler.fingerprint(c, a, s),
    );
    this.connections = new ConnectionManager(this.store, {
      encrypt: (text) => {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，未保存连接信息');
        return safeStorage.encryptString(text);
      },
      decrypt: (data) => safeStorage.decryptString(data),
      acp: {
        isOpen: id => this.terminals.isOpenAcp(id),
        send: (id, text, accepting, reply) => this.terminals.call('terminal.acp.send', { id, text }, accepting, reply),
        stop: (id, accepting) => this.terminals.call('terminal.acp.stopTurns', id, accepting),
      },
      receive: async (input) => {
        await this.prepareConversationAttachments(input.conversationId);
        if (!this.connections.canReceive(input.source.connectionId, input.clientId))
          throw new Error('连接已暂停或绑定已更改');
        return this.scheduler.send(input);
      },
      command: async (input) => {
        if (
          this.loggingOut ||
          this.store.state.settings.signedOut ||
          !this.connections.canReceive(input.connectionId, input.clientId)
        )
          throw new Error('连接已暂停或绑定已更改');
        return executeConnectionCommand(this.store, this.scheduler, input.conversationId, input.command);
      },
      log: (event, details) => this.logs.write(/failed|error/.test(event) ? 'error' : 'info', event, details),
    });
    this.updater = new Updater(this.store.state.settings.updateSource);
    this.authorization = new YiSpaceAuthorization({
      open: (url) => shell.openExternal(url),
      accept: async (apiKey) => {
        await this.call('provider.save', {
          name: BUILTIN_PROVIDER_NAME,
          baseUrl: BUILTIN_PROVIDER_BASE,
          apiKey,
          defaultModel: BUILTIN_DEFAULT_MODEL,
          models: this.store.state.provider.baseUrl === BUILTIN_PROVIDER_BASE
            ? this.store.state.provider.models : [BUILTIN_DEFAULT_MODEL],
        });
        this.logs.write('info', 'account.authorized', { provider: BUILTIN_PROVIDER_NAME });
      },
    });
    this.updater.on('failed', (operation: string, error: unknown) => {
      this.logs.write('error', 'update.failed', { operation, ...errorContext(error) });
    });
    this.store.mutate((s) => {
      s.provider.hasKey = !!this.vault.get();
    });
    if (!this.store.state.settings.signedOut) {
      this.connections.start();
      if (this.store.state.provider.hasKey) void pluginsReady.then(() => {
        if (!this.store.state.settings.signedOut) this.scheduler.wake();
      });
    }
    this.logs.write('info', 'app.started', { version: app.getVersion() });
    const statuses = new Map(this.store.state.runs.map((r) => [r.id, r.status]));
    this.store.on('changed', () => {
      for (const run of this.store.state.runs) {
        if (statuses.get(run.id) === run.status) continue;
        statuses.set(run.id, run.status);
        if (['failed', 'interrupted'].includes(run.status))
          this.logs.write('error', 'run.failed', {
            runId: run.id,
            conversationId: run.conversationId,
            agentId: run.agentId,
            status: run.status,
            ...errorContext(new Error(run.error ?? run.status)),
          });
      }
    });
  }
  private async yxModels(force: boolean) {
    const cached = this.store.state.provider.yxCatalog;
    if (cached?.messagesModels && !force && Date.now() - this.catalogFetchedAt < 10 * 60_000) return cached;
    if (!this.catalogRequest) {
      this.catalogRequest = fetchYxCatalog()
        .then((catalog) => {
          const live = new Set(catalog.models.map((entry) => entry.id));
          const known = new Set([...catalog.unsupported, ...(cached?.unsupported ?? [])]);
          for (const entry of cached?.models ?? []) known.add(entry.id);
          catalog.unsupported = [...known].filter((id) => !live.has(id));
          if (JSON.stringify(catalog) !== JSON.stringify(cached)) {
            this.store.mutate((s) => {
              s.provider.yxCatalog = catalog;
            });
          }
          this.catalogFetchedAt = Date.now();
          return catalog;
        })
        .finally(() => {
          this.catalogRequest = undefined;
        });
    }
    return this.catalogRequest;
  }
  private checkModel(model: string, baseUrl = this.store.state.provider.baseUrl) {
    if (unsupportedModel({ baseUrl, yxCatalog: this.store.state.provider.yxCatalog }, model))
      throw new Error(`模型 ${model} 不支持 Responses，请选择其他模型`);
  }
  snapshot(): Snapshot {
    // Filter into new arrays. Electron already clones the result across IPC.
    const state = { ...this.store.state };
    const obsolete = new Set(state.interactions.filter((i) => i.kind !== 'questions').map((i) => i.id));
    state.interactions = state.interactions.filter((i) => !obsolete.has(i.id));
    state.messages = state.messages.filter((m) => !m.interactionId || !obsolete.has(m.interactionId));
    state.traces = state.traces.filter((t) => t.kind !== 'permission');
    return {
      ...state,
      dataRoot: this.root,
      appVersion: app.getVersion(),
      runtimeVersion: CODEX_RUNTIME_VERSION,
      update: { ...this.updater.state },
      authorization: { ...this.authorization.state },
      terminalProcesses: this.terminals.states(),
      connections: this.connections.snapshot(),
    };
  }
  async call(method: string, raw: unknown): Promise<unknown> {
    if (
      (this.loggingOut || this.store.state.settings.signedOut) &&
      ![
        'snapshot',
        'onboard.skip',
        'auth.start',
        'auth.open',
        'auth.cancel',
        'provider.save',
        'provider.models',
        'provider.test',
        'provider.logout',
        'link.open',
        'logs.list',
        'logs.open',
        'logs.location',
        'update.check',
        'update.source',
        'update.page',
        'update.download',
        'update.install',
      ].includes(method)
    )
      throw new Error('已退出登录，请配置或跳过登录后进入');
    if (method === 'plugin.import') {
      const pick = await dialog.showOpenDialog({title:'导入技能文件夹',properties:['openDirectory']});
      return pick.canceled ? undefined : this.plugins.importFolder(pick.filePaths[0]);
    }
    if (method.startsWith('plugin.')) return this.plugins.call(method, raw);
    if (method.startsWith('connection.')) return this.connections.call(method, raw);
    if (method.startsWith('terminal.')) {
      const result = await this.terminals.call(method, raw);
      if (method === 'terminal.delete' || method === 'terminal.project.delete') this.connections.repairArchivedBindings();
      return result;
    }
    if (method.startsWith('git.')) return this.git.call(method, raw);
    if (method === 'tools.inspect') return this.tools.inspect(raw === true);
    switch (method) {
      case 'schedule.create':
        return this.store.mutate(s => createSchedule(s, raw));
      case 'schedule.pause': {
        const p = z.object({ id: ID, paused: z.boolean() }).strict().parse(raw);
        return this.store.mutate(s => {
          const job = s.schedules.find(j => j.id === p.id);
          if (!job) throw new Error('定时任务不存在');
          job.paused = p.paused;
          return true;
        });
      }
      case 'schedule.delete': {
        const id = ID.parse(raw);
        return this.store.mutate(s => {
          s.schedules = s.schedules.filter(j => j.id !== id);
          return true;
        });
      }
      case 'logs.list':
        return this.logs.snapshot();
      case 'logs.open': {
        const error = await shell.openPath(this.logs.snapshot().directory);
        if (error) throw new Error(error);
        return true;
      }
      case 'logs.location': {
        const p = z
          .object({ reset: z.boolean().optional() })
          .strict()
          .parse(raw ?? {});
        const selected = p.reset
          ? this.logs.defaultDirectory
          : (
              await dialog.showOpenDialog({
                title: '选择日志保存文件夹',
                defaultPath: this.logs.snapshot().directory,
                properties: ['openDirectory', 'createDirectory'],
              })
            ).filePaths[0];
        if (!selected) return false;
        const directory = this.logs.setDirectory(selected);
        this.store.mutate((s) => {
          s.settings.logsDirectory = directory;
        });
        return true;
      }
      case 'snapshot':
        return this.snapshot();
      case 'codexImport.list': {
        const p = z
          .object({
            query: z.string().max(300).default(''),
            offset: z.number().int().min(0).max(30000).default(0),
            refresh: z.boolean().default(false),
            workspace: z.string().min(1).max(4000).optional(),
          })
          .strict()
          .parse(raw ?? {});
        return this.codexImport.list(p.query, p.offset, p.refresh, p.workspace);
      }
      case 'codexImport.location': {
        const selected = await dialog.showOpenDialog({
          title: '选择 Codex 数据目录（包含 sessions 文件夹）',
          defaultPath: this.codexImport.directory,
          properties: ['openDirectory'],
        });
        if (!selected.filePaths[0]) return false;
        await this.codexImport.location(selected.filePaths[0]);
        return true;
      }
      case 'codexImport.preview':
        return this.codexImport.preview(
          z
            .string()
            .regex(/^[0-9a-f]{64}$/)
            .parse(raw),
        );
      case 'codexImport.import': {
        const p = z
          .object({
            key: z.string().regex(/^[0-9a-f]{64}$/),
            agentId: ID,
            workspace: z.string().max(2000).optional(),
          })
          .strict()
          .parse(raw);
        const result = await this.codexImport.import(p.key, p.agentId, p.workspace);
        this.logs.write('info', 'conversation.codexImported', { conversationId: result.id });
        return result;
      }
      case 'conversation.workspace': {
        const conversation = this.store.state.conversations.find((c) => c.id === ID.parse(raw));
        if (!conversation || conversation.archivedAt) throw new Error('会话不存在或已归档');
        if (this.scheduler.isConversationActive(conversation.id)) throw new Error('请先停止当前会话的任务');
        const selected = await dialog.showOpenDialog({
          title: '选择会话工作目录',
          defaultPath: conversation.workspace,
          properties: ['openDirectory'],
        });
        if (selected.canceled || !selected.filePaths[0]) return false;
        const path = realpathSync(selected.filePaths[0]);
        if (this.scheduler.isConversationActive(conversation.id))
          throw new Error('会话正在执行，请停止后重试');
        this.store.mutate((s) => {
          const c = s.conversations.find((c) => c.id === conversation.id);
          if (!c || c.archivedAt) throw new Error('会话不存在或已归档');
          if (c.workspace === path) return;
          c.workspace = path;
          systemMessage(s, c.id, `工作目录已修改为：${path}`);
        });
        return true;
      }
      case 'auth.start':
        if (this.store.state.settings.onboarded || this.changingProvider || this.loggingOut)
          throw new Error('请在登录页面发起授权');
        await this.authorization.start();
        return true;
      case 'auth.open':
        if (this.store.state.settings.onboarded || this.changingProvider || this.loggingOut)
          throw new Error('请在登录页面发起授权');
        await this.authorization.reopen();
        return true;
      case 'auth.cancel':
        this.authorization.cancel();
        return true;
      case 'onboard.skip':
        if (this.loggingOut || this.changingProvider) throw new Error('正在更新登录状态，请稍候');
        this.authorization.cancel();
        this.store.mutate((s) => {
          s.settings.onboarded = true;
          s.settings.signedOut = false;
          s.provider.hasKey = !!this.vault.get();
        });
        this.connections.start();
        if (this.store.state.provider.hasKey) {
          this.scheduler.enable();
        }
        return true;
      case 'provider.save': {
        const p = providerSchema.parse(raw);
        const baseUrl = normalizeBaseUrl(
          p.name === BUILTIN_PROVIDER_NAME ? BUILTIN_PROVIDER_BASE : p.baseUrl,
        );
        const old = this.store.state.provider;
        this.checkModel(p.defaultModel, baseUrl);
        const customModels = p.customModels ?? (baseUrl === old.baseUrl ? old.customModels : undefined);
        for (const id of p.customModels ?? []) this.checkModel(id, baseUrl);
        const models = [...new Set([...p.models, ...(p.defaultModel ? [p.defaultModel] : [])])]
          .filter((id) => !unsupportedModel({ baseUrl, yxCatalog: old.yxCatalog }, id));
        if (
          p.defaultModelContextLimit !== undefined &&
          this.store.state.settings.onboarded &&
          !this.store.state.settings.signedOut &&
          !p.apiKey?.trim() &&
          p.name === old.name &&
          baseUrl === old.baseUrl &&
          p.defaultModel === old.defaultModel &&
          (p.requestRetries ?? DEFAULT_REQUEST_RETRIES) === (old.requestRetries ?? DEFAULT_REQUEST_RETRIES) &&
          JSON.stringify(models) === JSON.stringify(old.models) &&
          JSON.stringify(customModels) === JSON.stringify(old.customModels)
        ) {
          this.store.mutate((s) => {
            s.provider.modelContextLimits = updateModelContextLimits(
              s.provider.modelContextLimits,
              p.defaultModel,
              p.defaultModelContextLimit,
            );
          });
          return true;
        }
        if (this.changingProvider || this.loggingOut || this.scheduler.busy)
          throw new Error('请先停止活动执行或等待任务结束，再保存供应商配置');
        this.changingProvider = true;
        const previousKey = this.vault.get();
        try {
          if (this.authorization.state.status !== 'completing') this.authorization.cancel();
          if (this.store.state.settings.signedOut && !p.apiKey?.trim())
            throw new Error('请输入新的 API Key 后再进入');
          if (p.apiKey?.trim()) this.vault.set(p.apiKey.trim());
          else if (old.baseUrl !== baseUrl) this.vault.clear();
          const changed = old.baseUrl !== baseUrl || old.name !== p.name || !!p.apiKey?.trim();
          this.store.mutate((s) => {
            s.provider = {
              ...old,
              modelContextLimits: updateModelContextLimits(
                old.baseUrl === baseUrl ? old.modelContextLimits : undefined,
                p.defaultModel,
                p.defaultModelContextLimit,
              ),
              requestRetries: p.requestRetries ?? old.requestRetries,
              name: p.name,
              baseUrl,
              defaultModel: p.defaultModel,
              models,
              customModels,
              revision: old.revision + (changed ? 1 : 0),
              verified: changed ? {} : old.verified,
              hasKey: !!this.vault.get(),
            };
            s.settings.onboarded = true;
            s.settings.signedOut = false;
            repairModelReadiness(s);
          });
          this.scheduler.enable();
          this.connections.start();
          return true;
        } catch (error) {
          if (previousKey) this.vault.set(previousKey);
          else this.vault.clear();
          throw error;
        } finally {
          this.changingProvider = false;
        }
      }
      case 'provider.usage': {
        const { product, revision } = z.object({
          product: z.enum(['credits', 'plan']),
          revision: z.number().int(),
        }).strict().parse(raw);
        const isCurrent = () => {
          const { provider, settings } = this.store.state;
          return provider.revision === revision && usesYxCatalog(provider.baseUrl) && provider.hasKey &&
            settings.onboarded && !settings.signedOut && !this.loggingOut;
        };
        if (!isCurrent()) throw new Error('当前供应商未启用意心 AI 用量查询');
        if (this.yxUsage?.revision !== revision)
          this.yxUsage = new YxUsageClient(revision, this.vault, isCurrent);
        return this.yxUsage.read(product);
      }
      case 'provider.models': {
        const p = z.object({ baseUrl: z.string(), apiKey: z.string().optional(), force: z.boolean().optional() }).strict().parse(raw);
        if (usesYxCatalog(normalizeBaseUrl(p.baseUrl)))
          return (await this.yxModels(!!p.force)).models.map((item) => item.id);
        return discoverModels(
          p.baseUrl,
          p.apiKey ||
            (normalizeBaseUrl(p.baseUrl) === this.store.state.provider.baseUrl ? this.vault.get() : ''),
        );
      }
      case 'provider.test': {
        const p = z
          .object({ baseUrl: z.string(), model: z.string(), apiKey: z.string().optional() })
          .strict()
          .parse(raw);
        try {
          this.checkModel(p.model, normalizeBaseUrl(p.baseUrl));
          const sameEndpoint = normalizeBaseUrl(p.baseUrl) === this.store.state.provider.baseUrl;
          const result = await testProvider(
            { baseUrl: p.baseUrl, defaultModel: p.model },
            p.apiKey || (sameEndpoint ? this.vault.get() : ''),
          );
          if (sameEndpoint && !p.apiKey)
            this.store.mutate((s) => {
              s.provider.verified[p.model] = result;
            });
          return { ok: true, ...result };
        } catch (error) {
          return {
            ok: false,
            category: error instanceof ProviderError ? error.category : 'network',
            detail: error instanceof Error ? error.message : String(error),
          };
        }
      }
      case 'provider.logout': {
        if (this.changingProvider || this.loggingOut) throw new Error('正在更新登录状态，请稍候');
        this.loggingOut = true;
        this.authorization.cancel();
        this.connections.stop();
        this.plugins.cancel();
        await this.terminals.stopAll();
        try {
          await this.scheduler.stopAll();
          this.vault.clear();
          this.store.mutate((s) => {
            s.provider.hasKey = false;
            s.provider.revision++;
            s.provider.verified = {};
            s.settings.onboarded = false;
            s.settings.signedOut = true;
          });
          this.logs.write('info', 'account.signed_out');
          return true;
        } finally {
          this.loggingOut = false;
        }
      }
      case 'agents.contextLimit': {
        const { contextLimit } = z.object({ contextLimit: contextLimitSchema }).strict().parse(raw);
        return this.store.mutate((s) => {
          const agents = s.agents.filter((agent) => !agent.deleted);
          for (const agent of agents) agent.contextLimit = contextLimit ?? undefined;
          return { total: agents.length };
        });
      }
      case 'agents.configureModels': {
        const p = z
          .object({
            model: z.string().trim().min(1).max(200),
            reasoningEffort: z.enum(reasoningEfforts),
          })
          .strict()
          .parse(raw);
        this.checkModel(p.model);
        const result = this.store.mutate((s) => {
          const agents = s.agents.filter((agent) => !agent.deleted);
          let updated = 0;
          for (const agent of agents) {
            if (
              agent.model === p.model &&
              (agent.reasoningEffort ?? DEFAULT_REASONING_EFFORT) === p.reasoningEffort &&
              !agent.modelPending
            )
              continue;
            agent.model = p.model;
            agent.reasoningEffort = p.reasoningEffort;
            agent.modelPending = false;
            agent.revision++;
            updated++;
          }
          return { total: agents.length, updated };
        });
        this.logs.write('info', 'agents.modelsConfigured', { ...p, ...result });
        return result;
      }
      case 'agent.configure': {
        const p = z
          .object({
            id: ID,
            model: z.string().trim().min(1).max(200).optional(),
            reasoningEffort: z.enum(reasoningEfforts).optional(),
            contextLimit: contextLimitSchema.optional(),
          })
          .strict()
          .refine(
            (p) => p.model !== undefined || p.reasoningEffort !== undefined || p.contextLimit !== undefined,
          )
          .parse(raw);
        if (p.model) this.checkModel(p.model);
        return this.store.mutate((s) => {
          const agent = s.agents.find((a) => a.id === p.id && !a.deleted);
          if (!agent) throw new Error('联系人不存在或已删除');
          if (p.contextLimit !== undefined) agent.contextLimit = p.contextLimit ?? undefined;
          const model = p.model ?? agent.model;
          const reasoningEffort = p.reasoningEffort ?? agent.reasoningEffort ?? DEFAULT_REASONING_EFFORT;
          if (
            model !== agent.model ||
            reasoningEffort !== (agent.reasoningEffort ?? DEFAULT_REASONING_EFFORT)
          ) {
            agent.model = model;
            agent.reasoningEffort = reasoningEffort;
            agent.modelPending = !model;
            agent.revision++;
          }
          return agent;
        });
      }
      case 'agent.save': {
        const input = agentSchema.parse(raw);
        this.checkModel(input.model);
        if (input.avatar.startsWith('data:') && !/^data:image\/(png|jpeg|webp);base64,/.test(input.avatar))
          throw new Error('头像格式不支持');
        const agentId = input.id ?? id();
        const workspace = input.workspace.trim() || join(this.store.state.settings.workspaceRoot, agentId);
        if (!isAbsolute(workspace)) throw new Error('工作目录必须为绝对路径');
        mkdirSync(workspace, { recursive: true });
        const existing = this.store.state.agents.find((x) => x.id === agentId);
        if (input.id && !existing) throw new Error('联系人不存在');
        const agent: Agent = {
          ...input,
          contextLimit:
            input.contextLimit === undefined ? existing?.contextLimit : (input.contextLimit ?? undefined),
          id: agentId,
          workspace: realpathSync(workspace),
          revision: (existing?.revision ?? 0) + 1,
          modelPending: false,
          reasoningEffort: input.reasoningEffort ?? existing?.reasoningEffort ?? DEFAULT_REASONING_EFFORT,
          deleted: false,
          createdAt: existing?.createdAt ?? Date.now(),
          presetId: existing?.presetId,
        };
        if (
          existing &&
          input.contextLimit !== undefined &&
          (
            [
              'name',
              'avatar',
              'description',
              'personality',
              'model',
              'reasoningEffort',
              'workspace',
              'memoryEnabled',
              'permissionMode',
              'deleted',
            ] as const
          ).every((key) => agent[key] === existing[key])
        ) {
          return this.call('agent.configure', { id: agentId, contextLimit: input.contextLimit });
        }
        this.store.mutate((s) => {
          s.agents = s.agents.filter((x) => x.id !== agentId);
          s.agents.push(agent);
          for (const c of s.conversations)
            if (c.kind === 'direct' && c.members[0] === agentId && !c.codexImport && !c.scheduleId) {
              c.name = agent.name;
              c.avatar = agent.avatar;
            }
        });
        return agent;
      }
      case 'profile.save': {
        const profile = z
          .object({
            name: z.string().trim().min(1).max(60),
            avatar: z.string().max(200000),
            description: z.string().trim().max(160),
          })
          .strict()
          .parse(raw);
        if (profile.avatar !== 'builtin:logo' && !/^data:image\/(png|jpeg|webp);base64,/.test(profile.avatar))
          throw new Error('头像格式不支持');
        this.store.mutate((s) => {
          s.settings.userProfile = profile;
        });
        return true;
      }
      case 'agent.delete': {
        const agentId = ID.parse(raw);
        for (const c of this.store.state.conversations.filter((x) => x.members.includes(agentId)))
          await this.scheduler.stop(c.id, agentId);
        if (this.store.state.runs.some((x) => x.agentId === agentId && liveStatuses.includes(x.status)))
          throw new Error('已请求停止。等待取消确认后可删除联系人。');
        this.store.mutate((s) => {
          const agent = s.agents.find((x) => x.id === agentId);
          if (!agent) throw new Error('联系人不存在');
          agent.deleted = true;
          for (const c of s.conversations) {
            if (c.kind === 'group' && c.members.includes(agentId)) {
              c.members = c.members.filter((x) => x !== agentId);
              if (c.leaderId === agentId) c.leaderId = c.members[0] ?? '';
              systemMessage(s, c.id, `${agent.name} 已从群中移除；历史记录保留。`);
            }
          }
          for (const d of s.deliveries)
            if (d.agentId === agentId && ['queued', 'failed', 'uncertain'].includes(d.state))
              d.state = 'discarded';
        });
        return true;
      }
      case 'conversation.direct': {
        const agentId = ID.parse(raw);
        const agent = this.store.state.agents.find((x) => x.id === agentId && !x.deleted);
        if (!agent) throw new Error('联系人不存在');
        const direct = this.store.state.conversations.filter(
          (x) => x.kind === 'direct' && x.members[0] === agentId && !x.scheduleId,
        );
        const existing = direct.filter((x) => !x.archivedAt).sort((a, b) => b.createdAt - a.createdAt)[0];
        if (existing) return existing;
        if (direct.length) throw new Error('会话已归档，请在设置 → 数据管理 → 归档数据中恢复');
        return this.store.mutate((s) => {
          const c = {
            id: id(),
            kind: 'direct' as const,
            name: agent.name,
            avatar: agent.avatar,
            members: [agent.id],
            leaderId: agent.id,
            createdAt: Date.now(),
            updatedAt: Date.now(),
            readSeq: 0,
          };
          s.conversations.push(c);
          return c;
        });
      }
      case 'conversation.saveGroup': {
        const p = z
          .object({
            id: ID.optional(),
            name: z
              .string()
              .trim()
              .min(1)
              .refine((v) => Array.from(v).length <= 20)
              .optional(),
            avatar: z.string().max(32).default('👥'),
            members: z.array(ID).min(1).max(30),
            leaderId: ID,
            workspace: z.string().trim().max(32000).optional(),
            sourceKey: z
              .string()
              .regex(/^[0-9a-f]{64}$/)
              .optional(),
          })
          .strict()
          .parse(raw);
        p.members = [...new Set(p.members)];
        if (p.members.length < 1 || !p.members.includes(p.leaderId))
          throw new Error('群聊需要至少一名 AI 伙伴，并指定主 Agent');
        if (p.members.some((x) => !this.store.state.agents.some((a) => a.id === x && !a.deleted)))
          throw new Error('包含无效联系人');
        const old = this.store.state.conversations.find((x) => x.id === p.id);
        if (p.id && (!old || old.kind !== 'group')) throw new Error('群聊不存在');
        if (old?.archivedAt) throw new Error('请先恢复归档会话');
        if (!old) p.leaderId = p.members[0];
        if (old && (p.workspace || p.sourceKey)) throw new Error('请在群管理中更换工作空间');
        let workspace: string | undefined;
        if (p.workspace) {
          if (!isAbsolute(p.workspace) || !existsSync(p.workspace) || !statSync(p.workspace).isDirectory())
            throw new Error('请选择有效的工作空间文件夹');
          workspace = realpathSync(p.workspace);
        }
        if (old) {
          for (const removed of old.members.filter((x) => !p.members.includes(x)))
            await this.scheduler.stop(old.id, removed);
          if (
            this.store.state.runs.some(
              (x) =>
                x.conversationId === old.id &&
                !p.members.includes(x.agentId) &&
                liveStatuses.includes(x.status),
            )
          )
            throw new Error('正在停止被移除成员，请等待确认后保存');
        }
        const group: Conversation = old ?? {
          id: id(),
          kind: 'group',
          name:
            p.name ??
            defaultGroupName(
              p.members.map((id) => this.store.state.agents.find((a) => a.id === id)!.name),
              this.store.state.settings.userProfile,
            ),
          avatar: p.avatar,
          members: p.members,
          leaderId: p.leaderId,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          readSeq: 0,
          workspace,
        };
        if (p.sourceKey) return this.codexImport.import(p.sourceKey, group.leaderId, workspace, group);
        return this.store.mutate((s) => {
          const c = old ? s.conversations.find((x) => x.id === old.id)! : group;
          if (!old) s.conversations.push(c);
          else
            Object.assign(c, {
              members: p.members,
              leaderId: p.leaderId,
              avatar: p.avatar,
              name: p.name ?? c.name,
              updatedAt: Date.now(),
            });
          for (const d of s.deliveries)
            if (
              d.conversationId === c.id &&
              !p.members.includes(d.agentId) &&
              ['queued', 'failed', 'uncertain'].includes(d.state)
            )
              d.state = 'discarded';
          systemMessage(
            s,
            c.id,
            `群成员已更新，主 Agent：${s.agents.find((x) => x.id === p.leaderId)?.name}`,
          );
          return c;
        });
      }
      case 'conversation.updateGroup': {
        const p = z
          .object({
            id: ID,
            name: z
              .string()
              .trim()
              .min(1)
              .refine((v) => Array.from(v).length <= 20)
              .optional(),
            announcement: z.string().max(4000).optional(),
            remark: z.string().max(1000).optional(),
            nickname: z.string().trim().max(60).optional(),
            replyMode: z.enum(['leader','mentions','all']).optional(),
          })
          .strict()
          .parse(raw);
        return this.store.mutate((s) => {
          const c = s.conversations.find((x) => x.id === p.id && x.kind === 'group');
          if (!c) throw new Error('群聊不存在');
          if (p.replyMode) { c.replyMode = p.replyMode; c.updatedAt = Date.now(); }
          const labels = { name: '群聊名称', announcement: '群公告', remark: '群备注', nickname: '群昵称' };
          for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
            if (p[key] === undefined || p[key] === (c[key] ?? '')) continue;
            const before = c[key] || '未设置';
            c[key] = p[key];
            c.updatedAt = Date.now();
            systemMessage(s, c.id, `你将${labels[key]}从“${before}”修改为“${p[key] || '未设置'}”。`);
          }
          return c;
        });
      }
      case 'conversation.read': {
        const p = z.object({ id: ID, seq: z.number().int().nonnegative() }).strict().parse(raw);
        const c = this.store.state.conversations.find((x) => x.id === p.id);
        if (c && c.readSeq < p.seq) this.store.mutate((s) => markConversationRead(s, p.id, p.seq));
        return true;
      }
      case 'conversation.reorder': {
        const { id, targetId } = z.object({ id: ID, targetId: ID }).strict().parse(raw);
        this.store.mutate(state => {
          const scheduleId = state.conversations.find(c => c.id === id)?.scheduleId;
          const { pinned, regular } = partitionConversations(state.conversations.filter(c => c.scheduleId === scheduleId), '');
          moveListEntry(pinned.some(entry => entry.id === id) ? pinned : regular, id, targetId);
        });
        return true;
      }
      case 'conversation.pin': {
        const p = z.object({ id: ID, pinned: z.boolean() }).strict().parse(raw);
        this.store.mutate((s) => pinConversation(s, p.id, p.pinned));
        return true;
      }
      case 'conversation.mute': {
        const p = z.object({ id: ID, muted: z.boolean() }).strict().parse(raw);
        this.store.mutate((s) => {
          const c = s.conversations.find((c) => c.id === p.id && !c.archivedAt);
          if (!c) throw new Error('会话不存在或已归档');
          c.muted = p.muted;
        });
        return true;
      }
      case 'conversation.configureModel': {
        const { id, settings } = z.object({
          id: ID,
          settings: z.object({ model: z.string().trim().min(1).max(200), reasoningEffort: z.enum(reasoningEfforts) }).strict().nullable(),
        }).strict().parse(raw);
        if (settings) {
          this.checkModel(settings.model);
          const provider = this.store.state.provider;
          if (usesYxCatalog(provider.baseUrl)) {
            const state = this.store.state;
            const chat = state.conversations.find((entry) => entry.id === id);
            const saved = state.agents.filter((a) => chat?.members.includes(a.id)).map((a) => a.model);
            saved.push(provider.defaultModel, chat?.modelOverride?.model ?? '');
            if (!modelChoices(provider, saved).some((item) => item.id === settings.model))
              throw new Error('请先在模型供应商设置中添加这个 Responses 模型');
          }
        }
        this.store.mutate((state) => {
          const chat = state.conversations.find((entry) => entry.id === id && !entry.archivedAt);
          if (!chat) throw new Error('会话不存在或已归档');
          chat.modelOverride = settings ?? undefined;
        });
        return true;
      }
      case 'conversation.foldTools': {
        const p = z.object({ id: ID, enabled: z.boolean() }).strict().parse(raw);
        this.store.mutate((s) => {
          const c = s.conversations.find((c) => c.id === p.id && !c.archivedAt);
          if (!c) throw new Error('会话不存在或已归档');
          c.foldToolCalls = p.enabled;
        });
        return true;
      }
      case 'conversation.duplicate':
        return this.store.mutate((s) => duplicateConversation(s, ID.parse(raw)));
      case 'conversation.archive':
      case 'conversation.archiveAndNew': {
        const cid = ID.parse(raw);
        const bound = this.connections.snapshot().records.some((record) => record.conversationId === cid);
        if (method === 'conversation.archive' && !bound) {
          this.store.mutate((state) => archiveConversation(state, cid, true));
          return true;
        }
        const fresh = this.store.mutate((s) => archiveAndNewConversation(s, cid));
        this.connections.repairArchivedBindings();
        await this.scheduler.stop(cid);
        return fresh;
      }
      case 'conversation.delete': {
        const cid = ID.parse(raw);
        if (this.scheduler.isConversationActive(cid)) {
          await this.scheduler.stop(cid);
          const deadline = Date.now() + 12000;
          while (this.scheduler.isConversationActive(cid) && Date.now() < deadline)
            await new Promise(resolve => setTimeout(resolve, 50));
          if (this.scheduler.isConversationActive(cid)) throw new Error('会话仍在停止，请稍后再删除');
        }
        const result = this.store.mutate(s => deleteConversations(s, [cid]));
        this.connections.repairArchivedBindings();
        this.logs.write('info', 'conversations.deleted', { count: result.deleted });
        return result;
      }
      case 'conversation.deleteArchived': {
        const ids = z.array(ID).min(1).max(500).parse(raw);
        if (ids.some((cid) => this.scheduler.isConversationActive(cid)))
          throw new Error('所选会话仍在执行或正在停止，请稍后再删除');
        this.connections.repairArchivedBindings();
        const result = this.store.mutate((s) => deleteArchivedConversations(s, ids));
        this.logs.write('info', 'conversations.deleted', { count: result.deleted });
        return result;
      }
      case 'conversation.restore': {
        const cid = ID.parse(raw);
        this.store.mutate((state) => archiveConversation(state, cid, false));
        return true;
      }
      case 'message.rewind': {
        const { conversationId, messageId, lastSeq } = z.object({ conversationId: ID, messageId: ID, lastSeq: z.number().int().positive() }).strict().parse(raw);
        if (this.scheduler.isConversationActive(conversationId)) throw new Error('请先停止当前会话的执行，再撤回消息');
        return this.store.mutate(state => rewindConversation(state, conversationId, messageId, lastSeq));
      }
      case 'message.send': {
        const p = z
          .object({
            conversationId: ID,
            text: z.string().max(64000),
            attachments: z.array(ID).max(10).optional(),
            mentions: z.array(ID).max(31).optional(),
            quoteId: ID.optional(),
            independent: z.boolean().optional(),
            createTask: z.boolean().optional(),
            clientId: z.string().uuid().optional(),
          })
          .strict()
          .parse(raw);
        await this.prepareConversationAttachments(p.conversationId, p.attachments);
        return this.scheduler.send(p);
      }
      case 'run.stop': {
        const p = z
          .object({ conversationId: ID, agentId: ID.optional(), taskId: ID.optional() })
          .strict()
          .parse(raw);
        await this.scheduler.stop(p.conversationId, p.agentId, p.taskId);
        return true;
      }
      case 'queue.resume': {
        const p = z
          .object({
            conversationId: ID,
            agentId: ID,
            mode: z.enum(['continue', 'discard', 'new_task']),
            confirmUncertain: z.boolean().optional(),
          })
          .strict()
          .parse(raw);
        if (p.mode !== 'discard') await this.prepareConversationAttachments(p.conversationId);
        this.scheduler.resume(p.conversationId, p.agentId, p.mode, p.confirmUncertain);
        return true;
      }
      case 'interaction.respond': {
        const p = z
          .object({
            id: ID,
            text: z.string().max(12000).optional(),
            answers: z.record(z.string(), z.array(z.string().max(4000))).optional(),
          })
          .strict()
          .parse(raw);
        this.scheduler.respond(p.id, p);
        return true;
      }
      case 'task.delete':
        return this.scheduler.deleteTask(ID.parse(raw));
      case 'task.retry': {
        const p = z
          .object({ id: ID, text: z.string().trim().min(1).max(8000) })
          .strict()
          .parse(raw);
        const task = this.store.state.tasks.find((t) => t.id === p.id);
        if (task) await this.prepareConversationAttachments(task.conversationId);
        this.scheduler.retryTask(p.id, p.text);
        return true;
      }
      case 'pat': {
        const p = z.object({ conversationId: ID, agentId: ID }).strict().parse(raw);
        this.scheduler.pat(p.conversationId, p.agentId);
        return true;
      }
      case 'memory.save': {
        const p = z
          .object({
            id: ID.optional(),
            agentId: ID,
            conversationId: ID.optional(),
            text: z.string().trim().min(1).max(4000),
            source: z.string().max(500).default('用户手动添加'),
            enabled: z.boolean().default(true),
          })
          .strict()
          .parse(raw);
        if (!this.store.state.agents.some((x) => x.id === p.agentId && !x.deleted))
          throw new Error('联系人不存在');
        if (
          p.conversationId &&
          !this.store.state.conversations.some(
            (x) => x.id === p.conversationId && x.members.includes(p.agentId),
          )
        )
          throw new Error('记忆作用域无效');
        return this.store.mutate((s) => {
          const old = s.memories.find((x) => x.id === p.id);
          const memory = {
            ...p,
            id: p.id ?? id(),
            createdAt: old?.createdAt ?? Date.now(),
            updatedAt: Date.now(),
          };
          s.memories = s.memories.filter((x) => x.id !== memory.id);
          s.memories.push(memory);
          return memory;
        });
      }
      case 'memory.delete': {
        const memoryId = ID.parse(raw);
        this.store.mutate((s) => {
          s.memories = s.memories.filter((x) => x.id !== memoryId);
        });
        return true;
      }
      case 'attachment.pick':
        return this.pickAttachments(
          z.object({ remaining: z.number().int().min(0).max(10) }).parse(raw ?? { remaining: 10 }).remaining,
        );
      case 'attachment.import': {
        const sources = z
          .array(
            z.union([
              z.object({ path: z.string().min(1).max(32000) }).strict(),
              z.object({ name: z.string().min(1).max(255), data: z.string().max(36 * 1024 * 1024) }).strict(),
            ]),
          )
          .min(1)
          .max(10)
          .parse(raw);
        return this.importAttachments(sources);
      }
      case 'clipboard.terminal': {
        const image = (await clipboard.read()).find(item => item.types.includes('image/png'));
        if (image) {
          const data = Buffer.from(await (await image.getType('image/png')).arrayBuffer()).toString('base64');
          const [saved] = await this.importAttachments([{ name: '截图.png', data }]);
          return { paths: [saved.path] };
        }
        const text = await clipboard.readText();
        return text ? { text } : { paths: await clipboardFiles() };
      }
      case 'attachment.clipboard': {
        const { remaining } = z
          .object({ remaining: z.number().int().min(0).max(10) })
          .parse(raw ?? { remaining: 10 });
        const paths = await clipboardFiles();
        if (paths.length > remaining)
          throw new Error(remaining === 0 ? '当前输入不允许再添加附件' : `还可添加 ${remaining} 个附件`);
        if (paths.length)
          return { attachments: await this.importAttachments(paths.map((path) => ({ path }))) };
        const image = (await clipboard.read()).find((item) => item.types.includes('image/png'));
        if (image && remaining < 1) throw new Error('当前输入不允许再添加附件');
        if (image)
          return {
            attachments: await this.importAttachments([
              {
                name: `截图-${Date.now()}.png`,
                data: Buffer.from(await (await image.getType('image/png')).arrayBuffer()).toString('base64'),
              },
            ]),
          };
        return { attachments: [], text: await clipboard.readText() };
      }
      case 'attachment.image': {
        const aid = ID.parse(raw);
        const a = this.store.state.attachments.find((x) => x.id === aid && x.kind === 'image');
        if (!a || !existsSync(a.path)) throw new Error('图片已失效');
        return `data:${a.mime};base64,${readFileSync(a.path).toString('base64')}`;
      }
      case 'attachment.open':
      case 'attachment.reveal': {
        const aid = ID.parse(raw);
        const a = this.store.state.attachments.find((x) => x.id === aid);
        if (!a || !existsSync(a.path)) throw new Error('附件已失效');
        if (method === 'attachment.reveal') {
          shell.showItemInFolder(a.path);
          return true;
        }
        if (a.kind === 'folder') {
          const error = await shell.openPath(a.path);
          if (error) throw new Error(error);
          return true;
        }
        if (
          !textTypes.has(extname(a.name).toLowerCase()) &&
          !imageTypes.has(extname(a.name).toLowerCase()) &&
          !['.pdf', '.docx', '.xlsx', '.pptx'].includes(extname(a.name).toLowerCase())
        ) {
          shell.showItemInFolder(a.path);
          return '该类型仅定位文件，避免自动执行';
        }
        if (['.html', '.js', '.py', '.ps1', '.ts'].includes(extname(a.name).toLowerCase())) {
          shell.showItemInFolder(a.path);
          return '代码文件已定位';
        }
        const error = await shell.openPath(a.path);
        if (error) throw new Error(error);
        return true;
      }
      case 'directory.pick': {
        const r = await dialog.showOpenDialog({
          title: '选择 Agent 工作目录',
          properties: ['openDirectory', 'createDirectory'],
        });
        return r.canceled ? null : r.filePaths[0];
      }
      case 'avatar.pick': {
        const r = await dialog.showOpenDialog({
          title: '选择头像',
          properties: ['openFile'],
          filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
        });
        if (r.canceled) return null;
        const img = nativeImage.createFromPath(r.filePaths[0]);
        if (img.isEmpty()) throw new Error('图片无法读取');
        return img.resize({ width: 96, height: 96 }).toDataURL();
      }
      case 'layout.save': {
        const p = z
          .object({
            sidebarWidth: z.number().int().min(220).max(480).optional(),
            composerHeight: z.number().int().min(170).max(520).optional(),
            panelWidths: z
              .partialRecord(
                z.enum([
                  'terminalList',
                  'terminalTree',
                  'gitList',
                  'gitChanges',
                  'connectionsList',
                  'members',
                ]),
                z.number().int().min(160).max(640),
              )
              .optional(),
            pinnedCollapsed: z.boolean().optional(),
          })
          .strict()
          .parse(raw);
        this.store.mutate((s) => {
          const { panelWidths, ...rest } = p;
          Object.assign(s.settings, rest);
          if (panelWidths) s.settings.panelWidths = { ...s.settings.panelWidths, ...panelWidths };
        });
        return true;
      }
      case 'settings.save': {
        const p = z
          .object({
            workspaceRoot: z.string().min(1),
            concurrency: z.number().int().min(1).max(8),
            theme: z.enum(['dark', 'light', 'system']),
            fontSize: z.number().int().min(12).max(20),
            terminalFontSize: z.number().int().min(10).max(32).optional(),
          })
          .strict()
          .parse(raw);
        if (!isAbsolute(p.workspaceRoot)) throw new Error('默认目录必须为绝对路径');
        mkdirSync(p.workspaceRoot, { recursive: true });
        this.store.mutate((s) => {
          s.settings = { ...s.settings, ...p };
        });
        this.scheduler.wake();
        return true;
      }
      case 'data.open': {
        const error = await shell.openPath(this.root);
        if (error) throw new Error(error);
        return true;
      }
      case 'data.backup':
        return this.store.backup();
      case 'data.clear': {
        if (this.git.busy || this.codexImport.busy)
          throw new Error('请等待 Git 操作或会话导入完成后再清除记录');
        const p = z
          .object({
            confirmation: z.literal('清除 YiSpace 本地记录'),
            purgeManagedFiles: z.boolean().default(false),
          })
          .strict()
          .parse(raw);
        const purgeTargets = p.purgeManagedFiles
          ? ['attachments', 'runtime', 'logs', 'memories'].map((name) => join(this.root, name))
          : [];
        const resolvedRoot = realpathSync(this.root);
        // Verify all recursive targets before any removal, including user workspaces and symlink destinations.
        for (const target of purgeTargets) {
          const actual = realpathSync(target);
          const rel = relative(resolvedRoot, actual);
          if (
            !rel ||
            rel.startsWith('..') ||
            isAbsolute(rel) ||
            this.store.state.agents.some((a) => overlaps(a.workspace, actual)) ||
            this.store.state.conversations.some((c) => c.workspace && overlaps(c.workspace, actual)) ||
            this.store.state.terminalProjects.some((p) => overlaps(p.workspace, actual)) ||
            this.store.state.terminals.some((t) => overlaps(t.workspace, actual)) ||
            this.store.state.repositories.some((r) => overlaps(r.path, actual))
          )
            throw new Error('应用管理目录与工作目录或外部路径重叠，已拒绝清理文件。请先备份并手动整理。');
        }
        await this.scheduler.stopAll();
        await this.terminals.stopAll();
        const backup = this.store.backup();
        this.connections.clear();
        this.plugins.reset();
        this.vault.clear();
        this.store.mutate((s) => {
          for (const key of [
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
          ] as const)
            s[key] = [];
          s.provider.hasKey = false;
          s.provider.verified = {};
          s.settings.onboarded = false;
          delete s.settings.terminalTabs;
        });
        try {
          for (const target of purgeTargets) {
            rmSync(target, { recursive: true, force: false });
            mkdirSync(target, { recursive: true });
          }
        } finally {
          this.scheduler.enable();
        }
        return `记录与凭据已清除，备份：${backup}；${p.purgeManagedFiles ? '应用管理的附件、运行时历史、记忆导出与日志已清除。' : '附件副本、运行时历史保留。'}工作文件与恢复备份始终保留。`;
      }
      case 'clipboard.write':
        await clipboard.writeText(z.string().max(1000000).parse(raw));
        return true;
      case 'clipboard.readText':
        return clipboard.readText();
      case 'fileLink.open':
      case 'fileLink.reveal': {
        const target = messageLinkTarget(z.string().max(32768).parse(raw));
        if (target?.kind !== 'file' || !isAbsolute(target.value)) throw new Error('文件路径无效');
        const path = resolve(target.value);
        if (!existsSync(path)) throw new Error('文件或文件夹不存在，可能已移动或删除');
        if (method === 'fileLink.reveal') {
          shell.showItemInFolder(path);
          return true;
        }
        const extension = extname(path).toLowerCase();
        if (
          !statSync(path).isDirectory() &&
          ((!textTypes.has(extension) &&
            !imageTypes.has(extension) &&
            !['.pdf', '.docx', '.xlsx', '.pptx'].includes(extension)) ||
            ['.html', '.js', '.py', '.ps1', '.ts'].includes(extension))
        ) {
          shell.showItemInFolder(path);
          return '已定位文件，请选择合适的程序打开';
        }
        const error = await shell.openPath(path);
        if (error) throw new Error(`无法打开文件：${error}`);
        return true;
      }
      case 'link.open': {
        const url = new URL(z.string().max(4000).parse(raw));
        if (!['https:', 'http:'].includes(url.protocol)) throw new Error('只允许打开网页链接');
        await shell.openExternal(url.href);
        return true;
      }
      case 'update.source': {
        const source = z.enum(updateSources).parse(raw);
        this.updater.changeSource(source);
        this.store.mutate((s) => {
          s.settings.updateSource = source;
        });
        return this.updater.state;
      }
      case 'update.page': {
        await shell.openExternal(releasePage(this.updater.state.source ?? 'default'));
        return true;
      }
      case 'update.check':
        return this.updater.check();
      case 'update.download':
        return this.updater.download();
      case 'update.install': {
        if (this.updater.state.status !== 'downloaded') throw new Error('更新尚未完整下载并校验');
        const checkWrites = () => {
          if (this.git.busy || this.codexImport.busy) throw new Error('请等待 Git 操作或会话导入完成后安装更新。');
        };
        checkWrites();
        if (this.scheduler.busy || this.terminals.busy) {
          const choice = await dialog.showMessageBox({
            type: 'warning', title: '仍有任务或终端在运行', message: '立即更新会停止正在执行的任务，并在重启时关闭终端。',
            buttons: ['稍后更新', '停止并立即更新'], defaultId: 0, cancelId: 0,
          });
          if (choice.response !== 1) return false;
          checkWrites();
          if (this.updater.state.status !== 'downloaded') return false;
          if (this.scheduler.busy) await this.scheduler.stopAll();
        }
        try {
          checkWrites();
          this.updater.install();
          return true;
        } catch (error) {
          if (!this.store.state.settings.signedOut) this.scheduler.enable();
          throw error;
        }
      }
      default:
        throw new Error(`不支持的操作：${method}`);
    }
  }
  private async pickAttachments(remaining: number) {
    if (!remaining) throw new Error('一条消息最多 10 个附件');
    const r = await dialog.showOpenDialog({
      title: '添加文件（图片 ≤ 10 MB，文本 ≤ 1 MB，其他文件 ≤ 25 MB）',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '所有文件', extensions: ['*'] }],
    });
    if (r.canceled) return [];
    if (r.filePaths.length > remaining) throw new Error(`还可添加 ${remaining} 个附件`);
    return this.importAttachments(r.filePaths.map((path) => ({ path })));
  }
  private async prepareConversationAttachments(conversationId: string, ids: string[] = []) {
    for (const a of recentAttachments(this.store.state, conversationId, Infinity, ids)) {
      const context = await prepareAttachment(a);
      if (context !== a.context)
        this.store.mutate((s) => {
          const current = s.attachments.find((x) => x.id === a.id);
          if (current) current.context = context;
        });
    }
  }
  private async importAttachments(
    sources: ({ path: string } | { name: string; data: string })[],
  ): Promise<Attachment[]> {
    if (sources.length > 10) throw new Error('一次最多 10 个附件');
    const prepared = sources.map((source) => {
      const file = 'path' in source ? source.path : undefined;
      if (file && !isAbsolute(file)) throw new Error('文件路径无效');
      const name = basename('name' in source ? source.name : source.path);
      const ext = extname(name).toLowerCase();
      const data = 'data' in source ? Buffer.from(source.data, 'base64') : undefined;
      const stat = file ? statSync(file) : undefined;
      const folder = stat?.isDirectory() ?? false;
      if (stat && !folder && !stat.isFile()) throw new Error(`${name} 不是普通文件或文件夹`);
      const size = folder ? 0 : stat?.size ?? data!.length;
      const image = !folder && imageTypes.has(ext);
      const text = !folder && textTypes.has(ext);
      if (size > (image ? 10 : text ? 1 : 25) * 1024 * 1024) throw new Error(`${name} 超过大小限制`);
      if (image && (file ? nativeImage.createFromPath(file) : nativeImage.createFromBuffer(data!)).isEmpty())
        throw new Error(`${name} 图片无法解码`);
      if (text) {
        const content = data ?? readFileSync(file!);
        if (content.includes(0)) throw new Error(`${name} 包含二进制内容，请转为 UTF-8 文本`);
        try {
          new TextDecoder('utf-8', { fatal: true }).decode(content);
        } catch {
          throw new Error(`${name} 不是 UTF-8 文本`);
        }
      }
      const aid = id();
      const path = join(this.root, 'attachments', folder ? aid : `${aid}${ext}`);
      const attachment: Attachment = {
        id: aid,
        name,
        size,
        path,
        mime: folder ? 'inode/directory' : image
          ? `image/${ext === '.jpg' ? 'jpeg' : ext.slice(1)}`
          : text
            ? 'text/plain'
            : 'application/octet-stream',
        kind: folder ? 'folder' : image ? 'image' : text ? 'text' : 'file',
      };
      return { attachment, file, data };
    });
    const copied: string[] = [];
    try {
      for (const { attachment, file, data } of prepared) {
        if (attachment.kind === 'folder') {
          await mkdir(attachment.path);
          copied.push(attachment.path);
          Object.assign(attachment, await copyFolder(file!, attachment.path));
          continue;
        }
        copied.push(attachment.path);
        if (file) copyFileSync(file, attachment.path);
        else writeFileSync(attachment.path, data!);
      }
      const results = prepared.map((p) => p.attachment);
      for (const attachment of results) {
        attachment.context = await prepareAttachment(attachment);
        if (attachment.context.textPath) copied.push(attachment.context.textPath);
        copied.push(...(attachment.context.images ?? []).map((image) => image.path));
      }
      this.store.mutate((s) => s.attachments.push(...results));
      return results;
    } catch (error) {
      for (const path of copied) {
        try {
          await rm(path, { force: true, recursive: true });
        } catch {
          /* Preserve the original failure. */
        }
      }
      throw error;
    }
  }
}
