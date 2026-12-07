export type UsageProduct = 'credits' | 'plan';

export interface CodingPlanUsage {
  planCode: string;
  refreshMinutes: number;
  totalQuota: number;
  remainingQuota: number;
  weeklyTotalQuota: number;
  weeklyRemainingQuota: number;
}

export interface ProductUsage {
  credits: { total: number; used: number; remaining: number };
  plan: CodingPlanUsage | null;
}

export function creditLabel(value: number) {
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)}亿`;
  if (value >= 1e4) return `${(value / 1e4).toFixed(2)}万`;
  return String(value);
}

export function quotaPercent(remaining: number, total: number) {
  return total > 0 ? Math.max(0, Math.min(100, (remaining / total) * 100)) : 0;
}

export function availablePercent(plan: CodingPlanUsage) {
  // Both limits spend the same credits, but the ring is relative to the short period.
  const remaining =
    plan.weeklyTotalQuota > 0
      ? Math.min(plan.remainingQuota, plan.weeklyRemainingQuota)
      : plan.remainingQuota;
  return quotaPercent(remaining, plan.totalQuota);
}

export function percentLabel(percent: number) {
  return percent > 0 && percent < 1 ? '<1%' : `${percent.toFixed(0)}%`;
}
