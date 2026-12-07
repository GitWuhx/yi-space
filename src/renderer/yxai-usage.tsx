import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { ChevronRight, RefreshCw, SquareTerminal } from 'lucide-react';
import {
  availablePercent,
  creditLabel,
  percentLabel,
  quotaPercent,
  type ProductUsage,
  type UsageProduct,
} from '../shared/yxai-usage';
import type { Act } from './ui';
import './yxai-usage.css';

const labels = { credits: '尊享积分', plan: 'CodingPlan' };
const details = {
  credits: 'https://yxai.chat/console/premium',
  plan: 'https://yxai.chat/console/coding-plan',
};
const products = ['credits', 'plan'] as const;

function useProduct<P extends UsageProduct>(product: P, revision: number) {
  const [data, setData] = useState<ProductUsage[P]>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const pending = useRef<Promise<void> | undefined>(undefined);
  const refresh = useCallback(() => {
    if (pending.current) return pending.current;
    setLoading(true);
    setError('');
    pending.current = window.yispace
      .call<ProductUsage[P]>('provider.usage', { product, revision })
      .then(setData)
      .catch((e: Error) => setError(e.message))
      .finally(() => {
        pending.current = undefined;
        setLoading(false);
      });
    return pending.current;
  }, [product, revision]);
  return { data, error, loading, refresh };
}

function UsageRow({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className="yx-usage-row">
      <span>{label}</span>
      <strong className={danger ? 'exhausted' : undefined}>{value}</strong>
    </div>
  );
}

export function YxUsageMenu({ revision, act }: { revision: number; act: Act }) {
  const credits = useProduct('credits', revision);
  const plan = useProduct('plan', revision);
  const [selected, setSelected] = useState<UsageProduct>();
  const userRefresh = useRef<UsageProduct | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const triggers = useRef<Partial<Record<UsageProduct, HTMLButtonElement | null>>>({});
  const refreshCredits = credits.refresh;
  const refreshPlan = plan.refresh;
  useEffect(() => {
    let lastActive = 0;
    function activity(event: Event) {
      if (event.isTrusted && !document.hidden) lastActive = Date.now();
    }
    function refresh() {
      void refreshCredits();
      void refreshPlan();
    }
    refresh();
    const events = ['pointerdown', 'click', 'input', 'keydown', 'wheel', 'touchmove'];
    for (const name of events) document.addEventListener(name, activity, { capture: true, passive: true });
    const timer = window.setInterval(() => {
      if (!document.hidden && Date.now() - lastActive < 5 * 60_000) refresh();
    }, 60_000);
    return () => {
      clearInterval(timer);
      for (const name of events) document.removeEventListener(name, activity, true);
    };
  }, [refreshCredits, refreshPlan]);

  useEffect(() => {
    if (!selected) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setSelected(undefined);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelected(undefined);
        triggers.current[selected]?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [selected]);

  const usage = { credits, plan };
  const balance = credits.data ? creditLabel(credits.data.remaining) : '—';
  const percent = plan.data ? availablePercent(plan.data) : 0;
  const planLabel = plan.data === undefined ? '—' : plan.data === null ? '未开通' : percentLabel(percent);
  const current = selected && usage[selected];
  const empty = selected === 'plan' ? plan.data === null : !!credits.data && credits.data.remaining <= 0;
  useEffect(() => {
    if (!selected || current?.loading || userRefresh.current !== selected) return;
    userRefresh.current = undefined;
    if (empty && !current?.error) {
      setSelected(undefined);
      void act('link.open', selected === 'plan' ? 'https://yxai.chat/coding-plan' : details.credits);
    }
  }, [selected, empty, current?.loading, current?.error, act]);

  return (
    <div ref={root} className="yx-usage" role="group" aria-label="产品用量">
      {products.map((product) => {
        const isPlan = product === 'plan';
        const weeklyExhausted =
          !!plan.data && plan.data.weeklyTotalQuota > 0 && plan.data.weeklyRemainingQuota <= 0;
        const title = isPlan
          ? `CodingPlan · ${plan.data ? '当前可用 ' : ''}${planLabel}${weeklyExhausted ? '，本周额度已用完' : ''}`
          : `剩余尊享积分 ${balance}`;
        return (
          <div className="yx-usage-item" key={product}>
            <button
              type="button"
              className="yx-usage-trigger"
              title={title}
              aria-label={title}
              aria-expanded={selected === product}
              ref={(element) => {
                triggers.current[product] = element;
              }}
              onClick={() => {
                if (selected === product) return setSelected(undefined);
                userRefresh.current = product;
                setSelected(product);
                const knownEmpty = isPlan
                  ? plan.data === null
                  : !!credits.data && credits.data.remaining <= 0;
                if (!knownEmpty || usage[product].error) void usage[product].refresh();
              }}
            >
              {isPlan ? (
                <span className="yx-usage-ring" style={{ '--quota': `${percent}%` } as CSSProperties}>
                  <SquareTerminal size={15} />
                </span>
              ) : (
                <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 1.5 C13.5 9.4 15.9 12.4 22 14 C15.9 15.5 13.8 17.3 12 22.5 C10.2 17.3 8.1 15.5 2 14 C8.1 12.4 10.5 9.4 12 1.5Z" />
                </svg>
              )}
              <span>{isPlan ? planLabel : balance}</span>
            </button>
            {selected === product && current && (
              <section className="yx-usage-popover" aria-label={labels[product]}>
                <header>
                  <span>
                    {labels[product]}{' '}
                    {isPlan && plan.data && (
                      <b className="yx-usage-tier" data-tier={plan.data.planCode}>
                        {plan.data.planCode}
                      </b>
                    )}
                  </span>
                  <button
                    type="button"
                    title="刷新用量"
                    aria-label="刷新用量"
                    disabled={current.loading}
                    onClick={() => {
                      userRefresh.current = product;
                      void current.refresh();
                    }}
                  >
                    <RefreshCw size={15} />
                  </button>
                </header>
                {current.error && <p role="status">{current.error}</p>}
                {current.loading && current.data === undefined && <p role="status">正在读取用量…</p>}
                {isPlan && plan.data === null && <p>未开通 CodingPlan</p>}
                {!isPlan && credits.data && (
                  <UsageRow label="剩余尊享积分" value={balance} />
                )}
                {isPlan && plan.data && (
                  <>
                    <UsageRow
                      label={`每 ${plan.data.refreshMinutes / 60} 小时限额`}
                      value={`剩余 ${percentLabel(quotaPercent(plan.data.remainingQuota, plan.data.totalQuota))}`}
                    />
                    {plan.data.weeklyTotalQuota > 0 && (
                      <UsageRow
                        label="每周限额"
                        danger={weeklyExhausted}
                        value={`剩余 ${percentLabel(quotaPercent(plan.data.weeklyRemainingQuota, plan.data.weeklyTotalQuota))}`}
                      />
                    )}
                  </>
                )}
                {current.data && !empty && (
                  <button
                    type="button"
                    className="yx-usage-detail"
                    onClick={() => {
                      setSelected(undefined);
                      void act('link.open', details[product]);
                    }}
                  >
                    {labels[product]}详情 <ChevronRight size={15} />
                  </button>
                )}
              </section>
            )}
          </div>
        );
      })}
    </div>
  );
}
