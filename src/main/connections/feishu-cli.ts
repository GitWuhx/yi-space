import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { FeishuEnvironment, FeishuLoginStage } from '../../shared/connections';
import { findNode, findTool, npmCommand, npmGlobalPrefix, toolDirectories } from '../npm-command';
import { cliInstallArgs } from '../../shared/cli-install';

// Use the native CLI directly. In particular, never pass message content through a Windows .cmd shim.
const cliNames = process.platform === 'win32'
  ? ['lark-cli.exe', 'node_modules/@larksuite/cli/bin/lark-cli.exe']
  : ['lark-cli', 'bin/lark-cli'];

interface Options {
  stage?: string;
  signal?: AbortSignal;
  timeout?: number;
  input?: string;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  listen?: boolean;
  npm?: boolean;
  env?: NodeJS.ProcessEnv;
  windowsVerbatimArguments?: boolean;
}

function cliFailure(stage: string, stdout: string, stderr: string, exit: number | null) {
  const output = stderr + '\n' + stdout;
  // CLI errors may contain authorization links and credentials. Only surface diagnostic fields.
  let problem: { type?: string; subtype?: string; code?: number; missing_scopes?: unknown } = {};
  for (const stream of [stderr, stdout]) {
    try {
      const envelope = JSON.parse(stream.slice(stream.indexOf('{'), stream.lastIndexOf('}') + 1));
      if (envelope.error && typeof envelope.error === 'object') {
        problem = envelope.error;
        break;
      }
    } catch { /* Some CLI versions also emit plain-text diagnostics. */ }
  }
  const tag = [problem.type, problem.subtype].filter(s => typeof s === 'string' && /^[a-z][a-z_]{1,48}$/.test(s)).join('/');
  const details = [tag, Number.isSafeInteger(problem.code) && '飞书错误码 ' + problem.code, 'CLI 退出码 ' + (exit ?? '未知')].filter(Boolean);
  const scopes = Array.isArray(problem.missing_scopes)
    ? problem.missing_scopes.filter(s => typeof s === 'string' && /^[a-z]+:[\w.:]+$/.test(s)).slice(0, 12)
    : output.match(/\bim:[\w.]+(?::[\w.]+)?/g) ?? [];
  let reason = '';
  if (scopes.length) reason = '所需权限 ' + [...new Set(scopes)].join('、');
  else if (/profile .{1,256} not found/i.test(output)) reason = '当前 CLI 找不到此连接保存的配置。请在新增连接时选择现有配置';
  else if (/connection refused|actively refused|connectex:.*拒绝/i.test(output)) reason = '网络连接被拒绝，请检查飞书服务或代理是否可达';
  else if (/no such host|name resolution|ENOTFOUND/i.test(output)) reason = '飞书域名解析失败';
  else if (/timeout|timed out|deadline exceeded/i.test(output)) reason = '连接飞书服务超时';
  else if (/x509:|certificate verify failed/i.test(output)) reason = '飞书服务的 TLS 证书验证失败';
  else if (/invalid_client|app secret is invalid/i.test(output)) reason = '飞书拒绝了当前应用凭据';
  else if (/access_denied|authorization_declined/i.test(output)) reason = '飞书未批准本次授权';
  return new Error(stage + '失败（' + details.join('，') + '）' + (reason ? '。' + reason + '。' : '。'));
}

async function runCommand(workspace: 'local' | 'inherited', file: string, args: string[], options: Options = {}): Promise<string> {
  const signal = options.signal ?? AbortSignal.timeout(options.timeout ?? 30000);
  signal.throwIfAborted();
  const env = { ...(options.env ?? process.env) };
  if (workspace === 'local' && !options.npm) {
    // lark-cli uses these host markers to select a managed workspace that refuses config init.
    for (const key of Object.keys(env))
      if (/^(?:HERMES_|OPENCLAW_|LARK_CHANNEL$)/i.test(key)) delete env[key];
  }
  const child = spawn(file, args, {
    windowsHide: true,
    windowsVerbatimArguments: options.windowsVerbatimArguments,
    signal,
    cwd: homedir(),
    stdio: 'pipe',
    env: {
      ...env,
      LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
      LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
    },
  });
  return new Promise((resolve, reject) => {
    let output = '';
    let stderr = '';
    const consume = (line: string, callback?: (line: string) => void) => {
      try {
        callback?.(line);
      } catch (e) {
        child.kill();
        reject(e);
      }
    };
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (!options.stdout && output.length < 8 * 1024 * 1024) output += line + '\n';
      consume(line, options.stdout);
    });
    createInterface({ input: child.stderr }).on('line', (line) => {
      stderr = (stderr + line + '\n').slice(-16384);
      consume(line, options.stderr);
    });
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0
        ? resolve(output.trim())
        : reject(cliFailure(options.stage ?? (options.npm ? '安装飞书组件' : '执行飞书 CLI 命令'), output, stderr, code)),
    );
    child.stdin.on('error', () => {});
    if (!options.listen) child.stdin.end(options.input ?? '');
  });
}

