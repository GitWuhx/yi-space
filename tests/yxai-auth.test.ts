import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isYiSpaceCallback, YiSpaceAuthorization } from '../src/main/yxai-auth';

const sessions: YiSpaceAuthorization[] = [];
function session() {
  const open = vi.fn(async (_url: string) => {});
  const accept = vi.fn(async (_key: string) => {});
  const auth = new YiSpaceAuthorization({ open, accept });
  sessions.push(auth);
  return { auth, open, accept };
}

// Independent browser-compatible fixture; never uses a real account or credentials.
async function callback(url: string, apiKey?: string) {
  const request = new URL(url).searchParams;
  const publicKey = await webcrypto.subtle.importKey(
    'spki',
    Buffer.from(request.get('public_key')!, 'base64url'),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt'],
  );
  const key = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const state = request.get('state')!;
  const data = await webcrypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: Buffer.from(`YiSpace:${state}`) },
    key,
    Buffer.from(
      JSON.stringify({
        v: 1,
        state,
        expiresAt: Number(request.get('expires_at')),
        status: apiKey === undefined ? 'denied' : 'authorized',
        apiKey,
      }),
    ),
  );
  const encryptedKey = await webcrypto.subtle.encrypt(
    { name: 'RSA-OAEP' },
    publicKey,
    await webcrypto.subtle.exportKey('raw', key),
  );
  return `yispace://auth/callback#${new URLSearchParams({
    v: '1',
    state,
    key: Buffer.from(encryptedKey).toString('base64url'),
    iv: Buffer.from(iv).toString('base64url'),
    data: Buffer.from(data).toString('base64url'),
  })}`;
}

afterEach(() => {
  sessions.splice(0).forEach((auth) => auth.cancel());
  vi.useRealTimers();
});

describe('YiSpace browser authorization', () => {
  it('opens the official page and accepts a Web Crypto callback exactly once', async () => {
    const { auth, open, accept } = session();
    await auth.start();
    const url = open.mock.calls[0][0];
    expect(new URL(url).origin + new URL(url).pathname).toBe('https://yxai.chat/authorize/yispace');
    expect(auth.state.status).toBe('waiting');
    const encrypted = await callback(url, 'fixture-selected-api-key');
    expect(encrypted).not.toContain('fixture-selected-api-key');
    expect(await auth.receive(encrypted)).toBe(true);
    expect(accept).toHaveBeenCalledExactlyOnceWith('fixture-selected-api-key');
    expect(auth.state.status).toBe('complete');
    expect(await auth.receive(encrypted)).toBe(false);
  });

  it('ignores unknown states and rejects tampering without consuming the valid login', async () => {
    const { auth, open, accept } = session();
    await auth.start();
    const encrypted = await callback(open.mock.calls[0][0], 'fixture-key');
    const otherState = new URL(encrypted);
    const fields = new URLSearchParams(otherState.hash.slice(1));
    fields.set('state', 'unknown');
    otherState.hash = fields.toString();
    expect(await auth.receive(otherState.href)).toBe(false);
    const tampered = new URL(encrypted);
    const damaged = new URLSearchParams(tampered.hash.slice(1));
    const bytes = Buffer.from(damaged.get('data')!, 'base64url');
    bytes[0] ^= 1;
    damaged.set('data', bytes.toString('base64url'));
    tampered.hash = damaged.toString();
    expect(await auth.receive(tampered.href)).toBe(false);
    expect(accept).not.toHaveBeenCalled();
    expect(auth.state.status).toBe('waiting');
    expect(await auth.receive(encrypted)).toBe(true);
  });

  it('invalidates prior browser tabs after restarting or cancelling authorization', async () => {
    const { auth, open, accept } = session();
    await auth.start();
    const old = await callback(open.mock.calls[0][0], 'fixture-old');
    await auth.start();
    expect(await auth.receive(old)).toBe(false);
    const latest = await callback(open.mock.calls[1][0], 'fixture-latest');
    auth.cancel();
    expect(await auth.receive(latest)).toBe(false);
    expect(accept).not.toHaveBeenCalled();
    expect(auth.state.status).toBe('idle');
  });

  it('handles browser denial without saving credentials', async () => {
    const { auth, open, accept } = session();
    await auth.start();
    expect(await auth.receive(await callback(open.mock.calls[0][0]))).toBe(true);
    expect(auth.state.status).toBe('cancelled');
    expect(accept).not.toHaveBeenCalled();
  });

  it('expires pending requests and prevents delayed callbacks', async () => {
    const { auth, open, accept } = session();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    await auth.start();
    const encrypted = await callback(open.mock.calls[0][0], 'fixture-key');
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(auth.state.status).toBe('error');
    expect(await auth.receive(encrypted)).toBe(false);
    expect(accept).not.toHaveBeenCalled();
  });

  it('consumes the callback before asynchronously saving and preserves completion on reopen', async () => {
    const { auth, open, accept } = session();
    let finish!: () => void;
    accept.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await auth.start();
    const encrypted = await callback(open.mock.calls[0][0], 'fixture-key');
    const first = auth.receive(encrypted);
    expect(auth.state.status).toBe('completing');
    await auth.reopen();
    await auth.start();
    expect(open).toHaveBeenCalledTimes(1);
    expect(await auth.receive(encrypted)).toBe(false);
    finish();
    await first;
    expect(accept).toHaveBeenCalledTimes(1);
    expect(auth.state.status).toBe('complete');
  });

  it('reports open/save failures without exposing the credential or internal error', async () => {
    const { auth, open, accept } = session();
    open.mockRejectedValueOnce(new Error('internal-open-error'));
    await auth.start();
    expect(auth.state.status).toBe('error');
    expect(JSON.stringify(auth.state)).not.toContain('internal-open-error');
    await auth.start();
    accept.mockRejectedValueOnce(new Error('fixture-secret-storage-error'));
    await auth.receive(await callback(open.mock.calls[1][0], 'fixture-secret'));
    expect(auth.state.status).toBe('error');
    expect(JSON.stringify(auth.state)).not.toContain('fixture-secret');
  });

  it('only recognizes the fixed callback and rejects unexpected authority/query fields', () => {
    expect(isYiSpaceCallback('yispace://auth/callback#v=1')).toBe(true);
    for (const value of [
      'https://auth/callback',
      'yispace://other/callback',
      'yispace://user@auth/callback',
      'yispace://auth/callback?apiKey=fixture',
      'yispace://auth:42/callback',
      `yispace://auth/callback#${'a'.repeat(12000)}`,
    ])
      expect(isYiSpaceCallback(value)).toBe(false);
  });
});
