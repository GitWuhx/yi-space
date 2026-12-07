import type { RunStatus } from './types';

export interface ScheduleEntry {
  id: string;
  dueAt: number;
  at: number;
  conversationId?: string;
  messageId?: string;
  status: RunStatus;
  error?: string;
}

export interface ScheduledJob {
  id: string;
  name: string;
  prompt: string;
  agentId: string;
  intervalMinutes: number;
  maxRuns: number;
  mode: 'separate' | 'shared';
  nextAt: number;
  paused: boolean;
  sharedConversationId?: string;
  history: ScheduleEntry[];
}
