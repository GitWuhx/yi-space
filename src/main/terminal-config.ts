import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { CodexConfigFile, CodexConfigDocument, CodexConfigName } from '../shared/workbench';

export const CODEX_CONFIG_FILES = ['config.toml', 'auth.json'] as const;
const LIMIT = 1024 * 1024;

export class TerminalConfig {
  constructor(private environment: () => NodeJS.ProcessEnv) {}

  private root() {
    const setting = Object.entries(this.environment()).find(
      ([key]) => key.toUpperCase() === 'CODEX_HOME',
    )?.[1];
    if (setting && !isAbsolute(setting)) throw new Error('CODEX_HOME 必须是绝对文件夹路径');
    return setting ? resolve(setting) : join(homedir(), '.codex');
  }

  private file(name: CodexConfigName): CodexConfigFile {
    if (!CODEX_CONFIG_FILES.includes(name)) throw new Error('不支持的 Codex 配置文件');
    const path = join(this.root(), name);
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('配置路径不是普通文件，无法在此编辑');
      return { name, path, exists: true, size: stat.size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { name, path, exists: false, size: 0 };
      throw new Error('无法访问 Codex 配置文件，请检查文件类型和访问权限');
    }
  }

  list() {
    return CODEX_CONFIG_FILES.map((name) => this.file(name));
  }

  read(name: CodexConfigName): CodexConfigDocument {
    const file = this.file(name);
    if (!file.exists) return { ...file, content: '', revision: 'missing' };
    if (file.size > LIMIT) throw new Error('配置文件超过 1 MB，请使用外部编辑器');
    let bytes: Buffer;
    try {
      bytes = readFileSync(file.path);
    } catch {
      throw new Error('读取 Codex 配置失败，请检查文件权限');
    }
    return {
      ...file,
      content: bytes.toString('utf8'),
      revision: createHash('sha256').update(bytes).digest('hex'),
    };
  }

  save(name: CodexConfigName, content: string, revision: string, create: boolean) {
    if (Buffer.byteLength(content, 'utf8') > LIMIT || content.includes('\0'))
      throw new Error('配置内容无效或超过 1 MB');
    if (name === 'auth.json') {
      try {
        const parsed: unknown = JSON.parse(content.replace(/^\uFEFF/, ''));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid JSON');
      } catch {
        throw new Error('auth.json 必须是有效的 JSON 对象，例如 {}');
      }
    }
    const current = this.read(name);
    if (current.revision !== revision) throw new Error('配置文件已被其他程序修改，请关闭后重新打开再编辑');
    if (!current.exists && !create) throw new Error('配置文件不存在，请确认创建后保存');
    const temporary = `${current.path}.${randomUUID()}.tmp`;
    try {
      mkdirSync(this.root(), { recursive: true });
      writeFileSync(temporary, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      // Recheck after writing the temporary file, before replacing the live config.
      if (this.read(name).revision !== revision) throw new Error('conflict');
      renameSync(temporary, current.path);
    } catch {
      throw new Error('保存失败：文件可能已变更或不可写，请重新打开后再保存');
    } finally {
      rmSync(temporary, { force: true });
    }
    return this.read(name);
  }
}
