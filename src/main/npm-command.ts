import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

export function toolDirectories() {
  const env = process.env;
  const dirs = (env.PATH ?? '').split(delimiter).map(dir => dir.trim().replace(/^"|"$/g, ''));
  if (process.platform === 'win32') {
    dirs.push(env.NVM_SYMLINK ?? '', env.FNM_MULTISHELL_PATH ?? '',
      join(env.VOLTA_HOME || join(env.LOCALAPPDATA || homedir(), 'Volta'), 'bin'),
      join(env.ProgramFiles || 'C:\\Program Files', 'nodejs'), join(env.APPDATA || homedir(), 'npm'));
  }
  dirs.push(env.npm_config_prefix ?? '');
  return [...new Set(dirs.filter(isAbsolute))];
}

export function findTool(names: string[], dirs = toolDirectories()) {
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
}

export const findNode = () => findTool(process.platform === 'win32' ? ['node.exe'] : ['node']);

export function npmCommand(args: string[]) {
  const dirs = toolDirectories();
  const node = findNode();
  if (node) dirs.push(dirname(realpathSync(node)));
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: dirs.join(delimiter) };
  for (const dir of dirs) {
    const js = findTool(['node_modules/npm/bin/npm-cli.js', '../lib/node_modules/npm/bin/npm-cli.js'], [dir]);
    if (node && js) return { file: node, args: [js, ...args], env, windowsVerbatimArguments: false };
    const binary = findTool(process.platform === 'win32' ? ['npm.exe'] : ['npm'], [dir]);
    if (binary) return { file: binary, args, env, windowsVerbatimArguments: false };
    const shim = process.platform === 'win32' && findTool(['npm.cmd'], [dir]);
    if (shim) {
      // Only fixed package installation arguments reach cmd.exe. Paths travel in the environment or cwd.
      if (!args.every(arg => /^[A-Za-z0-9._@:/=-]+$/.test(arg))) throw new Error('npm 安装参数无效。');
      env.YISPACE_NPM_LAUNCHER = shim;
      return {
        file: join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'),
        args: ['/d', '/v:off', '/s', '/c', '""%YISPACE_NPM_LAUNCHER%" ' + args.join(' ') + '"'],
        env, windowsVerbatimArguments: true,
      };
    }
  }
  throw new Error('YiSpace 未找到 npm。可在能运行 npm 的终端执行手动安装命令，再重新检测。');
}

export async function npmGlobalPrefix() {
  try {
    const { file, args, ...options } = npmCommand(['prefix', '-g']);
    const { stdout } = await promisify(execFile)(file, args, { ...options, cwd: homedir(), windowsHide: true, timeout: 8000 });
    const prefix = stdout.trim();
    if (isAbsolute(prefix)) return prefix;
  } catch { /* The native CLI may still be installed without npm. */ }
}
