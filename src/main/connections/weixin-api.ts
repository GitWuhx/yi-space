// iLink protocol reference: Tencent openclaw-weixin 2.4.10 (MIT), via Yi.Tools/swtich.
// License and attribution are included in THIRD_PARTY_NOTICES.md and assets/licenses.
import { randomBytes } from 'node:crypto';
import qrcode from 'qrcode-generator';
import { CLIENT_PRODUCT, clientRequestHeaders } from '../../shared/client-identity';

export const WEIXIN_BASE_URL = 'https://ilinkai.weixin.qq.com';
export class WeixinError extends Error {
  constructor(
    message: string,
    readonly auth = false,
    readonly timeout = false,
    readonly uncertain = false,
  ) {
    super(message);
  }
}
export function weixinBaseUrl(value: string) {
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash ||
      !['', '/'].includes(url.pathname) ||
      !(url.hostname === 'weixin.qq.com' || url.hostname.endsWith('.weixin.qq.com'))
    )
      throw new Error();
    return url.origin;
  } catch {
    throw new WeixinError('微信返回了不支持的服务地址，请重新连接。');
  }
}
export interface WeixinRequestOptions {
  token?: string;
  body?: Record<string, unknown>;
  timeoutMs?: number;
  signal?: AbortSignal;
}
export type WeixinRequest = (
  base: string,
  endpoint: string,
  options?: WeixinRequestOptions,
) => Promise<Record<string, any>>;
export const weixinRequest: WeixinRequest = async (base, endpoint, options = {}) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, options.timeoutMs ?? 15000);
  const sending = endpoint === '/ilink/bot/sendmessage';
  try {
    const response = await fetch(`${weixinBaseUrl(base)}${endpoint}`, {
      method: options.body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: clientRequestHeaders({
        'iLink-App-Id': 'bot',
        'iLink-App-ClientVersion': String((2 << 16) | (4 << 8) | 10),
        ...(options.body === undefined
          ? {}
          : {
              'Content-Type': 'application/json',
              AuthorizationType: 'ilink_bot_token',
              'X-WECHAT-UIN': Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64'),
            }),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      }),
      ...(options.body === undefined
        ? {}
        : {
            body: JSON.stringify({
              ...options.body,
              ...(options.token
                ? { base_info: { channel_version: '2.4.10', bot_agent: CLIENT_PRODUCT } }
                : {}),
            }),
          }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new WeixinError(
        `微信接口返回 HTTP ${response.status}。`,
        [401, 403].includes(response.status),
        false,
        sending && response.status >= 500,
      );
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body as any) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) throw new WeixinError('微信响应内容过大。', false, false, sending);
      chunks.push(Buffer.from(chunk));
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    const code = [data.ret, data.errcode].find((value) => value !== undefined && value !== 0);
    if (code !== undefined)
      throw new WeixinError(
        code === -14
          ? '微信登录已失效，请重新扫码。'
          : `微信未接受请求${typeof code === 'number' ? `（${code}）` : ''}，可在微信中发送一条消息后再试。`,
        code === -14,
      );
    return data;
  } catch (error) {
    if (error instanceof WeixinError) throw error;
    throw new WeixinError(
      controller.signal.aborted ? '微信请求超时或已取消。' : '无法连接微信服务，请检查网络。',
      false,
      controller.signal.aborted,
      sending,
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
};
export function qrImage(content: unknown) {
  if (typeof content !== 'string' || !content || content.length > 2000)
    throw new WeixinError('微信二维码内容无效。');
  qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
  const qr = qrcode(0, 'M');
  qr.addData(content);
  qr.make();
  return `data:image/svg+xml;base64,${Buffer.from(qr.createSvgTag({ cellSize: 5, margin: 20, scalable: true })).toString('base64')}`;
}
