import { EventEmitter } from 'node:events';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Store } from '../store';
import { successorConversation } from '../conversation-list';
import { uploadWeixinImage } from './weixin-image';
import { feishuCli, inheritedFeishuCli, type FeishuEvent } from './feishu-cli';
import { WEIXIN_PUSH_LIMIT } from '../../shared/connections';
import { errorContext } from '../diagnostics';
import type {
  ConnectionActivity,
  ConnectionTargetKind,
  ConnectionLogin,
  ConnectionRecord,
  ConnectionsSnapshot,
} from '../../shared/connections';
import { liveStatuses, type Message } from '../../shared/types';
import { isToolProcessMessage } from '../../shared/chat-turns';
import { questionNotification, bindConnectionCommand, type ConnectionCommand } from './commands';
import {
  WeixinError,
  WEIXIN_BASE_URL,
  weixinBaseUrl,
  weixinRequest,
  qrImage,
  type WeixinRequest,
} from './weixin-api';

interface Credentials {
  token: string;
  userId: string;
  botId: string;
  baseUrl: string;
  context: string;
  cursor: string;
}
interface StoredConnection extends Omit<ConnectionRecord, 'status' | 'activated' | 'login' | 'account'> {
  generation: string;
  credentials?: Credentials;
  bot?: { botId: string; name: string };
  profile?: string;
  cliWorkspace?: 'local';
  peerOpenId?: string;
  historyThrough?: number;
  verifiedChat?: boolean;
  quotaEpoch?: string;
  authExpired?: boolean;
  minSeq: number;
  enabledAt: number;
  observed: string[];
  received: string[];
}
interface Activity extends ConnectionActivity {
  generation: string;
  sourceKey: string;
  sourceMessageId?: string;
  imageId?: string;
  command?: ConnectionCommand;
  commandStarted?: boolean;
}
interface Data {
  version: 1;
  records: StoredConnection[];
  activities: Activity[];
}
interface Login extends ConnectionLogin {
  baseUrl: string;
  qrcode?: string;
  code?: string;
  busy: boolean;
  controller: AbortController;
  next: number;
}
export interface ConnectionDependencies {
  encrypt(text: string): Buffer;
  decrypt(data: Buffer): string;
  receive(input: {
    conversationId: string;
    text: string;
    clientId: string;
    source: NonNullable<Message['source']>;
  }): Promise<Message>;
  command?(input: {
    conversationId: string;
    command: ConnectionCommand;
    clientId: string;
    connectionId: string;
  }): Promise<string>;
  acp?: {
    isOpen(id: string): boolean;
    send(id: string, text: string, accepting: () => boolean, reply: (text: string) => void): Promise<unknown>;
    stop(id: string, accepting: () => boolean): Promise<unknown>;
  };
  request?: WeixinRequest;
  feishu?: typeof feishuCli;
  log?: (event: string, details: Record<string, unknown>) => void;
}
type OutboundReply = { id: string; key: string; text?: string; sourceMessageId?: string; imageIds?: string[] };
const targetKindSchema = z.enum(['chat', 'acp']);
const ID = z.string().uuid();
const nameSchema = z.string().trim().min(1).max(40);
const validText = (value: unknown, max = 8192): value is string =>
  typeof value === 'string' && !!value && value.length <= max;
