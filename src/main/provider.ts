import type { Provider } from '../shared/types';
import { clientRequestHeaders } from '../shared/client-identity';
import type { ModelOption, YxCatalog } from '../shared/model-catalog';
export class ProviderError extends Error {
  constructor(
    public category: string,
    message: string,
  ) {
    super(message);
  }
}
export function normalizeBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ProviderError('address', 'API 基础地址无效，请包含 https://');
  }
  if (url.username || url.password || url.search || url.hash)
    throw new ProviderError('address', '基础地址不能包含凭据、查询或片段');
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  )
    throw new ProviderError('address', '远程服务必须使用 HTTPS；本机测试可使用 HTTP');
  if (url.hostname === 'yxai.chat' && url.pathname === '/') url.pathname = '/v1';
  if (/\/responses\/?$|\/models\/?$/.test(url.pathname))
    throw new ProviderError('address', '请填写 API 基础地址，不要包含 /responses 或 /models');
  return url.href.replace(/\/+$/, '');
}
export const endpoint = (base: string, route: 'responses' | 'models') => `${normalizeBaseUrl(base)}/${route}`;
export function classifyError(status: number, body: string): ProviderError {
  if (status === 401 || status === 403)
    return new ProviderError('auth', `鉴权失败（${status}），请检查 API Key 和服务权限`);
  if (status === 429) return new ProviderError('quota', '额度不足或触发限流（429），请稍后重试');
  if (/model.*(not|invalid|unavailable)|模型.*(不存在|不可用)/i.test(body))
    return new ProviderError('model', '模型不存在或当前凭据无权使用');
  if ([400, 404, 405, 415, 422].includes(status))
    return new ProviderError('protocol', `Responses 协议或请求能力不兼容（${status}），请检查基础路径和模型`);
  return new ProviderError('network', `服务请求失败（${status}）`);
}
async function request(url: string, key: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');
  if (key) headers.set('Authorization', `Bearer ${key}`);
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: clientRequestHeaders(headers),
      signal: AbortSignal.timeout(45000),
      redirect: 'error',
    });
  } catch {
    throw new ProviderError('network', '网络失败或请求超时，请检查地址与网络');
  }
  if (!response.ok) throw classifyError(response.status, await response.text());
  return response;
}
export async function discoverModels(base: string, key: string): Promise<string[]> {
  const res = await request(endpoint(base, 'models'), key);
  let body: any;
  try {
    body = await res.json();
  } catch {
    throw new ProviderError('protocol', '模型发现接口未返回 JSON');
  }
  if (!Array.isArray(body.data))
    throw new ProviderError('protocol', '该供应商不支持标准 /models 发现，请手动填写 model ID');
  return [
    ...new Set<string>(body.data.filter((x: any) => typeof x.id === 'string').map((x: any) => x.id)),
  ].slice(0, 500);
}
export async function fetchYxCatalog(): Promise<YxCatalog> {
  const res = await request('https://yxai.chat/prod-api/ai-chat/model', '');
  const rows: unknown = await res.json();
  if (!Array.isArray(rows)) throw new ProviderError('protocol', '模型目录格式无效');
  const models = new Map<string, ModelOption>();
  const messages = new Map<string, ModelOption>();
  const unsupported = new Set<string>();
  for (const row of rows) {
    const id = typeof row?.modelId === 'string' && row.modelId.trim();
    if (!id || typeof row.modelApiType !== 'string') continue;
    const protocol = row.modelApiType.trim().toLowerCase();
    if (protocol !== 'responses') unsupported.add(id);
    const catalog = protocol === 'responses' ? models : protocol === 'messages' ? messages : undefined;
    if (!catalog || catalog.has(id)) continue;
    catalog.set(id, {
      id,
      name: (typeof row.modelName === 'string' && row.modelName.trim()) || id,
      provider: typeof row.providerName === 'string' ? row.providerName : undefined,
      logo: typeof row.iconUrl === 'string' && /^https:\/\//i.test(row.iconUrl) ? row.iconUrl : undefined,
      multiplier: typeof row.modelMultiplier === 'number' && Number.isFinite(row.modelMultiplier)
        ? row.modelMultiplier : undefined,
    });
  }
  if (rows.length && !models.size && !unsupported.size)
    throw new ProviderError('protocol', '模型目录缺少模型 ID 或协议');
  return { models: [...models.values()], messagesModels: [...messages.values()], unsupported: [...unsupported].filter((id) => !models.has(id)) };
}
export async function testProvider(provider: Pick<Provider, 'baseUrl' | 'defaultModel'>, key: string) {
  if (!key) throw new ProviderError('auth', '请填写 API Key');
  if (!provider.defaultModel.trim()) throw new ProviderError('model', '请填写待测试 model ID');
  const response = await request(endpoint(provider.baseUrl, 'responses'), key, {
    method: 'POST',
    body: JSON.stringify({
      model: provider.defaultModel,
      input: 'Reply with OK.',
      stream: false,
      store: false,
    }),
  });
  let body: any;
  try {
    body = await response.json();
  } catch {
    throw new ProviderError('protocol', 'Responses 接口未返回 JSON');
  }
  if (body.object !== 'response' || !Array.isArray(body.output) || body.error || body.status === 'failed')
    throw new ProviderError('protocol', '未收到有效 Responses 结果');
  if (!body.output.some((x: any) => x.content?.some((c: any) => c.type === 'output_text' && c.text)))
    throw new ProviderError('protocol', '响应未包含文本，不能确认文本能力');
  return {
    at: Date.now(),
    level: 'text' as const,
    detail: '真实 Responses 文本请求成功；工具、图片、追加与 Codex 完整兼容性尚未验证',
  };
}
