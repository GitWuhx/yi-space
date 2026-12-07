import type { PromptResponse } from '@agentclientprotocol/sdk';
import { z } from 'zod';
import type { AcpTurnResult } from '../shared/workbench';

const failureMeta = z.object({
  jetbrains: z.object({
    air: z.object({
      sessionFailure: z.object({ severity: z.literal('error'), title: z.string(), details: z.string().optional() }),
    }),
  }),
});

function description(title: string, detail?: string) {
  const parts = [title.trim(), detail?.trim()].filter(Boolean);
  return [...new Set(parts)].join('\n') || 'ACP 请求失败';
}

// Both adapters can return end_turn with a terminal provider error in AIR metadata.
export function acpReportedFailure(meta: unknown): AcpTurnResult | undefined {
  const parsed = failureMeta.safeParse(meta);
  if (!parsed.success) return;
  const { title, details } = parsed.data.jetbrains.air.sessionFailure;
  return { status: 'failed', reason: description(title, details) };
}

export function acpPromptResult(result: PromptResponse, reported?: AcpTurnResult): AcpTurnResult {
  if (result.stopReason === 'cancelled') return { status: 'cancelled' };
  const failure = acpReportedFailure(result._meta) ?? reported;
  if (failure?.status === 'failed') return failure;
  switch (result.stopReason) {
    case 'end_turn': return { status: 'completed' };
    case 'refusal': return { status: 'failed', reason: '模型拒绝了本次请求。' };
    case 'max_tokens': return { status: 'failed', reason: '已达到模型的输出长度上限，本轮提前结束。' };
    case 'max_turn_requests': return { status: 'failed', reason: '已达到本轮模型请求次数上限，本轮提前结束。' };
    default: return { status: 'failed', reason: '适配器返回了未知的结束原因。' };
  }
}

export function acpRequestError(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : 'ACP 请求失败';
  const data = typeof error === 'object' && error !== null && 'data' in error ? error.data : undefined;
  const detail = typeof data === 'string' ? data : z.object({ details: z.string() }).safeParse(data).data?.details;
  return description(message, detail);
}
