export const reasoningEfforts = ['default', 'none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export type ReasoningEffort = (typeof reasoningEfforts)[number];
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = 'medium';
export const reasoningLabels: Record<ReasoningEffort, string> = {
  default: 'default(模型默认)',
  none: 'none(无)',
  low: 'low(轻量)',
  medium: 'medium(中等)',
  high: 'high(深入)',
  xhigh: 'xhigh(更深入)',
  max: 'max(最高)',
  ultra: 'ultra(极致)',
};
export const reasoningDescriptions: Record<ReasoningEffort, string> = {
  default: '使用所选模型的默认思考等级',
  none: '不使用额外思考，仅适用于支持 none 的模型',
  low: '较少思考，响应更快',
  medium: '平衡思考深度与响应速度',
  high: '增加思考，适合复杂问题',
  xhigh: '进一步增加思考深度',
  max: '投入更多思考时间',
  ultra: '最高思考投入，等待时间可能更长',
};
export function reasoningLabel(value?: ReasoningEffort) {
  return reasoningLabels[value ?? DEFAULT_REASONING_EFFORT];
}
