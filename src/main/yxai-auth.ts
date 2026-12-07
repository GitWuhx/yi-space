import { EventEmitter } from 'node:events';
import {
  constants,
  createDecipheriv,
  generateKeyPair,
  privateDecrypt,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import { promisify } from 'node:util';
import type { AuthorizationState } from '../shared/types';

const keyPair = promisify(generateKeyPair);
const AUTH_URL = 'https://yxai.chat/authorize/yispace';
const AUTH_LIFETIME = 10 * 60 * 1000;
const CALLBACK_LIMIT = 12000;

export function isYiSpaceCallback(value: string) {
  if (value.length > CALLBACK_LIMIT) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'yispace:' &&
      url.hostname === 'auth' &&
      url.pathname === '/callback' &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search
    );
  } catch {
    return false;
  }
}

function decode(value: string | null, max: number) {
  if (!value || value.length > max || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid envelope');
  return Buffer.from(value, 'base64url');
}

export class YiSpaceAuthorization extends EventEmitter {
  state: AuthorizationState = { status: 'idle' };
  private generation = 0;
  private pending?: { state: string; expiresAt: number; privateKey: KeyObject; url: string };
  private timeout?: NodeJS.Timeout;
  constructor(
    private readonly options: {
      open: (url: string) => Promise<void>;
      accept: (key: string) => Promise<void>;
    },
  ) {
    super();
  }

  private set(state: AuthorizationState) {
    this.state = state;
    this.emit('changed');
  }
  cancel() {
    this.generation++;
    clearTimeout(this.timeout);
    this.pending = undefined;
    this.set({ status: 'idle' });
  }
  async start() {
    if (this.state.status === 'completing') return;
    this.cancel();
    const generation = this.generation;
    this.set({ status: 'preparing' });
    try {
      const { publicKey, privateKey } = await keyPair('rsa', {
        modulusLength: 2048,
        publicExponent: 0x10001,
      });
      if (generation !== this.generation) return;
      const state = randomBytes(32).toString('base64url');
      const expiresAt = Date.now() + AUTH_LIFETIME;
      const url = new URL(AUTH_URL);
      url.search = new URLSearchParams({
        v: '1',
        state,
        expires_at: String(expiresAt),
        public_key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
      }).toString();
      this.pending = { state, expiresAt, privateKey, url: url.href };
      this.timeout = setTimeout(() => {
        if (generation !== this.generation) return;
        this.cancel();
        this.set({ status: 'error', message: '授权已过期，请重新登录。' });
      }, AUTH_LIFETIME);
      this.timeout.unref();
      this.set({ status: 'waiting', expiresAt });
      await this.options.open(url.href);
    } catch {
      if (generation !== this.generation) return;
      this.cancel();
      this.set({ status: 'error', message: '无法打开授权页面，请重试或使用 API Key 登录。' });
    }
  }
  async reopen() {
    if (this.state.status === 'completing') return;
    const pending = this.pending;
    if (!pending || pending.expiresAt <= Date.now()) return this.start();
    const generation = this.generation;
    try {
      await this.options.open(pending.url);
    } catch {
      if (generation === this.generation && this.pending === pending)
        this.set({ ...this.state, message: '无法打开浏览器，请重试。' });
    }
  }
  async receive(value: string) {
    if (!isYiSpaceCallback(value)) return false;
    const pending = this.pending;
    if (!pending || pending.expiresAt <= Date.now()) return false;
    const fields = new URLSearchParams(new URL(value).hash.slice(1));
    if (fields.getAll('state').length !== 1 || fields.get('state') !== pending.state) return false;
    let payload: { v: number; state: string; expiresAt: number; status: string; apiKey?: string };
    let aesKey: Buffer | undefined;
    let plaintext: Buffer | undefined;
    try {
      if (
        fields.get('v') !== '1' ||
        ['v', 'key', 'iv', 'data'].some((name) => fields.getAll(name).length !== 1)
      )
        throw new Error('Invalid envelope');
      const encryptedKey = decode(fields.get('key'), 400);
      const iv = decode(fields.get('iv'), 24);
      const data = decode(fields.get('data'), 9000);
      if (encryptedKey.length !== 256 || iv.length !== 12 || data.length <= 16)
        throw new Error('Invalid envelope');
      aesKey = privateDecrypt(
        { key: pending.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
        encryptedKey,
      );
      if (aesKey.length !== 32) throw new Error('Invalid key');
      const decipher = createDecipheriv('aes-256-gcm', aesKey, iv);
      decipher.setAAD(Buffer.from(`YiSpace:${pending.state}`));
      decipher.setAuthTag(data.subarray(-16));
      plaintext = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]);
      payload = JSON.parse(plaintext.toString('utf8'));
      if (
        payload.v !== 1 ||
        payload.state !== pending.state ||
        payload.expiresAt !== pending.expiresAt ||
        !['authorized', 'denied'].includes(payload.status)
      )
        throw new Error('Invalid payload');
      if (
        payload.status === 'authorized' &&
        (typeof payload.apiKey !== 'string' ||
          !payload.apiKey.trim() ||
          payload.apiKey.length > 2000 ||
          /[\r\n\0]/.test(payload.apiKey))
      )
        throw new Error('Invalid key');
    } catch {
      this.set({
        status: 'waiting',
        expiresAt: pending.expiresAt,
        message: '未能验证授权结果，请返回网页重试或重新发起登录。',
      });
      return false;
    } finally {
      aesKey?.fill(0);
      plaintext?.fill(0);
    }
    // Consume before saving: duplicate callbacks cannot apply a key twice.
    this.pending = undefined;
    clearTimeout(this.timeout);
    if (payload.status === 'denied') {
      this.set({ status: 'cancelled', message: '你已取消授权，可以重新登录或使用 API Key。' });
      return true;
    }
    const generation = this.generation;
    this.set({ status: 'completing' });
    try {
      await this.options.accept(payload.apiKey!.trim());
      if (generation === this.generation) this.set({ status: 'complete' });
    } catch {
      if (generation === this.generation)
        this.set({ status: 'error', message: '保存登录信息失败，请重新授权。' });
    }
    return true;
  }
}