const terminalLogin = (status: string) => ['confirmed', 'expired', 'failed'].includes(status);
const messageId = (key: string) => {
  const hex = createHash('sha256').update(key).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
export class ConnectionManager extends EventEmitter {
  private data: Data = { version: 1, records: [], activities: [] };
  private file: string;
  private fatal = '';
  private logins = new Map<string, Login>();
  private polling = new Map<string, AbortController>();
  private sending = new Map<string, AbortController>();
  private receiving = new Set<string>();
  private stopping = new Set<string>();
  private nextPoll = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private stopped = true;
  private request: WeixinRequest;
  private feishu: typeof feishuCli;
  private installing?: Promise<unknown>;
  constructor(
    private store: Store,
    private deps: ConnectionDependencies,
  ) {
    super();
    this.file = join(store.root, 'config', 'connections.bin');
    this.request = deps.request ?? weixinRequest;
    this.feishu = deps.feishu ?? feishuCli;
    try {
      if (existsSync(this.file)) {
        const data = JSON.parse(deps.decrypt(readFileSync(this.file)));
        if (
          data.version !== 1 ||
          !Array.isArray(data.records) ||
          !Array.isArray(data.activities) ||
          data.records.length > 20
        )
          throw new Error();
        for (const r of data.records) {
          ID.parse(r.id);
          ID.parse(r.generation);
          nameSchema.parse(r.name);
          targetKindSchema.optional().parse(r.targetKind);
          if (!['weixin', 'feishu'].includes(r.kind) || !Array.isArray(r.observed) || !Array.isArray(r.received))
            throw new Error();
          if (r.credentials) {
            weixinBaseUrl(r.credentials.baseUrl);
            if (![r.credentials.token, r.credentials.userId, r.credentials.botId].every((v) => validText(v)))
              throw new Error();
          }
        }
        this.data = data;
        this.mutate((next) => {
          for (const r of next.records) {
            // Keep previously selected profiles and verified bots in their original CLI environment.
            if (r.kind === 'feishu' && !r.bot && !r.profile) r.cliWorkspace = 'local';
            if (r.kind === 'feishu' && !r.chatId && !r.peerOpenId) {
              r.enabled = false;
              r.verifiedChat = false;
              delete r.pairingCode;
              r.error = undefined;
            }
            if (r.kind !== 'weixin' || r.remainingPushes !== undefined) continue;
            const since = next.activities.findLastIndex(a => a.connectionId === r.id && a.direction === 'in');
            const used = next.activities.slice(since + 1).filter(a => a.connectionId === r.id &&
              a.direction === 'out' && ['sent', 'sending', 'unknown'].includes(a.status)).length;
            r.remainingPushes = r.credentials?.context && since >= 0 ? Math.max(0, WEIXIN_PUSH_LIMIT - used) : 0;
          }
          for (const a of next.activities) {
            if (a.status === 'sending') {
              a.status = 'unknown';
              a.error = '发送期间应用退出，请在对方会话核对结果。';
            }
            if (a.direction === 'in' && a.status === 'pending') {
              a.status = a.commandStarted ? 'unknown' : 'failed';
              a.error = a.commandStarted
                ? '指令处理期间应用退出，结果未确认；不会重新执行，请核对会话状态。'
                : '应用重启后等待手动重试接收。';
              if (a.commandStarted) a.retryable = false;
            }
          }
        });
      }
        this.repairArchivedBindings();
    } catch {
      this.fatal = '无法读取连接凭据，连接功能已暂停。请通过日志联系开发者，原文件已保留。';
      deps.log?.('connections.storage_failed', {});
    }
  }
  snapshot(): ConnectionsSnapshot {
    return {
      records: this.data.records.map((r) => {
        const login = this.logins.get(r.id);
        const error = this.targetError(r.conversationId, r.targetKind) ?? r.error;
        return {
          id: r.id,
          kind: r.kind,
          name: r.name,
          conversationId: r.conversationId,
          targetKind: r.targetKind ?? 'chat',
          enabled: r.enabled,
          status:
            login && !terminalLogin(login.status)
              ? 'connecting'
              : !(r.credentials || r.bot)
                ? 'draft'
                : !r.enabled
                  ? 'paused'
                  : r.authExpired
                    ? 'expired'
                    : error
                      ? 'error'
                      : 'connected',
          activated: !!(r.credentials?.context || r.verifiedChat),
          account: r.credentials?.userId ?? r.bot?.name,
          mode: r.mode, chatId: r.chatId ?? r.peerOpenId,
          remainingPushes: r.kind === 'weixin' ? r.remainingPushes ?? 0 : undefined,
          error,
          createdAt: r.createdAt,
          lastReceivedAt: r.lastReceivedAt,
          lastSentAt: r.lastSentAt,
          login: login
            ? {
                status: login.status,
                message: login.message,
                expiresAt: login.expiresAt,
                feishuStage: login.feishuStage,
                qrImage: login.qrImage,
                url: login.url,
                verifying: login.status === 'need_verifycode' && (login.busy || !!login.code),
              }
            : undefined,
        };
      }),
      activities: this.data.activities
        .slice(-200)
        .reverse()
        .map(({ generation, sourceKey, sourceMessageId, command, commandStarted, ...a }) => a),
      error: this.fatal || undefined,
    };
  }
  private mutate<T>(fn: (data: Data) => T): T {
    if (this.fatal) throw new Error(this.fatal);
    const next = structuredClone(this.data);
    const result = fn(next);
    const retained = new Set(
      next.activities
        .filter((a) => !['pending', 'sending'].includes(a.status))
        .slice(-200)
        .map((a) => a.id),
    );
    next.activities = next.activities.filter(
      (a) => ['pending', 'sending'].includes(a.status) || retained.has(a.id),
    );
    try {
      mkdirSync(join(this.store.root, 'config'), { recursive: true });
      writeFileSync(`${this.file}.tmp`, this.deps.encrypt(JSON.stringify(next)), { mode: 0o600 });
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      this.fatal = '连接记录保存失败，已暂停收发。请检查日志和磁盘后重启。';
      this.stop();
      this.deps.log?.('connections.storage_failed', {});
      this.emit('changed');
      throw new Error(this.fatal);
    }
    this.data = next;
    this.emit('changed');
    return result;
  }
  private record(id: string) {
    const r = this.data.records.find((r) => r.id === id);
    if (!r) throw new Error('连接不存在');
    return r;
  }
  private targetError(id: string, kind: ConnectionTargetKind = 'chat') {
    if (kind === 'acp') {
      if (!id || !this.store.state.terminals.some(t => t.id === id)) return '绑定的桌面端会话已删除，请更换会话。';
      if (!this.deps.acp?.isOpen(id)) return '请在「终端与桌面端」打开绑定的桌面端会话并连接 ACP。';
    } else if (!this.store.state.conversations.some(c => c.id === id && !c.archivedAt && !c.scheduleId)) {
      return '请选择未归档的普通会话。';
    }
  }
  private requireTarget(id: string, kind?: ConnectionTargetKind) {
    const error = this.targetError(id, kind);
    if (error) throw new Error(error);
  }
  private bindCommand(r: StoredConnection, text: string) {
    if (r.targetKind === 'acp') return text.trim().toLowerCase() === '/stop' ? { kind: 'stop' } as const : undefined;
    return bindConnectionCommand(this.store.state, r.conversationId, text);
  }
  private lastSeq(id: string) {
    return Math.max(0, ...this.store.state.messages.filter((m) => m.conversationId === id).map((m) => m.seq));
  }
  canReceive(connectionId: string, activityId: string) {
    const r = this.data.records.find((r) => r.id === connectionId);
    const a = this.data.activities.find((a) => a.id === activityId && a.status === 'pending');
    return (
      !!r &&
      !!a &&
      !this.stopped &&
      !this.fatal &&
      !!this.usable(r) &&
      a.generation === r.generation &&
      a.conversationId === r.conversationId
    );
  }
  start() {
    if (this.timer || this.fatal) return;
    this.stopped = false;
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref();
  }
  repairArchivedBindings() {
    const stale = this.data.records.filter(record => record.conversationId && (record.targetKind === 'acp'
      ? !this.store.state.terminals.some(t => t.id === record.conversationId)
      : !this.store.state.conversations.some(chat => chat.id === record.conversationId && !chat.archivedAt && !chat.scheduleId)));
    if (!stale.length) return;
    const destinations = this.store.mutate((state) => {
      const result = new Map<string, string>();
      for (const record of stale) {
        const old = record.targetKind === 'acp' ? undefined : state.conversations.find(chat => chat.id === record.conversationId);
        const usable = old?.members.some((id) => state.agents.some((agent) => agent.id === id && !agent.deleted));
        result.set(record.id, old && !old.scheduleId && usable ? successorConversation(state, old).id : '');
      }
      return result;
    });
    for (const record of stale) {
      this.polling.get(record.id)?.abort();
      this.sending.get(record.id)?.abort();
      this.nextPoll.delete(record.id);
    }
    this.mutate((data) => {
      for (const record of data.records) {
        if (!destinations.has(record.id)) continue;
        record.conversationId = destinations.get(record.id)!;
        if (!record.conversationId) record.enabled = false;
        record.generation = randomUUID();
        record.enabledAt = Date.now();
        record.minSeq = this.lastSeq(record.conversationId);
        record.observed = [];
        delete record.error;
        for (const activity of data.activities) {
          if (activity.connectionId === record.id && activity.status === 'pending') {
            activity.status = 'cancelled';
            activity.error = record.targetKind === 'acp' ? '原桌面端会话已删除' : '原会话已归档';
          }
        }
      }
    });
  }
  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
    for (const controller of [...this.polling.values(), ...this.sending.values()]) controller.abort();
    for (const login of this.logins.values()) login.controller.abort();
    this.logins.clear();
  }
  clear() {
    this.stop();
    rmSync(this.file, { force: true });
    rmSync(`${this.file}.tmp`, { force: true });
    this.data = { version: 1, records: [], activities: [] };
    this.fatal = '';
    this.emit('changed');
    this.start();
  }
  async call(method: string, raw: unknown): Promise<unknown> {
    if (method === 'connection.list') return this.snapshot();
    if (this.fatal) throw new Error(this.fatal);
    if (method === 'connection.feishu.check') return this.feishu.check();
    if (method === 'connection.feishu.install') {
      const part = z.enum(['cli', 'im']).parse(raw);
      if (this.installing) throw new Error('安装进行中，请稍后重新检测。');
      this.installing = this.feishu.install(part);
      try { return await this.installing; } finally { this.installing = undefined; }
    }
    if (method === 'connection.create') {
      const base = { name: nameSchema, conversationId: z.string().min(1), targetKind: targetKindSchema.default('chat') };
      const p = z.union([
        z.object({ ...base, kind: z.literal('weixin') }).strict(),
        z.object({ ...base, kind: z.literal('feishu'), mode: z.enum(['p2p', 'group']),
          profile: z.string().trim().min(1).max(256).optional(), chatId: z.string().trim().regex(/^(oc|ou)_[\w-]{1,128}$/).optional() }).strict()
          .refine(p => p.mode === 'p2p' || p.chatId?.startsWith('oc_'), '群聊需要 oc_ 开头的会话 ID'),
      ]).parse(raw);
      if (p.kind === 'feishu') {
        const env = await this.feishu.check();
        if (!env.node || !env.cli || !env.im) throw new Error('请先完成飞书环境检测和安装。');
      }
      this.requireTarget(p.conversationId, p.targetKind);
      if (this.data.records.length >= 20) throw new Error('最多保存 20 个连接，请先移除闲置连接');
      const r: StoredConnection = {
        ...p,
        ...(p.kind === 'feishu' && { cliWorkspace: 'local' }),
        id: randomUUID(),
        enabled: false,
        generation: randomUUID(),
        minSeq: this.lastSeq(p.conversationId),
        enabledAt: Date.now(),
        observed: [],
        received: [],
        createdAt: Date.now(),
      };
      if (p.kind === 'feishu' && p.chatId?.startsWith('ou_')) {
        r.peerOpenId = p.chatId;
        delete r.chatId;
      }
      this.mutate((d) => d.records.push(r));
      this.deps.log?.('connection.created', { connectionId: r.id, kind: r.kind });
      return r.id;
    }
    if (method === 'connection.update') {
      const p = z
        .object({
          id: ID,
          name: nameSchema.optional(),
          conversationId: z.string().min(1).optional(),
          targetKind: targetKindSchema.optional(),
          enabled: z.boolean().optional(),
          chatId: z.string().trim().regex(/^oc_[\w-]{1,128}$/).optional(),
        })
        .strict()
        .parse(raw);
      const old = this.record(p.id);
      if (p.chatId && (old.kind !== 'feishu' || old.enabled || this.polling.has(old.id) || old.chatId))
        throw new Error('请先暂停待绑定的飞书私聊连接。');
      if (p.targetKind && !p.conversationId) throw new Error('请选择绑定会话');
      const targetKind = p.conversationId ? (p.targetKind ?? 'chat') : old.targetKind;
      const changingTarget = !!p.conversationId && (p.conversationId !== old.conversationId || targetKind !== (old.targetKind ?? 'chat'));
      if (p.conversationId || p.enabled) this.requireTarget(p.conversationId ?? old.conversationId, targetKind);
      if (p.enabled && (!(old.credentials || old.bot) || (old.kind === 'feishu' && !old.verifiedChat)))
        throw new Error('请先完成机器人连接');
      if (changingTarget && old.enabled)
        throw new Error('请先暂停连接，再更换绑定会话');
      const login = this.logins.get(p.id);
      if (login && !terminalLogin(login.status) && changingTarget)
        throw new Error('请先取消扫码再更换会话');
      if (p.enabled === false) {
        this.polling.get(p.id)?.abort();
        this.sending.get(p.id)?.abort();
      }
      this.mutate((d) => {
        const r = d.records.find((r) => r.id === p.id)!;
        if (p.name) r.name = p.name;
        if (p.chatId) { r.chatId = p.chatId; r.verifiedChat = false; delete r.pairingCode; }
        if (p.conversationId) {
          r.conversationId = p.conversationId;
          r.targetKind = targetKind;
        }
        if (p.enabled !== undefined) r.enabled = p.enabled;
        if (p.conversationId !== undefined || p.enabled !== undefined) {
          if (changingTarget || r.targetKind === 'acp') r.generation = randomUUID();
          r.minSeq = this.lastSeq(r.conversationId);
          r.enabledAt = Date.now();
          r.observed = [];
          for (const a of d.activities)
            if (a.connectionId === r.id && a.status === 'pending') {
              a.status = 'cancelled';
              a.error = '连接配置已变更，待处理消息已取消。';
            }
        }
      });
      this.nextPoll.delete(p.id);
      this.deps.log?.('connection.updated', { connectionId: p.id, enabled: p.enabled });
      return true;
    }
    if (method === 'connection.remove') {
      const id = ID.parse(raw);
      this.record(id);
      this.cancelLogin(id);
      this.polling.get(id)?.abort();
      this.sending.get(id)?.abort();
      this.mutate((d) => {
        d.records = d.records.filter((r) => r.id !== id);
        d.activities = d.activities.filter((a) => a.connectionId !== id);
      });
      this.deps.log?.('connection.removed', { connectionId: id });
      return true;
    }
    if (method === 'connection.login') return this.beginLogin(ID.parse(raw));
    if (method === 'connection.cancelLogin') {
      this.cancelLogin(ID.parse(raw));
      return true;
    }
    if (method === 'connection.verify') {
      const p = z
        .object({
          id: ID,
          code: z
            .string()
            .trim()
            .regex(/^\d{1,12}$/),
        })
        .strict()
        .parse(raw);
      const login = this.logins.get(p.id);
      if (!login || login.status !== 'need_verifycode' || login.busy || login.code)
        throw new Error('当前无需验证码，或正在验证');
      login.code = p.code;
      login.next = 0;
      this.emit('changed');
      return true;
    }
    if (method === 'connection.retry') {
      const id = ID.parse(raw);
      const a = this.data.activities.find((a) => a.id === id);
      if (!a || a.status !== 'failed' || a.retryable === false)
        throw new Error('只能重试明确失败的消息。发送结果未知时，请在对方会话核对。');
      const r = this.record(a.connectionId);
      if (
        !r.enabled ||
        r.authExpired ||
        r.generation !== a.generation ||
        r.conversationId !== a.conversationId
      )
        throw new Error('连接已暂停、失效或已重新绑定，不能重试旧消息');
      this.mutate((d) => {
        const a = d.activities.find((a) => a.id === id)!;
        a.status = 'pending';
        a.error = undefined;
        a.createdAt = Date.now();
      });
      return true;
    }
    throw new Error('不支持的连接操作');
  }
  private cancelLogin(id: string) {
    this.logins.get(id)?.controller.abort();
    this.logins.delete(id);
    this.emit('changed');
  }
  private async beginLogin(id: string) {
    const r = this.record(id);
    this.requireTarget(r.conversationId, r.targetKind);
    this.cancelLogin(id);
    this.polling.get(id)?.abort();
    this.sending.get(id)?.abort();
    this.mutate((d) => {
      const r = d.records.find((r) => r.id === id)!;
      r.enabled = false;
      for (const a of d.activities)
        if (a.connectionId === id && a.status === 'pending') a.status = 'cancelled';
    });
    const login: Login = {
      status: 'creating',
      feishuStage: r.kind === 'feishu' ? 'bot' : undefined,
      message: r.kind === 'feishu' ? '正在检查机器人配置…' : '正在获取微信二维码…',
      expiresAt: Date.now() + 300000,
      baseUrl: WEIXIN_BASE_URL,
      busy: true,
      controller: new AbortController(),
      next: 0,
    };
    this.logins.set(id, login);
    this.emit('changed');
    if (r.kind === 'feishu') {
      void this.configureFeishu(r, login);
      return true;
    }
    try {
      const result = await this.request(WEIXIN_BASE_URL, '/ilink/bot/get_bot_qrcode?bot_type=3', {
        body: { local_token_list: [] },
        signal: login.controller.signal,
      });
      if (this.logins.get(id) !== login || login.controller.signal.aborted) return false;
      if (!validText(result.qrcode, 4096)) throw new WeixinError('微信未返回有效二维码');
      login.qrcode = result.qrcode;
      login.qrImage = qrImage(result.qrcode_img_content);
      login.status = 'wait';
      login.message = '使用微信扫码，并在手机上确认连接。';
      return true;
    } catch (error) {
      if (this.logins.get(id) === login) {
        login.status = 'failed';
        login.message = error instanceof Error ? error.message : '二维码获取失败';
        this.deps.log?.('connection.login_failed', { connectionId: id });
      }
      return false;
    } finally {
      login.busy = false;
      this.emit('changed');
    }
  }
  private feishuFor(record: StoredConnection) {
    return record.cliWorkspace === 'local' ? this.feishu : this.deps.feishu ?? inheritedFeishuCli;
  }
  private async configureFeishu(record: StoredConnection, login: Login) {
    const signal = login.controller.signal;
    const cli = this.feishuFor(record);
    try {
      const env = await cli.check();
      if (!env.node || !env.cli || !env.im) throw new Error('请在飞书环境检测中安装缺少的组件。');
      if (record.mode === 'group' && !record.chatId) throw new Error('请填写飞书群会话 ID。');
      const profile = record.profile ?? 'yispace-' + record.id;
      const { peerOpenId, ...bot } = await cli.configure(profile, signal, (stage, url) => {
        if (signal.aborted || (login.feishuStage === stage && login.url === url)) return;
        login.feishuStage = stage;
        login.url = url;
        login.qrImage = url ? qrImage(url) : undefined;
        login.expiresAt = Date.now() + 300000;
        login.status = url ? 'wait' : 'creating';
        login.message = stage === 'bot' ? '使用飞书扫码，确认机器人配置。'
          : url ? '用接收私聊的飞书账号扫码并确认。' : '正在检查私聊账号授权…';
        this.emit('changed');
      }, !!record.profile || !!env.profiles?.some(p => p.name === profile), !record.chatId && !record.peerOpenId);
      const recipient = record.peerOpenId ?? peerOpenId;
      if (!record.chatId && !recipient) throw new Error('飞书未确认私聊用户身份，请重新连接。');
      signal.throwIfAborted();
      login.feishuStage = 'binding';
      login.url = undefined;
      login.qrImage = undefined;
      login.status = 'creating';
      login.message = record.mode === 'group' ? '正在连接飞书群聊…' : '正在绑定飞书私聊…';
      this.emit('changed');
      const chatId = record.chatId ?? await cli.send(profile, recipient!,
        'YiSpace 正在绑定此私聊。完成后，可在这里与绑定的 AI 会话交流。', record.id, signal);
      if (!chatId || !/^oc_[\w-]+$/.test(chatId)) throw new Error('飞书未返回有效的会话 ID，请重新连接。');
      if (record.chatId && !(record.mode === 'p2p' && record.verifiedChat && record.bot?.botId === bot.botId)) {
        const mode = await cli.groupMode(profile, chatId, signal);
        if ((record.mode === 'group' ? !['group','topic'].includes(mode ?? '') : mode !== 'p2p'))
          throw new Error('飞书会话类型与所选类型不一致，请核对会话 ID。');
      }
      const connectedAt = Date.now();
      await cli.history(profile, chatId, record.mode!, connectedAt - 1000, connectedAt, signal, () => {});
      signal.throwIfAborted();
      this.requireTarget(record.conversationId, record.targetKind);
      this.mutate(d => {
        const r = d.records.find(r => r.id === record.id)!;
        if (d.records.some(other => other.id !== r.id && other.bot?.botId === bot.botId && other.chatId === chatId))
          throw new Error('同一机器人和飞书会话已绑定其他连接。');
        const sameBot = r.bot?.botId === bot.botId;
        r.bot = bot;
        r.chatId = chatId;
        r.verifiedChat = true;
        delete r.pairingCode;
        r.historyThrough = connectedAt;
        r.generation = randomUUID();
        r.enabled = true;
        r.authExpired = false;
        r.error = undefined;
        r.enabledAt = connectedAt;
        r.minSeq = this.lastSeq(r.conversationId);
        r.observed = [];
        if (!sameBot) r.received = [];
      });
      this.nextPoll.delete(record.id);
      login.status = 'confirmed';
      login.message = record.mode === 'group' ? '飞书机器人身份已验证' : '飞书私聊已连接';
    } catch (error) {
      if (signal.aborted) return;
      login.status = 'failed';
      login.message = error instanceof Error ? error.message : '飞书配置失败，请重试。';
    } finally {
      login.busy = false;
      login.qrImage = undefined;
      login.url = undefined;
      this.emit('changed');
    }
  }

  private feishuEvent(record: StoredConnection, event: FeishuEvent) {
    const r = this.data.records.find(r => r.id === record.id && r.generation === record.generation);
    if (!r || !this.usable(r) ||
      event.sender_type !== 'user' || !/^ou_[\w-]+$/.test(event.sender_id) ||
      !/^oc_[\w-]+$/.test(event.chat_id) || !validText(event.message_id, 512) ||
      r.mode !== event.chat_type || (r.chatId && r.chatId !== event.chat_id) ||
      Number(event.create_time) < r.enabledAt || r.received.includes(event.message_id)) return;
    const group = r.mode === 'group';
    const mention = event.mentions?.find(m => m.id === r.bot?.botId);
    if (group && !mention) return;
    let text = event.message_type === 'text' && typeof event.content === 'string' ? event.content.trim() : '';
    if (mention?.key) text = text.replace(mention.key, '').trim();
    if (mention?.name && text.startsWith('@' + mention.name)) text = text.slice(mention.name.length + 1).trim();
    this.mutate(d => {
      const current = d.records.find(item => item.id === r.id)!;
      if (!current.verifiedChat) current.minSeq = this.lastSeq(r.conversationId);
      current.chatId = event.chat_id;
      current.verifiedChat = true;
      current.pairingCode = undefined;
      current.received = [...current.received.slice(-1999), event.message_id];
      current.lastReceivedAt = Date.now();
      current.error = undefined;
      const sourceKey = [r.id, r.generation, event.message_id].join(':');
      const supported = !!text && text.length <= 64000;
      const overflow = d.activities.filter(a => a.status === 'pending').length >= 200;
      d.activities.push({
        id: messageId(sourceKey), sourceKey, connectionId: r.id, conversationId: r.conversationId,
        generation: r.generation, direction: 'in', status: supported && !overflow ? 'pending' : 'failed',
        text: text.slice(0, 64000) || '[飞书非文字消息]', retryable: supported,
        command: supported ? this.bindCommand(r, text) : undefined,
        error: !supported ? '请使用文字消息，长消息请分段发送。' : overflow ? '待处理消息过多，请稍后重试。' : undefined,
        createdAt: Date.now(),
      });
    });
  }
  private async pollLogin(id: string, login: Login) {
    login.busy = true;
    const code = login.code;
    login.code = undefined;
    try {
      const query = new URLSearchParams({ qrcode: login.qrcode!, ...(code ? { verify_code: code } : {}) });
      const result = await this.request(login.baseUrl, `/ilink/bot/get_qrcode_status?${query}`, {
        timeoutMs: 35000,
        signal: login.controller.signal,
      });
      if (this.logins.get(id) !== login || login.controller.signal.aborted || login.expiresAt <= Date.now())
        return;
      if (result.status === 'confirmed') {
        if (![result.bot_token, result.ilink_bot_id, result.ilink_user_id].every((v) => validText(v)))
          throw new WeixinError('微信登录响应缺少凭据，请重新扫码');
        const old = this.record(id);
        if (old.credentials && old.credentials.userId !== result.ilink_user_id)
          throw new WeixinError('请使用原微信重新连接，其他微信请新增连接');
        if (
          this.data.records.some(
            (r) =>
              r.id !== id &&
              r.credentials &&
              (r.credentials.userId === result.ilink_user_id || r.credentials.botId === result.ilink_bot_id),
          )
        )
          throw new WeixinError('该微信已在另一个连接中，请使用现有连接更换会话');
        const baseUrl = weixinBaseUrl(result.baseurl || login.baseUrl);
        this.requireTarget(old.conversationId, old.targetKind);
        this.mutate((d) => {
          const r = d.records.find((r) => r.id === id)!;
          r.credentials = {
            token: result.bot_token,
            userId: result.ilink_user_id,
            botId: result.ilink_bot_id,
            baseUrl,
            context: '',
            cursor: '',
          };
          r.generation = randomUUID();
          r.enabled = true;
          r.authExpired = false;
          r.error = undefined;
          r.enabledAt = Date.now();
          r.minSeq = this.lastSeq(r.conversationId);
          r.observed = [];
          r.received = [];
          r.remainingPushes = 0;
        });
        login.status = 'confirmed';
        login.message = '微信已连接。在微信中给机器人发送第一条消息，即可开始对话。';
        login.qrImage = undefined;
        this.nextPoll.delete(id);
        this.deps.log?.('connection.connected', { connectionId: id });
      } else if (result.status === 'scaned_but_redirect') {
        if (!validText(result.redirect_host, 255) || /[/:@?#]/.test(result.redirect_host))
          throw new WeixinError('微信登录跳转地址无效');
        login.baseUrl = weixinBaseUrl(`https://${result.redirect_host}`);
        login.status = 'scaned';
        login.message = '已扫码，等待微信确认…';
      } else if (result.status === 'need_verifycode') {
        login.status = 'need_verifycode';
        login.message = code
          ? '验证数字未通过，请重新输入手机显示的数字。'
          : '请输入手机微信显示的验证数字。';
      } else if (result.status === 'wait') {
        login.status = 'wait';
        login.message = '等待微信扫码。';
      } else if (result.status === 'scaned') {
        login.status = 'scaned';
        login.message = '已扫码，请在手机微信确认。';
      } else if (result.status === 'expired') {
        login.status = 'expired';
        login.message = '二维码已过期，请重新获取。';
        login.qrImage = undefined;
      } else {
        login.status = 'failed';
        login.message =
          result.status === 'binded_redirect'
            ? '微信提示已绑定，请重新扫码或使用已有连接。'
            : '微信未完成验证，请稍后重新扫码。';
      }
    } catch (error) {
      if (this.logins.get(id) !== login || login.controller.signal.aborted) return;
      if (error instanceof WeixinError && error.timeout) {
        if (code) {
          login.status = 'scaned';
          login.message = '验证码已提交，正在查询确认结果…';
        }
      } else {
        login.status = 'failed';
        login.message = error instanceof Error ? error.message : '微信扫码失败';
        this.deps.log?.('connection.login_failed', { connectionId: id });
      }
    } finally {
      login.busy = false;
      login.next = Date.now() + 1500;
      this.emit('changed');
    }
  }
  tick() {
    if (this.stopped || this.fatal) return;
    for (const [id, login] of this.logins) {
      if (terminalLogin(login.status)) continue;
      if (login.expiresAt <= Date.now()) {
        login.controller.abort();
        login.status = 'expired';
        login.qrImage = undefined;
        login.message = '二维码已过期，请重新获取。';
        this.emit('changed');
      } else if (
        !login.busy &&
        login.next <= Date.now() &&
        (['wait', 'scaned'].includes(login.status) || login.code)
      )
        void this.pollLogin(id, login).catch((error) => this.backgroundFailure(error));
    }
    try {
      this.collect();
    } catch {
      return;
    }
    for (const r of this.data.records) {
      if (!this.usable(r)) continue;
      if (!this.polling.has(r.id) && (this.nextPoll.get(r.id) ?? 0) <= Date.now())
        void this.pollAccount(r).catch((error) => this.backgroundFailure(error));
      const stop = this.data.activities.find(
        (a) =>
          a.connectionId === r.id &&
          a.direction === 'in' &&
          a.status === 'pending' &&
          a.command?.kind === 'stop',
      );
      if (stop && !this.stopping.has(r.id))
        void this.receive(r, stop).catch((error) => this.backgroundFailure(error));
      const incoming = this.data.activities.find(
        (a) => a.connectionId === r.id && a.direction === 'in' && a.status === 'pending',
      );
      if (incoming && !this.receiving.has(r.id) && !this.stopping.has(r.id))
        void this.receive(r, incoming).catch((error) => this.backgroundFailure(error));
      const outgoing = this.data.activities.find(
        (a) => a.connectionId === r.id && a.direction === 'out' && a.status === 'pending',
      );
      const canSend = r.kind === 'feishu' ? r.verifiedChat : r.credentials?.context && (r.remainingPushes ?? 0) > 0;
      if (outgoing && canSend && !this.sending.has(r.id))
        void this.deliver(r, outgoing).catch((error) => this.backgroundFailure(error));
    }
  }
  private usable(r: StoredConnection) {
    return (
      r.enabled &&
      (r.credentials || r.bot) &&
      !r.authExpired &&
      !this.targetError(r.conversationId, r.targetKind)
    );
  }
  private backgroundFailure(error: unknown) {
    this.deps.log?.('connections.background_failed', errorContext(error));
  }
  private async pollAccount(record: StoredConnection) {
    const controller = new AbortController();
    this.polling.set(record.id, controller);
    try {
      if (record.kind === 'feishu') {
        if (!record.chatId) throw new Error('请暂停连接并填写飞书私聊会话 ID。');
        const until = Date.now();
        const since = Math.max(record.enabledAt, (record.historyThrough ?? record.enabledAt) - 2000);
        await this.feishuFor(record).history(record.profile ?? 'yispace-' + record.id, record.chatId, record.mode!, since, until, controller.signal, event => {
          if (!controller.signal.aborted) this.feishuEvent(record, event);
        });
        const current = this.data.records.find(r => r.id === record.id);
        if (!controller.signal.aborted && current?.generation === record.generation && this.usable(current)) {
          // Persist idle checkpoints once per minute. Incoming messages are saved immediately.
          if (current.error || Math.floor((current.historyThrough ?? 0) / 60000) !== Math.floor(until / 60000))
            this.mutate(d => { const r = d.records.find(r => r.id === record.id)!; r.historyThrough = until; delete r.error; });
          else current.historyThrough = until;
          this.nextPoll.set(record.id, Date.now() + 5000);
        }
        return;
      }
      const credentials = record.credentials!;
      const result = await this.request(credentials.baseUrl, '/ilink/bot/getupdates', {
        token: credentials.token,
        body: { get_updates_buf: credentials.cursor },
        timeoutMs: 35000,
        signal: controller.signal,
      });
      const current = this.data.records.find((r) => r.id === record.id && r.generation === record.generation);
      if (controller.signal.aborted || !current || !this.usable(current)) return;
      if (result.msgs !== undefined && (!Array.isArray(result.msgs) || result.msgs.length > 1000))
        throw new WeixinError('微信返回的消息格式无效');
      const messages = (result.msgs ?? []).filter(
        (m: any) => m?.from_user_id === credentials.userId && m.message_type === 1 && !m.group_id,
      );
      // A full outbound queue can only drain after we accept the owner's next reply.
      if (this.data.activities.filter((a) => a.direction === 'in' && a.status === 'pending').length >= 200 && messages.length)
        throw new WeixinError('待接收消息过多，稍后继续接收。');
      const cursor = validText(result.get_updates_buf, 131072) ? result.get_updates_buf : credentials.cursor;
      if (cursor !== credentials.cursor || messages.length || current.error)
        this.mutate((d) => {
          const r = d.records.find((r) => r.id === record.id)!;
          r.credentials!.cursor = cursor;
          r.error = undefined;
          for (const m of messages) {
            const remoteId = String(m.message_id ?? m.client_id ?? '');
            if (!remoteId || remoteId.length > 512 || r.received.includes(remoteId)) continue;
            r.received.push(remoteId);
            r.received = r.received.slice(-2000);
            if (typeof m.create_time_ms === 'number' && m.create_time_ms < r.enabledAt) continue;
            if (validText(m.context_token)) r.credentials!.context = m.context_token;
            r.remainingPushes = WEIXIN_PUSH_LIMIT;
            r.quotaEpoch = remoteId;
            const text = Array.isArray(m.item_list)
              ? m.item_list
                  .filter((i: any) => i.type === 1 && typeof i.text_item?.text === 'string')
                  .map((i: any) => i.text_item.text)
                  .join('\n')
                  .trim()
              : '';
            const sourceKey = `${r.id}:${r.generation}:${remoteId}`;
            d.activities.push({
              id: messageId(sourceKey),
              connectionId: r.id,
              conversationId: r.conversationId,
              generation: r.generation,
              sourceKey,
              direction: 'in',
              status: text && text.length <= 64000 ? 'pending' : 'failed',
              retryable: !!text && text.length <= 64000,
              text: text.slice(0, 64000) || '[微信非文字消息]',
              command: this.bindCommand(r, text),
              error: !text
                ? '目前支持文字消息，图片和文件请在桌面会话中发送。'
                : text.length > 64000
                  ? '文字过长，请分段发送。'
                  : undefined,
              createdAt: Date.now(),
            });
            r.lastReceivedAt = Date.now();
          }
        });
      this.nextPoll.set(record.id, Date.now() + 2000);
    } catch (error) {
      if (!controller.signal.aborted && !(error instanceof WeixinError && error.timeout))
        this.connectionError(record, error);
      this.nextPoll.set(record.id, Date.now() + 15000);
    } finally {
      if (this.polling.get(record.id) === controller) this.polling.delete(record.id);
    }
  }
  private connectionError(record: StoredConnection, error: unknown) {
    const current = this.data.records.find((r) => r.id === record.id && r.generation === record.generation);
    if (!current || this.fatal) return;
    const message = error instanceof Error ? error.message : '连接发生错误';
    if (current.error === message) return;
    this.mutate((d) => {
      const r = d.records.find((r) => r.id === record.id)!;
      r.error = message;
      if (error instanceof WeixinError && error.auth) r.authExpired = true;
    });
    this.deps.log?.('connection.error', {
      connectionId: record.id,
      authExpired: error instanceof WeixinError && error.auth,
    });
  }
  private async receive(r: StoredConnection, activity: Activity) {
    const stopping = activity.command?.kind === 'stop';
    const processing = stopping ? this.stopping : this.receiving;
    processing.add(r.id);
    try {
      if (activity.generation !== r.generation || activity.conversationId !== r.conversationId)
        throw new Error('绑定已变化，旧消息未投递');
      if (activity.command) {
        if (!this.canReceive(r.id, activity.id)) return;
        if (activity.commandStarted) return;
        this.mutate((d) => {
          const a = d.activities.find((a) => a.id === activity.id)!;
          a.commandStarted = true;
          a.retryable = false;
          if (stopping) {
            // Cancel older unconsumed input, including an in-flight attachment preparation.
            // canReceive checks this durable status before Scheduler.send is allowed.
            const index = d.activities.findIndex((a) => a.id === activity.id);
            for (const prior of d.activities.slice(0, index))
              if (prior.connectionId === r.id && prior.direction === 'in' && prior.status === 'pending') {
                prior.status = 'cancelled';
                prior.retryable = false;
                prior.error = '已被 /stop 停止，未继续投递';
              }
          }
        });
        let reply: string;
        try {
          if (r.targetKind === 'acp' && stopping && this.deps.acp) {
            await this.deps.acp.stop(r.conversationId, () => this.canReceive(r.id, activity.id));
            reply = '已请求停止当前 ACP 执行，并清空待执行指令。';
          } else reply =
            activity.command && this.deps.command
              ? await this.deps.command({
                  conversationId: r.conversationId,
                  command: activity.command,
                  clientId: activity.id,
                  connectionId: r.id,
                })
              : '旧指令未执行，发送 /stop 可立即停止。';
        } catch {
          reply =
            '本指令未能完成：请求可能已被处理、已停止或正在排队。请核对最新状态；不会转为普通 AI 消息或自动重复执行。';
          this.deps.log?.('connection.command_failed', {
            connectionId: r.id,
            conversationId: r.conversationId,
          });
        }
        this.mutate((d) => {
          const a = d.activities.find((a) => a.id === activity.id);
          const current = d.records.find((record) => record.id === r.id);
          if (
            !a ||
            a.status === 'cancelled' ||
            !current ||
            !this.usable(current) ||
            current.generation !== activity.generation ||
            current.conversationId !== activity.conversationId ||
            this.stopped
          )
            return;
          a.status = 'sent';
          a.finishedAt = Date.now();
          d.activities.push({
            id: messageId(`${activity.id}:reply`),
            connectionId: r.id,
            conversationId: r.conversationId,
            generation: r.generation,
            sourceKey: `${activity.id}:reply`,
            direction: 'out',
            status: 'pending',
            text: reply,
            createdAt: Date.now(),
          });
        });
        return;
      }
      if (r.targetKind === 'acp') {
        if (!this.deps.acp || !this.canReceive(r.id, activity.id)) return;
        // A crash after submission cannot be reconciled against an ACP client message ID.
        this.mutate(d => { d.activities.find(a => a.id === activity.id)!.commandStarted = true; });
        const connectionId = r.id;
        await this.deps.acp.send(r.conversationId, activity.text, () => this.canReceive(connectionId, activity.id), text => {
          const current = this.data.records.find(item => item.id === connectionId);
          if (this.stopped || this.fatal || !current || current.generation !== activity.generation ||
            current.targetKind !== 'acp' || current.conversationId !== activity.conversationId || !this.usable(current)) return;
          const key = 'acp:' + activity.id;
          if (!current.observed.includes(key)) this.queueReplies([{ id: current.id, key, text }]);
        });
      } else if (!this.store.state.messages.some((m) => m.id === activity.id))
        await this.deps.receive({
          conversationId: r.conversationId,
          text: activity.text,
          clientId: activity.id,
          source: { kind: r.kind, connectionId: r.id },
        });
      this.finish(activity.id, 'sent');
    } catch {
      this.finish(activity.id, 'failed', '未能送入会话，请检查模型配置、会话状态和日志，然后重试。');
      this.deps.log?.('connection.receive_failed', { connectionId: r.id, conversationId: r.conversationId });
    } finally {
      processing.delete(r.id);
    }
  }
  private finish(id: string, status: Activity['status'], error?: string) {
    if (this.fatal || !this.data.activities.some((a) => a.id === id)) return;
    if (this.data.activities.find((a) => a.id === id)?.status === 'cancelled' && status !== 'sent') return;
    this.mutate((d) => {
      const a = d.activities.find((a) => a.id === id)!;
      a.status = status;
      a.error = error;
      a.finishedAt = Date.now();
    });
  }
  private collect() {
    const collected: OutboundReply[] = [];
    for (const r of this.data.records) {
      if (r.targetKind === 'acp' || !this.usable(r) || (r.kind === 'feishu' && !r.verifiedChat)) continue;
      const messages = this.store.state.messages.filter(
        (m) => m.conversationId === r.conversationId && m.seq > r.minSeq && m.sender === 'agent',
      );
      const folded = this.store.state.conversations.find((c) => c.id === r.conversationId)?.foldToolCalls;
      const keys = new Set(r.observed);
      for (const m of messages) {
        const interaction = m.interactionId
          ? this.store.state.interactions.find(
              (i) => i.id === m.interactionId && i.kind === 'questions' && i.state === 'pending',
            )
          : undefined;
        const key = m.interactionId
          ? `interaction:${m.interactionId}`
          : m.runId
            ? `run:${m.runId}`
            : `message:${m.id}`;
        if (keys.has(key)) continue;
        if (m.interactionId && !interaction) continue;
        const run = this.store.state.runs.find((run) => run.id === m.runId);
        if (!interaction && run && liveStatuses.includes(run.status)) continue;
        const last =
          interaction || !m.runId
            ? m
            : (messages.findLast(
                (other) =>
                  other.runId === m.runId &&
                  !other.interactionId &&
                  (other.text.trim() || other.attachments.length) &&
                  (!folded || !isToolProcessMessage(other)),
              ) ?? m);
        if (folded && isToolProcessMessage(last)) {
          keys.add(key);
          collected.push({ id: r.id, key });
          continue;
        }
        const imageIds = interaction || r.kind === 'feishu' ? [] : last.attachments.filter((id) => {
          const file = this.store.state.attachments.find((entry) => entry.id === id);
          return file && (file.kind === 'image' || (file.result && /\.(?:png|jpe?g|webp)$/i.test(file.name)));
        });
        const text = interaction
          ? questionNotification(this.store.state, r.conversationId, interaction, m.senderName)
          : `${last.senderName}\n${last.text}${last.attachments.length > imageIds.length ? '\n[包含附件，请在 YiSpace 查看]' : ''}`;
        if (!interaction && !last.text.trim() && !last.attachments.length) continue;
        keys.add(key);
        collected.push({ id: r.id, key, text, sourceMessageId: last.id, imageIds });
      }
    }
    this.queueReplies(collected);
  }
  private queueReplies(collected: OutboundReply[]) {
    if (!collected.length) return;
    this.mutate((d) => {
      let pending = d.activities.filter((a) => ['pending', 'sending'].includes(a.status)).length;
      for (const item of collected) {
        const r = d.records.find((r) => r.id === item.id)!;
        r.observed.push(item.key);
        if (r.targetKind === 'acp' && r.observed.length > 2000) r.observed.shift();
        if (item.text === undefined) continue;
        const chars = Array.from(item.text);
        const parts: { key: string; text: string; imageId?: string }[] = [];
        for (let offset = 0; offset < chars.length; offset += 1800)
          parts.push({ key: String(offset), text: chars.slice(offset, offset + 1800).join('') });
        for (const imageId of item.imageIds ?? []) {
          const name = this.store.state.attachments.find((file) => file.id === imageId)!.name;
          parts.push({ key: `image:${imageId}`, text: `[图片] ${name}`, imageId });
        }
        for (const part of parts) {
          const overflow = pending++ >= 200;
          d.activities.push({
            id: randomUUID(),
            connectionId: r.id,
            conversationId: r.conversationId,
            generation: r.generation,
            sourceKey: `${item.key}:${part.key}`,
            imageId: part.imageId,
            sourceMessageId: item.sourceMessageId,
            direction: 'out',
            status: overflow ? 'failed' : 'pending',
            text: part.text,
            error: overflow ? '待发消息过多，本条未发送。' : undefined,
            createdAt: Date.now(),
          });
        }
      }
    });
  }
  private async deliver(r: StoredConnection, activity: Activity) {
    if (this.store.state.conversations.find((c) => c.id === activity.conversationId)?.foldToolCalls) {
      const [kind, id] = activity.sourceKey.split(':');
      const messages = this.store.state.messages;
      const source = activity.sourceMessageId
        ? messages.find((m) => m.id === activity.sourceMessageId)
        : kind === 'run'
          ? messages.findLast(
              (m) =>
                m.conversationId === activity.conversationId &&
                m.sender === 'agent' &&
                m.runId === id &&
                !m.interactionId &&
                m.text.trim(),
            )
          : kind === 'message'
            ? messages.find((m) => m.id === id)
            : undefined;
      if (source && isToolProcessMessage(source)) {
        this.finish(activity.id, 'cancelled', '该会话已折叠工具消息');
        return;
      }
    }
    if (activity.sourceKey.startsWith('interaction:')) {
      const interactionId = activity.sourceKey.split(':')[1];
      if (
        !this.store.state.interactions.some(
          (i) => i.id === interactionId && i.kind === 'questions' && i.state === 'pending',
        )
      ) {
        this.finish(activity.id, 'cancelled', '请求已处理，不再发送过期问题提醒。');
        return;
      }
    }
    if (
      activity.generation !== r.generation ||
      activity.conversationId !== r.conversationId ||
      Date.now() - activity.createdAt > 86400000
    ) {
      this.finish(activity.id, 'cancelled', '消息已过期或连接已更换，不再补发。');
      return;
    }
    const controller = new AbortController();
    this.sending.set(r.id, controller);
    try {
      this.mutate((d) => {
        d.activities.find((a) => a.id === activity.id)!.status = 'sending';
        if (r.kind === 'weixin') {
          const stored = d.records.find(next => next.id === r.id)!;
          stored.remainingPushes = Math.max(0, (stored.remainingPushes ?? 0) - 1);
        }
      });
      if (r.kind === 'feishu') {
        await this.feishuFor(r).send(r.profile ?? 'yispace-' + r.id, r.chatId!, activity.text, activity.id, controller.signal);
      } else {
      const credentials = r.credentials!;
      let item: object = { type: 1, text_item: { text: activity.text } };
      if (activity.imageId) {
        const state = this.store.state;
        const source = state.messages.find((message) => message.id === activity.sourceMessageId && message.conversationId === r.conversationId && message.sender === 'agent');
        const file = state.attachments.find((entry) => entry.id === activity.imageId);
        if (!file || !source?.attachments.includes(file.id)) throw new WeixinError('原消息或图片已移除。');
        item = await uploadWeixinImage(file.path, credentials, this.request, controller.signal);
        if (controller.signal.aborted) throw new WeixinError('图片发送已取消。');
      }
      await this.request(credentials.baseUrl, '/ilink/bot/sendmessage', {
        token: credentials.token,
        signal: controller.signal,
        body: {
          msg: {
            from_user_id: '',
            to_user_id: credentials.userId,
            client_id: `yispace-${activity.id}`,
            message_type: 2,
            message_state: 2,
            context_token: credentials.context,
            item_list: [item],
          },
        },
      });
      }
      this.finish(activity.id, 'sent');
      if (this.data.records.some((next) => next.id === r.id && next.generation === r.generation))
        this.mutate((d) => {
          d.records.find((next) => next.id === r.id)!.lastSentAt = Date.now();
        });
    } catch (error) {
      if (!this.fatal && error instanceof WeixinError && !error.uncertain) {
        this.mutate(d => {
          const current = d.records.find(next => next.id === r.id && next.generation === r.generation);
          if (current && current.quotaEpoch === r.quotaEpoch)
            current.remainingPushes = Math.min(WEIXIN_PUSH_LIMIT, (current.remainingPushes ?? 0) + 1);
        });
      }
      this.finish(
        activity.id,
        error instanceof WeixinError && !error.uncertain ? 'failed' : 'unknown',
        error instanceof WeixinError && !error.uncertain
          ? error.message
          : '发送结果未知，请在对方会话核对；不会自动重发。',
      );
      if (!controller.signal.aborted) this.connectionError(r, error);
      this.deps.log?.('connection.send_failed', { connectionId: r.id, activityId: activity.id });
    } finally {
      if (this.sending.get(r.id) === controller) this.sending.delete(r.id);
    }
  }
}
