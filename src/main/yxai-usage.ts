import { z } from 'zod';
import { clientRequestHeaders } from '../shared/client-identity';
import type { UsageProduct, ProductUsage } from '../shared/yxai-usage';
import type { Vault } from './vault';

const paths = { credits: 'usage-statistics/premium-token-usage', plan: 'codingPlan/usage' };
const credits = z.object({
  premiumTotalTokens: z.number(),
  premiumUsedTokens: z.number(),
  premiumRemainingTokens: z.number().optional(),
});
const plan = z.object({
  planCode: z.string().min(1),
  refreshMinutes: z.number().nullish(),
  totalQuota: z.number(),
  remainingQuota: z.number(),
  weeklyTotalQuota: z.number(),
  weeklyRemainingQuota: z.number(),
});

function parseUsage(product: UsageProduct, body: unknown): ProductUsage[UsageProduct] {
  if (product === 'credits') {
    const {
      premiumTotalTokens: total,
      premiumUsedTokens: used,
      premiumRemainingTokens,
    } = credits.parse(body);
    return { total, used, remaining: premiumRemainingTokens ?? total - used };
  }
  const { status } = z.object({ status: z.string().min(1) }).parse(body);
  if (status === 'None') return null;
  const result = plan.parse(body);
  return { ...result, refreshMinutes: result.refreshMinutes || 480 };
}

export class YxUsageClient {
  private initializing?: Promise<string>;
  private retryAt = 0;
  constructor(
    readonly revision: number,
    private vault: Pick<Vault, 'get' | 'getSkillsKey' | 'setSkillsKey'>,
    private isCurrent: () => boolean,
  ) {}

  private checkAccount() {
    if (!this.isCurrent()) throw new Error('用量查询账户已切换');
  }

  private async request(path: string, skillsKey?: string) {
    this.checkAccount();
    const limited = '用量查询过于频繁，请稍后刷新';
    if (Date.now() < this.retryAt) throw new Error(limited);
    let response: Response;
    try {
      response = await fetch(`https://yxai.chat/open/skills/${path}`, {
        headers: clientRequestHeaders(skillsKey ? { Authorization: `Bearer ${skillsKey}` } : {}),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      // The initialization URL contains the API key. Never forward a transport error or body.
      throw new Error('无法连接意心 AI，请稍后刷新');
    }
    this.checkAccount();
    if (response.status === 429) {
      this.retryAt = Date.now() + (Number(response.headers.get('Retry-After')) || 60) * 1000;
      throw new Error(limited);
    }
    return response;
  }

  private async initialize(apiKey: string) {
    const response = await this.request(`key/${encodeURIComponent(apiKey)}`);
    if (!response.ok) throw new Error(`SkillsKey 初始化失败（${response.status}），请检查意心 AI 的 API Key`);
    const text = (await response.text().catch(() => '')).trim();
    const key = text.replace(/^"(.*)"$/, '$1');
    if (!/^[A-Za-z0-9+/.=_-]{1,4096}$/.test(key)) throw new Error('意心 AI 返回的 SkillsKey 格式无效');
    this.checkAccount();
    this.vault.setSkillsKey(apiKey, key);
    return key;
  }

  private async key(apiKey: string, rejected?: string) {
    this.checkAccount();
    const saved = this.vault.getSkillsKey(apiKey);
    if (saved && saved !== rejected) return saved;
    return (this.initializing ??= this.initialize(apiKey).finally(() => {
      this.initializing = undefined;
    }));
  }

  async read(product: UsageProduct) {
    this.checkAccount();
    const apiKey = this.vault.get();
    if (!apiKey) throw new Error('请先配置意心 AI 的 API Key');
    const key = await this.key(apiKey);
    let response = await this.request(paths[product], key);
    if (response.status === 401 || response.status === 403)
      response = await this.request(paths[product], await this.key(apiKey, key));
    if (!response.ok) throw new Error(`意心 AI 用量查询失败（${response.status}）`);
    let usage;
    try {
      usage = parseUsage(product, await response.json());
    } catch {
      throw new Error('意心 AI 返回的用量格式无效');
    }
    this.checkAccount();
    return usage;
  }
}
