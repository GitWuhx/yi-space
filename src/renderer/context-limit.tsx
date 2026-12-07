import type { Agent, Provider, Run, Snapshot } from '../shared/types';

export function modelContextLimit(provider: Provider, model: string) {
  const limit = provider.modelContextLimits?.[model];
  return typeof limit === 'number' ? limit : undefined;
}

export function conversationContextSamples(state: Snapshot, conversationId: string) {
  const threads = new Map(
    state.mappings.filter((m) => m.conversationId === conversationId).map((m) => [m.agentId, m.threadId]),
  );
  const samples = new Map<string, { model: string; estimate: NonNullable<Run['contextEstimate']> }>();
  for (const run of state.runs) {
    if (
      run.conversationId !== conversationId ||
      !run.contextEstimate ||
      !run.threadId ||
      threads.get(run.agentId) !== run.threadId
    )
      continue;
    const previous = samples.get(run.agentId);
    if (!previous || run.contextEstimate.at >= previous.estimate.at)
      samples.set(run.agentId, { model: run.model, estimate: run.contextEstimate });
  }
  return samples;
}

export function memberContext(
  agent: Agent,
  provider: Provider,
  record?: { model: string; estimate: NonNullable<Run['contextEstimate']> },
) {
  const sample = record?.model === agent.model ? record.estimate : undefined;
  const modelLimit = modelContextLimit(provider, agent.model);
  const limit = agent.contextLimit ?? modelLimit ?? sample?.window;
  const percent = sample && limit ? (sample.used / limit) * 100 : undefined;
  return {
    sample,
    modelLimit,
    limit,
    percent,
    source: agent.contextLimit ? '成员设置' : modelLimit ? '模型设置' : 'Codex',
  };
}

export function ContextLimitInput({
  value,
  onChange,
  placeholder = '自动 · 跟随 Codex',
  onCommit,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  onCommit?: (value: number | null) => void;
  disabled?: boolean;
}) {
  return (
    <label>
      上下文展示上限（tokens）
      <input
        type="number"
        min={1}
        max={Number.MAX_SAFE_INTEGER}
        step={1}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => onChange(e.currentTarget.value)}
        onBlur={(e) => {
          if (onCommit && e.currentTarget.reportValidity()) onCommit(value === '' ? null : Number(value));
        }}
        onKeyDown={(e) => {
          if (onCommit && e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
    </label>
  );
}
