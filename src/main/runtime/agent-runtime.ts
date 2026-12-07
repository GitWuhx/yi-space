import type { ToolInfo } from '../../shared/tool-info';
import type { ReasoningEffort } from '../../shared/reasoning';
import type { PlanStep, PermissionMode, TaskAction } from '../../shared/types';
export interface RuntimeInput {
  text: string;
  images: string[];
  clientId: string;
}
export interface RuntimeOptions {
  pluginTools?: import('../plugins/plugin-tools').PluginTools[];
  meetingConfig?: string;
  executable: string;
  home: string;
  cwd: string;
  model: string;
  reasoningEffort?: ReasoningEffort;
  baseUrl: string;
  apiKey: string;
  instructions: string;
  threadId?: string;
  permissionMode?: PermissionMode;
  requestRetries?: number;
}
export type RuntimeEvent =
  | { type: 'thread'; threadId: string }
  | { type: 'turn'; turnId: string }
  | { type: 'text'; itemId: string; delta: string }
  | { type: 'textDone'; itemId: string; text: string; phase?: 'commentary' | 'partial_answer' | 'final_answer' | null }
  | { type: 'thinking'; itemId?: string; detail: string; append?: boolean; status?: 'started' | 'completed' }
  | {
      type: 'tool';
      itemId: string;
      name: string;
      status: 'started' | 'completed' | 'failed';
      detail: string;
      append?: boolean;
      taskAction?: TaskAction;
      toolInfo?: ToolInfo;
    }
  | { type: 'plan'; steps: PlanStep[]; explanation: string }
  | { type: 'interaction'; requestId: string | number; method: string; payload: Record<string, unknown> }
  | { type: 'resolved'; requestId: string | number }
  | { type: 'contextEstimate'; used: number; window?: number }
  | { type: 'done'; status: 'completed' | 'failed' | 'interrupted'; error?: string }
  | { type: 'error'; message: string; willRetry?: boolean };
export interface AgentRuntime {
  start(input: RuntimeInput): Promise<{ threadId: string; turnId: string }>;
  steer(input: RuntimeInput): Promise<void>;
  cancel(): Promise<void>;
  respond(id: string | number, result: unknown, options?: { finish?: boolean }): void;
  close(): Promise<void>;
  onEvent: (event: RuntimeEvent) => void;
}
export type RuntimeFactory = (options: RuntimeOptions) => AgentRuntime;
