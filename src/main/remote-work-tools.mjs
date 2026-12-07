import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 16_000;
const MAX_SEARCH_MATCHES = 80;
const DEFAULT_CMD_TIMEOUT_MS = 30_000;

/**
 * 默认屏蔽的敏感文件名/目录，防止模型误读密钥或凭证并外发
 */
const BLOCKED_BASENAMES = new Set([
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'credentials.json',
  'secrets.json',
]);

const BLOCKED_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.jks']);

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'target',
  '__pycache__',
  '.venv',
]);

/**
 * 暴露给远端大脑的 6 个核心客户端工具 Schema（客户端动态上报给服务端）
 */
export const LOCAL_TOOL_DEFINITIONS = [
  {
    name: 'read_file',
    kind: 'read',
    description: '读取用户本地工作区内的文本文件内容，支持按行范围分页读取（1-indexed）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作目录的路径或工作区内的绝对路径' },
        startLine: { type: 'integer', description: '起始行号（从 1 开始，可选）' },
        endLine: { type: 'integer', description: '结束行号（包含，可选）' },
      },
      required: ['path'],
    },
  },
  {
    name: 'edit_file',
    kind: 'write',
    description: '对用户本地工作区内的文本文件做精确局部替换。oldText 必须与文件现有内容完全一致。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径' },
        oldText: { type: 'string', description: '要被替换的原始文本（需唯一匹配）' },
        newText: { type: 'string', description: '替换后的新文本' },
      },
      required: ['path', 'oldText', 'newText'],
    },
  },
  {
    name: 'write_file',
    kind: 'write',
    description: '在用户本地工作区内创建新文件或覆盖写入文本文件（自动创建父目录）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径' },
        content: { type: 'string', description: '完整文件内容' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'list_dir',
    kind: 'read',
    description: '列出用户本地工作区内指定目录的文件和子目录结构。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: "目录路径，默认为工作区根目录 '.'" },
        depth: { type: 'integer', description: '递归深度，默认 2，最大 4' },
      },
    },
  },
  {
    name: 'grep_search',
    kind: 'read',
    description: '在用户本地工作区文本文件中按关键词（或正则）搜索匹配行。',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '要搜索的文本或正则表达式' },
        path: { type: 'string', description: "搜索起点目录，默认为 '.'" },
        caseSensitive: { type: 'boolean', description: '是否区分大小写，默认 false' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'run_command',
    kind: 'execute',
    description: '在用户本地工作区执行终端命令并返回 stdout/stderr 及退出码。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的命令行' },
        cwd: { type: 'string', description: '工作目录（必须在工作区内，默认工作区根目录）' },
        timeoutMs: { type: 'integer', description: '超时毫秒数，默认 30000' },
      },
      required: ['command'],
    },
  },
];

export function getToolKind(toolName) {
  const def = LOCAL_TOOL_DEFINITIONS.find((t) => t.name === toolName);
  return def?.kind ?? 'execute';
}

