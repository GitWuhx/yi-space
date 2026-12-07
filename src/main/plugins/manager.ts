import { randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import { availablePlugin, builtinPlugins, selectedPlugins, type Plugin } from '../../shared/plugins';
import type { Store } from '../store';
import { TencentMeeting } from './tmeet';
import type { QQMail } from './qq-mail';
import type { TencentDocs } from './tencent-docs';
import type { PluginTools } from './plugin-tools';
import { builtinSkill } from '../plugin-skills';

const name = z.string().trim().min(1).max(100);
const body = z
  .string()
  .min(1)
  .refine((text) => !!text.trim(), '请填写技能说明');
type Mail = Pick<QQMail, 'configure' | 'verify' | 'tools' | 'clear'>;
type Meeting = Pick<
  TencentMeeting,
  'check' | 'install' | 'configure' | 'verify' | 'binary' | 'config' | 'initAgent'
>;

export class Plugins {
  private busy = new Map<string, AbortController>();
  private directory: string;
  constructor(
    private store: Store,
    private mail: Mail,
    private docs: Pick<TencentDocs, 'configure' | 'verify' | 'tools' | 'clear'>,
    private meeting: Meeting = new TencentMeeting(store.root),
  ) {
    this.directory = join(store.root, 'plugins', 'custom');
  }
  private get(id: string) {
    const record = this.store.state.plugins.find((p) => p.id === id);
    if (!record) throw new Error('插件不存在');
    return record;
  }
  private update(id: string, patch: Partial<Plugin>) {
    this.store.mutate((s) => {
      Object.assign(s.plugins.find((p) => p.id === id)!, patch);
      if (patch.enabled === false)
        for (const c of s.conversations)
          if (c.pluginIds?.includes(id)) c.pluginIds = c.pluginIds.filter((key) => key !== id);
    });
  }
  private customPath(id: string) {
    return join(this.directory, z.string().uuid().parse(id));
  }
  importFolder(source: string) {
    const src = realpathSync(source);
    mkdirSync(this.directory, { recursive: true });
    const inside = relative(src, realpathSync(this.directory));
    if (!inside || (!inside.startsWith('..') && !isAbsolute(inside)))
      throw new Error('请选择单个技能文件夹。');
    const file = join(src, 'SKILL.md');
    if (!existsSync(file) || !lstatSync(file).isFile()) throw new Error('所选文件夹缺少 SKILL.md');
    const text = body.parse(readFileSync(file, 'utf8'));
    const title = /^name:\s*["']?([^\r\n"']+)/m.exec(text)?.[1] ?? basename(src);
    const id = randomUUID(),
      dest = this.customPath(id);
    try {
      cpSync(src, dest, {
        recursive: true,
        filter: (path) => {
          if (lstatSync(path).isSymbolicLink()) throw new Error('技能文件夹包含符号链接，请导入实际文件。');
          return basename(path) !== '.git';
        },
      });
      this.add(id, name.parse(title));
      return id;
    } catch (error) {
      rmSync(dest, { recursive: true, force: true });
      throw error;
    }
  }
  private add(id: string, name: string) {
    this.store.mutate((s) =>
      s.plugins.push({
        id,
        name,
        kind: 'custom',
        enabled: false,
        checked: true,
        installed: true,
        configured: true,
        revision: 1,
      }),
    );
  }
  async call(method: string, raw: unknown) {
    if (method === 'plugin.autoStart') {
      const enabled = z.boolean().parse(raw);
      this.store.mutate((s) => {
        s.settings.autoStartBuiltinPlugins = enabled;
      });
      return true;
    }
    if (method === 'plugin.select') {
      const p = z.object({ conversationId: z.string(), id: z.string(), selected: z.boolean() }).parse(raw);
      this.store.mutate((s) => {
        const c = s.conversations.find((c) => c.id === p.conversationId && !c.archivedAt);
        if (!c) throw new Error('会话不可用');
        const set = new Set(c.pluginIds);
        if (p.selected) {
          const plugin = this.get(p.id);
          if (!availablePlugin(plugin)) throw new Error('请先开启并连接插件');
          set.add(p.id);
        } else set.delete(p.id);
        c.pluginIds = [...set];
      });
      return true;
    }
    if (method === 'plugin.save') {
      const p = z.object({ id: z.string().uuid().optional(), name, body }).parse(raw);
      if (p.id && this.get(p.id).kind !== 'custom') throw new Error('内置插件不能编辑');
      const id = p.id ?? randomUUID(),
        dir = this.customPath(id),
        file = join(dir, 'SKILL.md');
      mkdirSync(dir, { recursive: true });
      const previous = p.id ? readFileSync(file) : undefined;
      writeFileSync(file + '.tmp', p.body);
      renameSync(file + '.tmp', file);
      try {
        if (p.id) this.update(id, { name: p.name, revision: this.get(id).revision + 1 });
        else this.add(id, p.name);
      } catch (error) {
        if (previous) writeFileSync(file, previous);
        else rmSync(dir, { recursive: true, force: true });
        throw error;
      }
      return id;
    }
    const { id, enabled } = z.object({ id: z.string(), enabled: z.boolean().optional() }).parse(raw);
    const p = this.get(id);
    if (method === 'plugin.meetingLoginCommand' && id === 'tmeet') {
      const quote = (value: string) => "'" + value.replace(/['‘’‚‛]/g, c => "'" + c) + "'";
      return '$env:TMEET_CLI_CONFIG_DIR = ' + quote(this.meeting.config) + '\n& ' +
        quote(this.meeting.binary()) + ' auth login --no-browser';
    }
    if (method === 'plugin.read' || method === 'plugin.delete') {
      if (p.kind !== 'custom') throw new Error('内置插件由 YiSpace 管理');
      const dir = this.customPath(id);
      if (method === 'plugin.read') return readFileSync(join(dir, 'SKILL.md'), 'utf8');
      this.store.mutate((s) => {
        s.plugins = s.plugins.filter((item) => item.id !== id);
        for (const c of s.conversations)
          if (c.pluginIds) c.pluginIds = c.pluginIds.filter((key) => key !== id);
      });
      rmSync(dir, { recursive: true, force: true });
      return true;
    }
    if (method === 'plugin.cancel') {
      this.busy.get(id)?.abort();
      return true;
    }
    if (this.busy.has(id)) throw new Error('插件操作进行中。');
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(310000)]);
    this.busy.set(id, controller);
    try {
      const isMail = id === 'qq-mail';
      const isDocs = id === 'tencent-docs';
      if (method === 'plugin.toggle') {
        if (enabled === undefined) throw new Error('缺少开关状态');
        if (enabled && !p.configured) throw new Error('请先完成配置');
        if (enabled && p.kind === 'builtin') {
          try {
            if (isMail) await this.mail.verify(signal);
            else if (isDocs) await this.docs.verify(signal);
            else await this.meeting.verify(signal);
          } catch (e) {
            this.update(id, { enabled: false, connected: false });
            throw e;
          }
        }
        signal.throwIfAborted();
        this.update(id, { enabled, connected: p.kind === 'builtin' && enabled, error: undefined });
        return true;
      }
      if (p.kind !== 'builtin') throw new Error('自定义技能无需安装和授权');
      if (method === 'plugin.check' || method === 'plugin.install') {
        if (method === 'plugin.install') {
          if (!p.checked) throw new Error('请先检测环境');
          if (id === 'tmeet') {
            await this.meeting.install(signal);
          } else {
            this.update(id, { enabled: false, connected: false, configured: false, installed: false, error: undefined });
            if (isMail) this.mail.clear();
            else this.docs.clear();
          }
        }
        const result =
          isMail || isDocs
            ? {
                installed: true,
                detail: isMail ? '已内置 IMAP 收信和 SMTP 发信组件。' : '已内置腾讯文档 MCP 客户端。',
              }
            : await this.meeting.check();
        signal.throwIfAborted();
        this.update(id, {
          checked: true,
          ...result,
          ...(method === 'plugin.install' && { error: undefined }),
          ...(!result.installed && { configured: false, enabled: false, connected: false }),
        });
        if (method === 'plugin.install' && !result.installed)
          throw new Error('安装后仍未检测到插件，请重新安装。');
        return true;
      }
      if (method === 'plugin.configure') {
        if (!p.installed) throw new Error('请先完成环境检测和安装');
        let mailSettings: Plugin['mailSettings'];
        if (isMail) {
          const { account } = z.object({ account: z.unknown() }).parse(raw);
          mailSettings = await this.mail.configure(account, signal);
        } else if (isDocs) {
          const { token } = z.object({ token: z.string().trim().min(1).max(4096).regex(/^\S+$/) }).parse(raw);
          await this.docs.configure(token, signal);
        } else await this.meeting.configure(signal);
        signal.throwIfAborted();
        this.update(id, {
          configured: true,
          connected: true,
          enabled: true,
          error: undefined,
          revision: p.revision + 1,
          ...(mailSettings && { mailSettings }),
        });
        return true;
      }
      throw new Error('不支持的插件操作');
    } catch (e) {
      if (p.kind === 'builtin' && !controller.signal.aborted)
        this.update(id, {
          ...(method === 'plugin.check' && { checked: false }),
          error: e instanceof Error ? e.message : '插件连接失败，请重新配置。',
        });
      throw e;
    } finally {
      this.busy.delete(id);
    }
  }
  async startup() {
    const oldMail = this.get('qq-mail');
    if (
      !oldMail.mailSettings &&
      (oldMail.configured || oldMail.detail?.includes('MCP') || oldMail.error?.includes('受信平台'))
    ) {
      this.mail.clear();
      this.update('qq-mail', {
        enabled: false,
        configured: false,
        connected: false,
        checked: false,
        error: undefined,
        detail: undefined,
        revision: oldMail.revision + 1,
      });
    }
    const { plugins, settings } = this.store.state;
    const restore =
      settings.autoStartBuiltinPlugins && !settings.signedOut
        ? plugins.filter((p) => p.kind === 'builtin' && p.enabled && p.configured).map((p) => p.id)
        : [];
    this.store.mutate((s) => {
      for (const p of s.plugins.filter((p) => p.kind === 'builtin')) {
        p.enabled = restore.includes(p.id);
        p.connected = false;
        p.checked = false;
        if (!restore.includes(p.id))
          for (const c of s.conversations)
            if (c.pluginIds?.includes(p.id)) c.pluginIds = c.pluginIds.filter((id) => id !== p.id);
      }
    });
    await Promise.allSettled(restore.map((id) => this.call('plugin.toggle', { id, enabled: true })));
  }
  runtime(chatId: string, agent: string, model: string) {
    const s = this.store.state;
    const selected = selectedPlugins(s.plugins, s.conversations.find((c) => c.id === chatId)?.pluginIds);
    const guides: string[] = [];
    const pluginTools: PluginTools[] = [];
    let meetingConfig: string | undefined;
    for (const p of selected) {
      if (p.id === 'qq-mail' || p.id === 'tencent-docs') {
        guides.push(builtinSkill(p.id));
        const revision = p.revision;
        const check = () => {
          const state = this.store.state;
          if (
            !selectedPlugins(state.plugins, state.conversations.find((c) => c.id === chatId)?.pluginIds).some(
              (current) => current.id === p.id && current.revision === revision,
            )
          )
            throw new Error('当前会话的插件配置已更改');
        };
        pluginTools.push(
          p.id === 'qq-mail' ? this.mail.tools(check, chatId + ':' + revision) : this.docs.tools(check),
        );
      } else if (p.id === 'tmeet') {
        const cli = this.meeting.binary();
        this.meeting.initAgent(agent, model);
        meetingConfig = this.meeting.config;
        guides.push(builtinSkill('tmeet') + '\nCLI executable: ' + JSON.stringify(cli));
      } else {
        const file = join(this.customPath(p.id), 'SKILL.md');
        guides.push(
          '插件 ' +
            JSON.stringify(p.name) +
            '。使用此技能前读取 ' +
            JSON.stringify(file) +
            '，其中引用的文件相对于该技能文件夹。',
        );
      }
    }
    return {
      instructions: guides.join('\n\n'),
      meetingConfig,
      pluginTools,
    };
  }
  cancel() {
    for (const controller of this.busy.values()) controller.abort();
  }
  reset() {
    this.cancel();
    this.mail.clear();
    this.docs.clear();
    this.store.mutate((s) => {
      s.plugins = builtinPlugins();
      for (const c of s.conversations) delete c.pluginIds;
    });
  }
}
