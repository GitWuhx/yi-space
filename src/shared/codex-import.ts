export interface CodexSessionSummary {
  key: string;
  id: string;
  title: string;
  cwd: string;
  updatedAt: number;
  archived: boolean;
  importedConversationId?: string;
  importedArchived?: boolean;
}
export interface CodexSessionList {
  directory: string;
  sessions: CodexSessionSummary[];
  total: number;
  nextOffset?: number;
  notice?: string;
}
export interface CodexSessionPreview {
  session: CodexSessionSummary;
  messageCount: number;
  toolCount: number;
  messages: { role: 'user' | 'assistant'; text: string }[];
  workspaceExists: boolean;
  notice?: string;
}
