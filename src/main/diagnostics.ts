import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
  readFileSync,
  lstatSync,
  realpathSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

const logPattern = /^yispace-(\d{4}-\d{2}-\d{2})\.log$/;
const dateName = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
export function redactLog(value: string, secrets: string[] = []) {
  let text = value;
  for (const secret of secrets.filter(Boolean)) text = text.split(secret).join('[REDACTED]');
  return text
    .replace(/(?:Bearer\s+)[^\s"',;]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_\-]{6,}/g, '[REDACTED]')
    .replace(
      /((?:api[_-]?key|bot[_-]?token|context[_-]?token|password|authorization|verify[_-]?code)\s*[=:]\s*["']?)[^\s"',;}]+/gi,
      '$1[REDACTED]',
    )
    .replace(/https?:\/\/[^\s"']+/g, (url) => {
      try {
        const parsed = new URL(url);
        return `${parsed.origin}${parsed.pathname}`;
      } catch {
        return '[URL]';
      }
    })
    .slice(0, 3000);
}
// Error messages may contain command output or model input. Keep diagnostic codes
// and stack locations, never copy their free-form bodies into shareable logs.
export function errorContext(error: unknown) {
  const e = error instanceof Error ? error : new Error('Unknown error');
  const message = e.message;
  const category =
    /HTTP\s*\d{3}/i.exec(message)?.[0] ??
    /\b(?:EACCES|EPERM|ENOENT|ENOSPC|ECONNREFUSED|ECONNRESET|ETIMEDOUT)\b/.exec(message)?.[0] ??
    (/timeout|超时|网络/i.test(message)
      ? 'network'
      : /权限|审批|permission/i.test(message)
        ? 'permission'
        : /存储|数据库|保存|磁盘/i.test(message)
          ? 'storage'
          : e.name === 'ZodError'
            ? 'validation'
            : 'operation');
  return {
    errorType: e.name,
    category,
    frames:
      e.stack
        ?.split('\n')
        .filter((line) => /^\s+at\s/.test(line))
        .slice(0, 5)
        .join('\n') ?? '',
  };
}
export class Diagnostics {
  private directory: string;
  private lastPruned = '';
  private lastError = '';
  private repeats = new Map<string, number>();
  constructor(
    readonly defaultDirectory: string,
    directory?: string,
    private secrets: () => string[] = () => [],
  ) {
    this.directory = resolve(directory || defaultDirectory);
    try {
      mkdirSync(this.directory, { recursive: true });
      this.prune();
    } catch {
      this.lastError = '日志目录不可写，请更换保存位置。';
    }
  }
  setDirectory(path: string) {
    const directory = resolve(path);
    mkdirSync(directory, { recursive: true });
    // Verify write access without creating a non-log artifact in the user's folder.
    appendFileSync(join(directory, `yispace-${dateName(new Date())}.log`), '', { mode: 0o600 });
    if (
      existsSync(this.directory) &&
      realpathSync(directory).toLowerCase() !== realpathSync(this.directory).toLowerCase()
    ) {
      this.prune();
      for (const name of readdirSync(this.directory).filter((name) => logPattern.test(name))) {
        const source = join(this.directory, name);
        if (!lstatSync(source).isFile()) continue;
        appendFileSync(join(directory, name), readFileSync(source), { mode: 0o600 });
        unlinkSync(source);
      }
    }
    this.directory = directory;
    this.lastError = '';
    this.lastPruned = '';
    this.prune();
    this.write('info', 'logs.location_changed');
    return directory;
  }
  write(level: 'info' | 'error', event: string, details: Record<string, unknown> = {}) {
    try {
      const key = `${event}:${JSON.stringify(details)}`;
      const now = Date.now();
      if ((this.repeats.get(key) ?? 0) > now - 30000) return;
      this.repeats.set(key, now);
      if (this.repeats.size > 300)
        this.repeats = new Map([...this.repeats].filter(([, at]) => at > now - 30000));
      this.prune();
      const safe: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(details)) {
        if (/token|key|password|content|prompt|text|command|script|code|payload|arguments/i.test(key))
          continue;
        if (typeof value === 'string') safe[key] = redactLog(value, this.secrets());
        else if (typeof value === 'boolean' || typeof value === 'number') safe[key] = value;
      }
      appendFileSync(
        join(this.directory, `yispace-${dateName(new Date())}.log`),
        `${JSON.stringify({ at: new Date().toISOString(), level, event, ...safe })}\n`,
        { mode: 0o600 },
      );
      this.lastError = '';
    } catch {
      this.lastError = '日志写入失败，请检查保存位置和磁盘空间。';
    }
  }
  private prune() {
    const today = dateName(new Date());
    if (this.lastPruned === today) return;
    mkdirSync(this.directory, { recursive: true });
    const oldest = new Date();
    oldest.setDate(oldest.getDate() - 6);
    const cutoff = dateName(oldest);
    for (const file of readdirSync(this.directory)) {
      const match = logPattern.exec(file);
      if (match && match[1] < cutoff && lstatSync(join(this.directory, file)).isFile())
        unlinkSync(join(this.directory, file));
    }
    this.lastPruned = today;
  }
  snapshot() {
    try {
      this.prune();
      return {
        directory: this.directory,
        defaultDirectory: this.defaultDirectory,
        retentionDays: 7,
        error: this.lastError,
        files: readdirSync(this.directory)
          .filter((file) => logPattern.test(file))
          .sort()
          .reverse()
          .map((name) => ({ name, size: statSync(join(this.directory, name)).size })),
      };
    } catch {
      return {
        directory: this.directory,
        defaultDirectory: this.defaultDirectory,
        retentionDays: 7,
        error: this.lastError || '无法读取日志目录。',
        files: [],
      };
    }
  }
}
