import { afterEach, expect, it, vi } from 'vitest';
import { YxUsageClient } from '../src/main/yxai-usage';

afterEach(() => vi.unstubAllGlobals());

function fixture(saved = '') {
  let current = true;
  const vault = {
    get: () => 'fixture-api',
    getSkillsKey: () => saved,
    setSkillsKey: vi.fn((_owner: string, key: string) => {
      saved = key;
    }),
  };
  return {
    client: new YxUsageClient(1, vault, () => current),
    vault,
    switchAccount: () => {
      current = false;
    },
  };
}

it('reinitializes a rejected key once when both products refresh together', async () => {
  const { client, vault } = fixture('expired');
  const request = vi.fn(async (url: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get('authorization');
    if (auth === 'Bearer expired') return new Response(null, { status: 403 });
    if (url.endsWith('/key/fixture-api') && !auth) return Response.json('replacement');
    expect(auth).toBe('Bearer replacement');
    return Response.json(
      url.endsWith('/codingPlan/usage')
        ? { status: 'None' }
        : { premiumTotalTokens: 100, premiumUsedTokens: 70 },
    );
  });
  vi.stubGlobal('fetch', request);
  expect(await Promise.all([client.read('credits'), client.read('plan')])).toEqual([
    { total: 100, used: 70, remaining: 30 },
    null,
  ]);
  expect(vault.setSkillsKey).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(5);
});

it('discards a key that arrives after an account change', async () => {
  const { client, vault, switchAccount } = fixture();
  let finish!: (response: Response) => void;
  vi.stubGlobal(
    'fetch',
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const reading = client.read('credits');
  switchAccount();
  finish(new Response('obsolete'));
  await expect(reading).rejects.toThrow('账户已切换');
  expect(vault.setSkillsKey).not.toHaveBeenCalled();
});

it('honors Retry-After across products', async () => {
  const { client } = fixture('saved');
  const request = vi.fn(async () => new Response(null, { status: 429, headers: { 'Retry-After': '600' } }));
  vi.stubGlobal('fetch', request);
  await expect(client.read('credits')).rejects.toThrow('稍后刷新');
  await expect(client.read('plan')).rejects.toThrow('稍后刷新');
  expect(request).toHaveBeenCalledTimes(1);
});
