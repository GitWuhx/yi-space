import { describe, expect, it } from 'vitest';
import { RequestError, type PromptResponse } from '@agentclientprotocol/sdk';
import { acpPromptResult, acpReportedFailure, acpRequestError } from '../src/main/acp-turn-result';

const metadata = (severity: string) => ({
  jetbrains: { air: { version: 1, sessionFailure: { severity, title: '429', details: '额度不足' } } },
});

describe('ACP prompt outcomes', () => {
  it('only completes a normal end_turn and keeps cancellation separate', () => {
    expect(acpPromptResult({ stopReason: 'end_turn' })).toEqual({ status: 'completed' });
    expect(acpPromptResult({ stopReason: 'cancelled' })).toEqual({ status: 'cancelled' });
  });
  it.each<[PromptResponse['stopReason'], string]>([
    ['refusal', '拒绝'], ['max_tokens', '输出长度'], ['max_turn_requests', '请求次数'],
  ])('explains an incomplete %s response', (stopReason, text) => {
    expect(acpPromptResult({ stopReason })).toEqual({ status: 'failed', reason: expect.stringContaining(text) });
  });
  it('recognizes terminal failure in either carrier and ignores retry warnings', () => {
    const failure = { status: 'failed', reason: '429\n额度不足' };
    expect(acpPromptResult({ stopReason: 'end_turn', _meta: metadata('error') })).toEqual(failure);
    expect(acpPromptResult({ stopReason: 'end_turn' }, acpReportedFailure(metadata('error')))).toEqual(failure);
    expect(acpPromptResult({ stopReason: 'end_turn', _meta: metadata('warning') })).toEqual({ status: 'completed' });
  });
  it('shows the server detail when JSON-RPC reports a generic error', () => {
    expect(acpRequestError(RequestError.internalError({ details: '服务连接超时' }))).toContain('服务连接超时');
  });
});
