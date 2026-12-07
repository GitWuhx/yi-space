import {
  reasoningEfforts,
  DEFAULT_REASONING_EFFORT,
  reasoningLabels,
  reasoningDescriptions,
  type ReasoningEffort,
} from '../shared/reasoning';

export function ReasoningSelect({
  value = DEFAULT_REASONING_EFFORT,
  onChange,
  disabled = false,
  label = '思考等级',
}: {
  value?: ReasoningEffort;
  onChange: (value: ReasoningEffort) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      title={reasoningDescriptions[value]}
      onChange={(e) => onChange(e.target.value as ReasoningEffort)}
    >
      {reasoningEfforts.map((effort) => (
        <option key={effort} value={effort} title={reasoningDescriptions[effort]}>
          {reasoningLabels[effort]}
        </option>
      ))}
    </select>
  );
}
