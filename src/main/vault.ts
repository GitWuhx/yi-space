import { safeStorage } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
export class Vault {
  private path: string;
  private skillsPath: string;
  constructor(root: string) {
    this.path = join(root, 'config', 'credentials.bin');
    this.skillsPath = join(root, 'config', 'yxai-skills.bin');
  }
  private read(path: string) {
    if (!existsSync(path)) return '';
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统安全凭据存储不可用');
    return safeStorage.decryptString(readFileSync(path));
  }
  private write(path: string, key: string) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统安全凭据存储不可用，未保存 Key');
    const encrypted = safeStorage.encryptString(key);
    writeFileSync(`${path}.tmp`, encrypted, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }
  get() {
    return this.read(this.path);
  }
  getMailGrant() { return this.read(join(this.path, '..', 'qq-mail.bin')); }
  saveMailGrant(value: string) {
    const file = join(this.path, '..', 'qq-mail.bin');
    if (value) this.write(file, value); else rmSync(file, {force:true});
  }
  getDocsToken() { return this.read(join(this.path, '..', 'tencent-docs.bin')); }
  saveDocsToken(value: string) {
    const file = join(this.path, '..', 'tencent-docs.bin');
    if (value) this.write(file, value); else rmSync(file, { force: true });
  }
  set(key: string) {
    this.clearSkillsKey();
    this.write(this.path, key);
  }
  getSkillsKey(apiKey: string) {
    try {
      const [owner, key] = this.read(this.skillsPath).split('\n');
      return owner === createHash('sha256').update(apiKey).digest('hex') ? key : '';
    } catch {
      return '';
    }
  }
  setSkillsKey(apiKey: string, skillsKey: string) {
    const owner = createHash('sha256').update(apiKey).digest('hex');
    this.write(this.skillsPath, `${owner}\n${skillsKey}`);
  }
  private clearSkillsKey() {
    rmSync(this.skillsPath, { force: true });
    rmSync(`${this.skillsPath}.tmp`, { force: true });
  }
  clear() {
    this.clearSkillsKey();
    rmSync(this.path, { force: true });
    rmSync(`${this.path}.tmp`, { force: true });
  }
}
