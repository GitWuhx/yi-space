import type { DynamicToolFunctionSpec } from '../runtime/protocol/v2/DynamicToolFunctionSpec';

export interface PluginTools {
  open(): Promise<(DynamicToolFunctionSpec & { type: 'function' })[]>;
  call(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ success: boolean; contentItems: { type: 'inputText'; text: string }[] }>;
  close(): Promise<void>;
}
export function toolResult(value: unknown, success = true) {
  return { success, contentItems: [{ type: 'inputText' as const, text: JSON.stringify(value) }] };
}