function isInsideRoot(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function isSensitiveFile(filePath) {
  const base = path.basename(filePath).toLowerCase();
  const ext = path.extname(filePath).toLowerCase();
  if (BLOCKED_BASENAMES.has(base) || BLOCKED_EXTENSIONS.has(ext)) return true;
  const parts = filePath.toLowerCase().split(path.sep);
  if (parts.includes('.ssh') || parts.includes('.aws') || parts.includes('.gnupg')) return true;
  return false;
}

/**
 * 严格路径安全解析：防止 `..` 穿越与 symlink 逃逸出 workspaceRoot
 */
async function resolveSafePath(
  workspaceRoot,
  targetPath,
  { allowMissing = false, checkSensitive = true } = {},
) {
  const canonicalRoot = await fs.realpath(workspaceRoot);
  const rawTarget = String(targetPath ?? '.').trim() || '.';
  const resolved = path.isAbsolute(rawTarget)
    ? path.resolve(rawTarget)
    : path.resolve(canonicalRoot, rawTarget);

  let candidate = resolved;
  const missingSuffix = [];
  let real;

  while (true) {
    try {
      const canonical = await fs.realpath(candidate);
      real = path.join(canonical, ...missingSuffix);
      break;
    } catch (error) {
      if (!allowMissing || error.code !== 'ENOENT') throw error;
      // A dangling symlink is not a missing directory suitable for creation.
      const entry = await fs.lstat(candidate).catch((err) => {
        if (err.code !== 'ENOENT') throw err;
      });
      if (entry) throw new Error(`无法访问路径: ${rawTarget}`);
      const parent = path.dirname(candidate);
      if (parent === candidate) {
        throw new Error(`路径越界或无效: ${rawTarget}`);
      }
      missingSuffix.unshift(path.basename(candidate));
      candidate = parent;
    }
  }

  if (!isInsideRoot(canonicalRoot, real)) {
    throw new Error(`拒绝访问工作区外的路径: ${rawTarget}（仅允许 ${canonicalRoot} 内）`);
  }
  if (checkSensitive && isSensitiveFile(real)) {
    throw new Error(`安全策略禁止访问敏感文件: ${path.basename(real)}`);
  }
  return real;
}

function truncateText(text, limit = MAX_OUTPUT_CHARS) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n\n...[已截断，原文共 ${text.length} 字符]`;
}

async function execReadFile(root, args) {
  const filePath = await resolveSafePath(root, args.path);
  const stat = await fs.stat(filePath);
  if (!stat.isFile()) throw new Error(`目标不是普通文件: ${args.path}`);
  if (stat.size > MAX_READ_BYTES) {
    throw new Error(`文件过大 (${stat.size} bytes)，超过 ${MAX_READ_BYTES} bytes 限制`);
  }
  const buf = await fs.readFile(filePath);
  const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  if (text.includes('\0')) throw new Error(`目标疑似二进制文件，无法以文本方式读取: ${args.path}`);

  const lines = text.split(/\r?\n/);
  const start = Math.max(1, Number(args.startLine) || 1);
  const end = Math.min(lines.length, Number(args.endLine) || lines.length);
  const sliced = lines
    .slice(start - 1, end)
    .map((line, i) => `${start + i}: ${line}`)
    .join('\n');
  return truncateText(
    `文件: ${path.relative(root, filePath)} (共 ${lines.length} 行，显示 ${start}-${end} 行)\n${sliced}`,
  );
}

async function execEditFile(root, args) {
  const filePath = await resolveSafePath(root, args.path);
  const oldText = String(args.oldText ?? '');
  const newText = String(args.newText ?? '');
  if (!oldText) throw new Error('oldText 不能为空');

  if ((await fs.stat(filePath)).size > MAX_READ_BYTES) throw new Error('文件超过编辑大小限制');
  const content = await fs.readFile(filePath, 'utf8');
  const idx = content.indexOf(oldText);
  if (idx === -1) {
    throw new Error(`在 ${args.path} 中未找到完全匹配的 oldText`);
  }
  const secondIdx = content.indexOf(oldText, idx + oldText.length);
  if (secondIdx !== -1) {
    throw new Error(`oldText 在 ${args.path} 中出现多次，请提供更多上下文使其唯一`);
  }

  const updated = content.slice(0, idx) + newText + content.slice(idx + oldText.length);
  await fs.writeFile(filePath, updated, 'utf8');
  return `已成功修改文件: ${path.relative(root, filePath)}`;
}

async function execWriteFile(root, args) {
  const filePath = await resolveSafePath(root, args.path, { allowMissing: true });
  const content = String(args.content ?? '');
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
  return `已成功写入文件: ${path.relative(root, filePath)} (${Buffer.byteLength(content, 'utf8')} bytes)`;
}

async function execListDir(root, args) {
  const dirPath = await resolveSafePath(root, args.path ?? '.', { checkSensitive: false });
  const maxDepth = Math.min(4, Math.max(1, Number(args.depth) || 2));
  const lines = [];

  async function walk(current, level) {
    if (lines.length >= 250) return;
    const entries = await fs.readdir(current, { withFileTypes: true });
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (lines.length >= 250) break;
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(current, entry.name);
      const indent = '  '.repeat(level);
      if (entry.isDirectory()) {
        lines.push(`${indent}${entry.name}/`);
        if (level + 1 < maxDepth) {
          await walk(full, level + 1);
        }
      } else {
        lines.push(`${indent}${entry.name}`);
      }
    }
  }

  await walk(dirPath, 0);
  return truncateText(`目录: ${path.relative(root, dirPath) || '.'}\n${lines.join('\n') || '(空目录)'}`);
}

async function execGrepSearch(root, args) {
  const dirPath = await resolveSafePath(root, args.path ?? '.', { checkSensitive: false });
  const pattern = String(args.pattern ?? '');
  if (!pattern) throw new Error('pattern 不能为空');
  let regex;
  try {
    regex = new RegExp(pattern, args.caseSensitive ? '' : 'i');
  } catch {
    const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    regex = new RegExp(escaped, args.caseSensitive ? '' : 'i');
  }

  const matches = [];
  async function walk(current) {
    if (matches.length >= MAX_SEARCH_MATCHES) return;
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (matches.length >= MAX_SEARCH_MATCHES) break;
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && !isSensitiveFile(full)) {
        try {
          const stat = await fs.stat(full);
          if (stat.size > 512 * 1024) continue;
          const buf = await fs.readFile(full);
          const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
          if (text.includes('\0')) continue;
          const rel = path.relative(root, full);
          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (regex.test(lines[i])) {
              matches.push(`${rel}:${i + 1}: ${lines[i].slice(0, 200)}`);
              if (matches.length >= MAX_SEARCH_MATCHES) break;
            }
          }
        } catch {}
      }
    }
  }

  await walk(dirPath);
  if (matches.length === 0) return `未找到匹配 "${pattern}" 的内容。`;
  return truncateText(matches.join('\n'));
}

async function execRunCommand(root, args, signal, runtime) {
  const command = String(args.command ?? '').trim();
  if (!command) throw new Error('command 不能为空');
  const cwd = await resolveSafePath(root, args.cwd ?? '.', { checkSensitive: false });
  const timeoutMs = Math.min(120_000, Math.max(1000, Number(args.timeoutMs) || DEFAULT_CMD_TIMEOUT_MS));

  const isWin = process.platform === 'win32';
  const shellBin = isWin ? 'powershell.exe' : '/bin/sh';
  const shellArgs = isWin ? ['-NoProfile', '-Command', command] : ['-c', command];

  return await new Promise((resolve) => {
    signal.throwIfAborted();
    const child = spawn(
      runtime,
      ['sandbox', '-C', cwd, '--permission-profile', ':workspace', '--', shellBin, ...shellArgs],
      {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    let out = '';
    let timedOut = false;
    const stop = () => {
      if (isWin && child.pid) {
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.on('error', () => child.kill());
      } else child.kill();
    };
    signal.addEventListener('abort', stop, { once: true });
    const append = (chunk) => {
      out += chunk.toString('utf8');
      if (out.length > MAX_OUTPUT_CHARS * 2) {
        out = out.slice(-MAX_OUTPUT_CHARS);
      }
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        stop();
      } catch {}
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve({ output: `命令启动失败: ${err.message}`, isError: true });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const prefix = timedOut ? `[命令超时 ${timeoutMs}ms 已终止]\n` : `[exitCode=${code ?? 'null'}]\n`;
      signal.removeEventListener('abort', stop);
      resolve({
        output: truncateText(`${prefix}${out.trim() || '(无输出)'}`),
        isError: timedOut || code !== 0,
      });
    });
  });
}

/**
 * 在客户端本机执行单个工具调用
 * @param {string} workspaceRoot
 * @param {{ name: string, arguments: Record<string, any> }} toolCall
 * @returns {Promise<{ output: string, isError: boolean }>}
 */
export async function executeLocalTool(workspaceRoot, toolCall, signal, runtime) {
  const args = toolCall.arguments ?? {};
  try {
    let output;
    switch (toolCall.name) {
      case 'read_file':
        output = await execReadFile(workspaceRoot, args);
        break;
      case 'edit_file':
        output = await execEditFile(workspaceRoot, args);
        break;
      case 'write_file':
        output = await execWriteFile(workspaceRoot, args);
        break;
      case 'list_dir':
        output = await execListDir(workspaceRoot, args);
        break;
      case 'grep_search':
        output = await execGrepSearch(workspaceRoot, args);
        break;
      case 'run_command':
        return await execRunCommand(workspaceRoot, args, signal, runtime);
      default:
        return { output: `未知的客户端工具: ${toolCall.name}`, isError: true };
    }
    return { output, isError: false };
  } catch (err) {
    return {
      output: `执行失败: ${err instanceof Error ? err.message : String(err)}`,
      isError: true,
    };
  }
}
