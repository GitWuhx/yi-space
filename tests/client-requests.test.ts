import { afterEach, expect, it, vi } from 'vitest';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { version } from '../package.json';
import { clientRequestHeaders, configureClientUserAgent } from '../src/shared/client-identity';
import { discoverModels, testProvider } from '../src/main/provider';
import { usesYxCatalog } from '../src/shared/model-catalog';
import { ToolGate } from '../src/main/runtime/tool-gate';
import { WEIXIN_BASE_URL, weixinRequest } from '../src/main/connections/weixin-api';

const cleanups: (() => void)[] = [];
const browserAgent =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.96 Safari/537.36 Electron/45.3.1';
configureClientUserAgent(`${browserAgent} yispace/old`);
afterEach(() => {
  vi.unstubAllGlobals();
  for (const close of cleanups.splice(0).reverse()) close();
});

function expectIdentity(headers: HeadersInit) {
  const actual = new Headers(headers);
  expect(actual.get('user-agent')).toBe(`${browserAgent} YiSpace/${version}`);
  expect(actual.get('x-yispace-version')).toBe(version);
}

const headerInputs: HeadersInit[] = [
  { 'USER-AGENT': 'old-client', 'x-yispace-VERSION': 'old', Authorization: 'Bearer fixture' },
  [
    ['User-Agent', 'old-client'],
    ['X-YiSpace-Version', 'old'],
    ['Authorization', 'Bearer fixture'],
  ],
  new Headers({ 'User-Agent': 'old-client', 'X-YiSpace-Version': 'old', Authorization: 'Bearer fixture' }),
];
it.each(headerInputs.map((input) => ({ input })))(
  'replaces mixed-case identity headers once and preserves credentials (%#)',
  ({ input }) => {
    const headers = clientRequestHeaders(input);
    expectIdentity(headers);
    expect(new Headers(headers).get('authorization')).toBe('Bearer fixture');
    expect(headers['User-Agent']).toBe(`${browserAgent} YiSpace/${version}`); // updater must not add its own default
    expect(Object.keys(headers).filter((key) => key.toLowerCase() === 'user-agent')).toHaveLength(1);
  },
);

async function fixture() {
  const requests: { path: string; headers: IncomingHttpHeaders; body?: any }[] = [];
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    requests.push({ path: req.url!, headers: req.headers, body });
    const response = {
      id: 'r',
      object: 'response',
      status: 'completed',
      output: [
        { id: 'm', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] },
      ],
    };
    if (body?.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(
        `event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response })}\n\n`,
      );
    } else {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(req.url === '/v1/models' ? { data: [{ id: 'fixture-model' }] } : response));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, requests };
}

it('uses the public catalog only for the YiXin HTTPS origin', () => {
  expect(usesYxCatalog('https://YXAI.chat/v1')).toBe(true);
  expect(usesYxCatalog('https://yxai.chat/other/base')).toBe(true);
  expect(usesYxCatalog('https://yxai.chat.example.org/v1')).toBe(false);
  expect(usesYxCatalog('https://example.org/yxai.chat/v1')).toBe(false);
  expect(usesYxCatalog('http://yxai.chat/v1')).toBe(false);
});

it('identifies model discovery and provider checks on the wire', async () => {
  const f = await fixture();
  expect(await discoverModels(f.url, 'provider-key')).toEqual(['fixture-model']);
  expect(await testProvider({ baseUrl: f.url, defaultModel: 'fixture-model' }, 'provider-key')).toMatchObject(
    { level: 'text' },
  );
  expect(f.requests.map((r) => r.path)).toEqual(['/v1/models', '/v1/responses']);
  for (const request of f.requests) {
    expectIdentity(request.headers as Record<string, string>);
    expect(request.headers.authorization).toBe('Bearer provider-key');
    expect(request.headers['content-type']).toBe('application/json');
  }
});

it.each([false, true])('identifies real upstream chat requests (stream=%s)', async (stream) => {
  const f = await fixture();
  const gate = new ToolGate(f.url, 'supplier-key', () => {}, true);
  cleanups.push(() => gate.close());
  const url = await gate.start();
  const response = await fetch(`${url}/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${gate.token}`, 'User-Agent': 'Codex-fixture' },
    body: JSON.stringify({ model: 'fixture-model', stream }),
  });
  expect(response.ok).toBe(true);
  expect(await response.text()).toContain('"text":"OK"');
  expect(f.requests).toHaveLength(1);
  expectIdentity(f.requests[0].headers as Record<string, string>);
  expect(f.requests[0].headers.authorization).toBe('Bearer supplier-key');
  expect(f.requests[0].body.stream).toBe(stream);
});

it.each([false, true])(
  'identifies WeChat login and authenticated polling (authenticated=%s)',
  async (authenticated) => {
    const fetchMock = vi.fn(
      async () =>
        new Response('{"ret":0}', {
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await weixinRequest(
      WEIXIN_BASE_URL,
      authenticated ? '/ilink/bot/getupdates' : '/ilink/bot/get_bot_qrcode',
      authenticated ? { token: 'wechat-token', body: { get_updates_buf: 'cursor' } } : {},
    );
    const [url, init] = (fetchMock.mock.calls as unknown as [string, RequestInit][])[0];
    expect(url).toContain(WEIXIN_BASE_URL);
    expectIdentity(init.headers!);
    const headers = new Headers(init.headers);
    expect(headers.get('ilink-app-id')).toBe('bot');
    expect(headers.get('ilink-app-clientversion')).toBe(String((2 << 16) | (4 << 8) | 10));
    expect(init.method).toBe(authenticated ? 'POST' : 'GET');
    if (authenticated) {
      expect(headers.get('authorization')).toBe('Bearer wechat-token');
      expect(headers.get('authorizationtype')).toBe('ilink_bot_token');
      expect(headers.get('x-wechat-uin')).toBeTruthy();
      expect(JSON.parse(init.body as string)).toEqual({
        get_updates_buf: 'cursor',
        base_info: { channel_version: '2.4.10', bot_agent: `YiSpace/${version}` },
      });
    } else {
      expect(headers.get('authorization')).toBeNull();
      expect(init.body).toBeUndefined();
    }
  },
);