export interface FeishuEvent {
  type: string;
  message_id: string;
  sender_type: string;
  sender_id: string;
  chat_id: string;
  chat_type: 'p2p' | 'group';
  create_time?: string;
  message_type: string;
  content: string;
  mentions?: { id: string; key?: string; name?: string }[];
}
function makeFeishuCli(workspace: 'local' | 'inherited') {
  const run = runCommand.bind(null, workspace);
  let globalPrefix: string | undefined;
  const findCli = () => findTool(cliNames, [...toolDirectories(), ...(globalPrefix ? [globalPrefix] : [])]);
  async function cli() {
    if (!findCli()) globalPrefix = await npmGlobalPrefix();
    const file = findCli();
    if (!file) throw new Error('未找到飞书 CLI，请安装后重新检测。');
    return file;
  }
  return {
    async check(): Promise<FeishuEnvironment> {
      async function version(program: () => string | undefined | Promise<string>) {
        try {
          const file = await program();
          return file ? (await run(file, ['--version'])).split('\n')[0] || null : null;
        } catch {
          return null;
        }
      }
      const [nodeVersion, cliVersion] = await Promise.all([version(findNode), version(cli)]);
      const skill = ['.agents', '.codex', '.claude'].some((dir) =>
        existsSync(join(homedir(), dir, 'skills', 'lark-im', 'SKILL.md')),
      );
      const im =
        !!cliVersion &&
        skill &&
        (await run(await cli(), ['im', '+messages-send', '--help']).then(
          () => true,
          () => false,
        ));
      const profiles: { name: string; active: boolean }[] = [];
      if (cliVersion) {
        const list = await run(await cli(), ['profile', 'list']).catch(() => '[]');
        try {
          for (const p of JSON.parse(list))
            if (typeof p.name === 'string')
              profiles.push({ name: p.name, active: !!p.effective || !!p.active });
        } catch {
          /* Older CLI versions may have no configured profiles. */
        }
      }
      return { node: nodeVersion, cli: cliVersion, im, profiles };
    },
    async install(part: 'cli' | 'im') {
      const args = cliInstallArgs[part];
      const command = npmCommand(args);
      await run(command.file, command.args, { env: command.env, windowsVerbatimArguments: command.windowsVerbatimArguments,
        timeout: 300000, npm: true, stage: part === 'cli' ? '安装飞书 CLI' : '安装飞书 IM 插件' });
      const environment = await this.check();
      if (!environment[part]) throw new Error('安装命令已结束，但仍未检测到' + (part === 'cli' ? '飞书 CLI' : '飞书 IM 插件') + '。请手动安装后重新检测。');
      return environment;
    },
    async configure(
      profile: string,
      signal: AbortSignal,
      onProgress: (stage: Exclude<FeishuLoginStage, 'binding'>, url?: string) => void,
      existing: boolean,
      bindUser = false,
    ): Promise<{ botId: string; name: string; peerOpenId?: string }> {
      const link = (line: string) => {
        for (const match of line.matchAll(/https:\/\/[^\s"'<>\\\x1b]+/g)) {
          const url = new URL(match[0]);
          if (/(^|\.)(feishu\.cn|larksuite\.com)$/.test(url.hostname) && url.search) onProgress('bot', match[0]);
        }
      };
      if (!existing)
        await run(await cli(), ['config', 'init', '--new', '--name', profile], {
          stage: '创建飞书机器人配置',
          signal,
          listen: true,
          stdout: link,
          stderr: link,
        });
      const auth = JSON.parse(
        await run(await cli(), ['--profile', profile, 'auth', 'status', '--json', '--verify'], { signal, stage: '验证飞书 CLI 配置和机器人身份' }),
      );
      const bot = auth.identities?.bot;
      if (!bot?.verified || bot.status !== 'ready' || !/^ou_[\w-]+$/.test(bot.openId ?? ''))
        throw new Error('飞书机器人身份未通过验证，请重新配置。');
      const identity = { botId: String(bot.openId), name: String(bot.appName || auth.appId) };
      if (!bindUser) return identity;
      onProgress('user');
      const user = auth.identities?.user;
      if (user?.verified && /^ou_[\w-]+$/.test(user.openId ?? ''))
        return { ...identity, peerOpenId: user.openId };

      const login = ['--profile', profile, 'auth', 'login', '--json'];
      const pending = JSON.parse(await run(await cli(), [...login, '--scope', 'offline_access', '--no-wait'], { signal, stage: '获取飞书用户授权二维码' }));
      const url = new URL(pending.verification_url);
      if (url.protocol !== 'https:' || !/(^|\.)(feishu\.cn|larksuite\.com)$/.test(url.hostname) || !pending.device_code)
        throw new Error('飞书未返回有效的身份确认链接，请重新连接。');
      onProgress('user', pending.verification_url);
      const completed = JSON.parse(await run(await cli(), [...login, '--device-code', pending.device_code], { signal, stage: '确认飞书用户授权' }));
      if (completed.event !== 'authorization_complete' || !/^ou_[\w-]+$/.test(completed.user_open_id ?? ''))
        throw new Error('飞书未确认私聊用户身份，请重新连接。');
      return { ...identity, peerOpenId: completed.user_open_id };
    },
    async history(
      profile: string,
      chatId: string,
      mode: 'p2p' | 'group',
      since: number,
      until: number,
      signal: AbortSignal,
      onMessage: (message: FeishuEvent) => void,
    ) {
      // Use the raw IM history fields through the CLI to retain exact timestamps and open IDs.
      let page = '';
      do {
        const params = {
          container_id_type: 'chat',
          container_id: chatId,
          start_time: String(Math.floor(since / 1000)),
          end_time: String(Math.ceil(until / 1000)),
          sort_type: 'ByCreateTimeAsc',
          page_size: '50',
          ...(page && { page_token: page }),
        };
        const result = JSON.parse(
          await run(
            await cli(),
            [
              '--profile',
              profile,
              'api',
              'GET',
              '/open-apis/im/v1/messages',
              '--as',
              'bot',
              '--params',
              JSON.stringify(params),
            ],
            { signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]), stage: '读取飞书会话消息' },
          ),
        );
        const data = result.data?.data ?? result.data;
        if (!Array.isArray(data?.items)) throw new Error('飞书 CLI 未返回会话消息，请检查机器人的读取权限。');
        for (const m of data.items) {
          if (m.deleted || m.sender?.sender_type !== 'user' || m.msg_type !== 'text') continue;
          const content = JSON.parse(m.body?.content ?? '{}').text;
          onMessage({
            type: 'message',
            message_id: m.message_id,
            sender_type: 'user',
            sender_id: m.sender.id,
            chat_id: m.chat_id,
            chat_type: mode,
            create_time: m.create_time,
            message_type: 'text',
            content,
            mentions: m.mentions,
          });
        }
        if (!data.has_more) break;
        if (!data.page_token || data.page_token === page) throw new Error('飞书未返回下一页消息。');
        page = data.page_token;
      } while (!signal.aborted);
      signal.throwIfAborted();
    },
    async groupMode(profile: string, chatId: string, signal: AbortSignal): Promise<string | undefined> {
      const result = JSON.parse(
        await run(await cli(), ['--profile', profile, 'im', 'chats', 'get', '--as', 'bot', '--chat-id', chatId], {
          signal, stage: '检查飞书会话类型',
        }),
      );
      return result.data?.chat_mode ?? result.data?.data?.chat_mode;
    },
    async send(profile: string, chatId: string, text: string, key: string, signal: AbortSignal) {
      const result = JSON.parse(
        await run(
          await cli(),
          [
            '--profile',
            profile,
            'im',
            '+messages-send',
            '--as',
            'bot',
            chatId.startsWith('ou_') ? '--user-id' : '--chat-id',
            chatId,
            '--idempotency-key',
            key,
            '--text',
            '-',
          ],
          {
            stage: chatId.startsWith('ou_') ? '发送飞书私聊绑定消息' : '发送飞书消息',
            signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
            input: text,
          },
        ),
      );
      if (!result.ok) throw new Error('飞书未确认接收消息。');
      return result.data?.chat_id as string | undefined;
    },
  };
}

export const feishuCli = makeFeishuCli('local');
export const inheritedFeishuCli = makeFeishuCli('inherited');
