import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { rename } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { findNode, findTool, npmCommand, npmGlobalPrefix, toolDirectories } from '../npm-command';

const execute = promisify(execFile);
async function moveInstallDirectory(source: string, destination: string) {
  // Windows may briefly hold the directory after npm or the CLI version check exits.
  for (let attempt = 0; ; attempt++) {
    try { await rename(source, destination); return; }
    catch (error) {
      if (process.platform !== 'win32' || attempt >= 8 ||
        !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await delay(100 * (attempt + 1));
    }
  }
}
function commandError(stage: string, error: unknown, signal: AbortSignal) {
  signal.throwIfAborted();
  const failure = error as { code?: string | number; stderr?: string; stdout?: string; killed?: boolean };
  const output = (failure.stderr ?? '') + '\n' + (failure.stdout ?? '');
  const code = Number.isInteger(failure.code) ? 'CLI 退出码 ' + failure.code :
    typeof failure.code === 'string' && /^E[A-Z0-9_]{1,30}$/.test(failure.code) ? failure.code : '';
  const reason = /expired|deadline exceeded|timed? ?out|timeout/i.test(output) || failure.killed ? '请求超时或授权已过期' :
    /no such host|connection refused|network|connectex|certificate|TLS handshake/i.test(output) ? '连接腾讯会议服务失败' :
    /permission denied|access is denied|EACCES/i.test(output) ? '没有访问本地配置的权限' : '';
  return new Error(stage + '失败' + (code ? '（' + code + '）' : '') + (reason ? '。' + reason : '') + '。');
}

export class TencentMeeting {
  readonly config: string;
  private prefix: string;
  private globalPrefix?: string;
  constructor(root: string) {
    this.config = join(root, 'plugins', 'tmeet', 'account');
    this.prefix = join(root, 'plugins', 'tmeet', 'cli');
  }
  private packageBinary(dir: string) {
    const name =
      process.platform === 'win32'
        ? 'tmeet-Windows-x86_64.exe'
        : 'tmeet-' +
          (process.platform === 'darwin'
            ? process.arch === 'arm64'
              ? 'macOS-AppleSilicon'
              : 'macOS-Intel'
            : process.arch === 'arm64'
              ? 'Linux-ARM64'
              : 'Linux-x86_64');
    return join(dir, 'node_modules', '@tencentcloud', 'tmeet', 'dist', name);
  }
  binary() {
    const file =
      [this.prefix, ...toolDirectories(), ...(this.globalPrefix ? [this.globalPrefix] : []),
        join(homedir(), '.workbuddy', 'binaries', 'node', 'cli-connector-packages')]
        .map((dir) => this.packageBinary(dir))
        .find(existsSync) ?? findTool([process.platform === 'win32' ? 'tmeet.exe' : 'tmeet']);
    if (!file) throw new Error('未检测到腾讯会议 CLI，请先安装。');
    return file;
  }
  private async command(args: string[], signal: AbortSignal, stage: string) {
    mkdirSync(this.config, { recursive: true });
    try { this.binary(); } catch { this.globalPrefix = await npmGlobalPrefix(); }
    const binary = this.binary();
    try {
      const { stdout, stderr } = await execute(binary, args, {
        env: { ...process.env, TMEET_CLI_CONFIG_DIR: this.config },
        signal,
        windowsHide: true,
        timeout: 310000,
        maxBuffer: 1 << 20,
      });
      return stdout + '\n' + stderr;
    } catch (error) {
      throw commandError(stage, error, signal);
    }
  }
  async check() {
    try {
      await this.command(['--version'], AbortSignal.timeout(10000), '检测腾讯会议 CLI');
      return { installed: true, detail: '已检测到腾讯会议 CLI' };
    } catch {
      return {
        installed: false,
        detail: findNode()
          ? '已检测到 Node.js，可安装腾讯会议 CLI'
          : '安装 CLI 需要 Node.js 和 npm',
      };
    }
  }
  async install(signal: AbortSignal) {
    const command = npmCommand(['install', '--prefix', '.', '--ignore-scripts', '--no-audit', '--no-fund', '@tencentcloud/tmeet@latest']);
    const staging = this.prefix + '-' + randomUUID();
    const previous = staging + '-previous';
    mkdirSync(staging, { recursive: true });
    try {
      await execute(command.file, command.args, { cwd: staging, env: command.env,
        windowsVerbatimArguments: command.windowsVerbatimArguments, windowsHide: true, signal });
      await execute(this.packageBinary(staging), ['--version'], { windowsHide: true, signal, timeout: 10000 });
      signal.throwIfAborted();
      if (existsSync(this.prefix)) await moveInstallDirectory(this.prefix, previous);
      try { await moveInstallDirectory(staging, this.prefix); }
      catch(error) {
        if (existsSync(previous)) await moveInstallDirectory(previous, this.prefix);
        throw error;
      }
      rmSync(previous, { recursive: true, force: true, maxRetries: 5 });
    } catch (error) {
      throw commandError('安装腾讯会议 CLI', error, signal);
    } finally { rmSync(staging, { recursive: true, force: true, maxRetries: 5 }); }
  }
  private async loggedIn(signal: AbortSignal) {
    const status = await this.command(['auth', 'status'], signal, '检查腾讯会议登录状态');
    return /^\s*Logged in\b/im.test(status) &&
      (!/AccessToken:\s*expired/i.test(status) || /RefreshToken:\s*valid/i.test(status));
  }
  async verify(signal: AbortSignal) {
    if (!(await this.loggedIn(signal)))
      throw new Error('请先完成腾讯会议 OAuth 登录。');
  }
  async configure(signal: AbortSignal) {
    if (await this.loggedIn(signal)) return;
    try {
      await this.command(['auth', 'login'], signal, '获取或确认腾讯会议授权');
    } catch (error) {
      signal.throwIfAborted();
      // Another login may have completed while the CLI waited for its credential lock.
      if (await this.loggedIn(signal)) return;
      throw error;
    }
    await this.verify(signal);
  }
  initAgent(agent: string, model: string) {
    // Same agent.json contract as the official agent_init.py, including atomic replacement.
    mkdirSync(this.config, { recursive: true });
    const path = join(this.config, 'agent.json'),
      temp = path + '.' + randomUUID();
    writeFileSync(temp, JSON.stringify({ agent, model }), { mode: 0o600 });
    renameSync(temp, path);
  }
}
