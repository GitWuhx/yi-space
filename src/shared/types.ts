import type { ToolInfo } from './tool-info';
import type { ReasoningEffort } from './reasoning';
import type { TerminalProject, TerminalRecord, TerminalProcess, TerminalEvent, GitRepository } from './workbench';
import type { ConnectionsSnapshot } from './connections';
import type { UpdateSource } from './update-source';
import type { YxCatalog } from './model-catalog';
export type RunStatus =
  | 'queued'
  | 'starting'
  | 'thinking'
  | 'streaming'
  | 'working'
  | 'waiting_user'
  | 'stopping'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';
export type TaskStatus =
  | 'pending'
  | 'planning'
  | 'awaiting_confirmation'
  | 'running'
  | 'waiting_user'
  | 'waiting_children'
  | 'blocked'
  | 'review'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';
export type DeliveryStatus = 'queued' | 'sending' | 'accepted' | 'failed' | 'uncertain' | 'discarded';
export interface Provider {
  modelContextLimits?: Record<string, number>;
  requestRetries?: number;
  name: string;
  baseUrl: string;
  protocol: 'responses';
  models: string[];
  customModels?: string[];
  yxCatalog?: YxCatalog;
  defaultModel: string;
  revision: number;
  verified: Record<string, { at: number; level: 'text' | 'runtime'; detail: string }>;
  hasKey: boolean;
}
export interface UserProfile {
  name: string;
  avatar: string;
  description: string;
}
export type PanelWidthKey =
  | 'terminalList'
  | 'terminalTree'
  | 'gitList'
  | 'gitChanges'
  | 'connectionsList'
  | 'members';
export interface Settings {
  terminalTabs?: { ids: string[]; selected?: string };
  autoStartBuiltinPlugins?: boolean;
  updateSource?: UpdateSource;
  onboarded: boolean;
  workspaceRoot: string;
  concurrency: number;
  theme: 'dark' | 'light' | 'system';
  fontSize: number;
  terminalFontSize?: number;
  sidebarWidth?: number;
  composerHeight?: number;
  panelWidths?: Partial<Record<PanelWidthKey, number>>;
  pinnedCollapsed?: boolean;
  logsDirectory?: string;
  signedOut?: boolean;
  presetAgentsVersion?: number;
  userProfile?: UserProfile;
}
export type PermissionMode = 'approval' | 'readonly' | 'full';
export interface Agent {
  id: string;
  name: string;
  avatar: string;
  description: string;
  personality: string;
  model: string;
  contextLimit?: number;
  reasoningEffort?: ReasoningEffort;
  workspace: string;
  memoryEnabled: boolean;
  permissionMode?: PermissionMode;
  revision: number;
  modelPending: boolean;
  deleted: boolean;
  createdAt: number;
  presetId?: string;
}
export type ExecutionMode = 'serial' | 'parallel';
export interface TaskAction {
  action: string;
  text: string;
  targets?: string[];
  executionMode?: ExecutionMode;
}
export interface CommandPattern {
  pattern: string;
  contextKey: string;
  workspace: string;
}
export interface Conversation {
  pluginIds?: string[];
  id: string;
  kind: 'direct' | 'group';
  name: string;
  avatar: string;
  members: string[];
  leaderId: string;
  replyMode?: 'leader' | 'mentions' | 'all';
  createdAt: number;
  updatedAt: number;
  readSeq: number;
  archivedAt?: number;
  successorId?: string;
  modelOverride?: { model: string; reasoningEffort: ReasoningEffort };
  pinnedAt?: number;
  listOrder?: number;
  muted?: boolean;
  foldToolCalls?: boolean;
  announcement?: string;
  remark?: string;
  nickname?: string;
  workspace?: string;
  codexImport?: { sourceKey: string; sourceId: string; agentId: string; importedAt: number };
  scheduleId?: string;
  commandGrants?: {
    agentId: string;
    key: string;
    label: string;
    tool?: string;
    createdAt: number;
    commandPattern?: CommandPattern;
  }[];
}
export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  path: string;
  kind: 'image' | 'text' | 'file' | 'folder';
  skippedEntries?: number;
  context?: {
    version: 1;
    status: 'ready' | 'partial' | 'unavailable';
    notice: string;
    characters: number;
    textPath?: string;
    images?: { page: number; path: string }[];
    pages?: number;
  };
  messageId?: string;
  conversationId?: string;
  result?: boolean;
}
export interface Message {
  id: string;
  conversationId: string;
  seq: number;
  sender: 'user' | 'agent' | 'system';
  senderId: string;
  senderName: string;
  avatar: string;
  text: string;
  createdAt: number;
  kind: 'text' | 'pat' | 'task' | 'system';
  attachments: string[];
  mentions: string[];
  quote?: { messageId: string; summary: string };
  taskId?: string;
  runId?: string;
  runtimeItemId?: string;
  interactionId?: string;
  taskAction?: TaskAction;
  source?: { kind: import('./connections').ConnectionKind; connectionId: string };
}
export interface Delivery {
  handoffChain?: string[];
  rootMessageId?: string;
  id: string;
  messageId: string;
  conversationId: string;
  agentId: string;
  seq: number;
  state: DeliveryStatus;
  runId?: string;
  taskId?: string;
  error?: string;
  independent: boolean;
  createdAt: number;
  childResultRuns?: string[];
  autoContinuation?: boolean;
}
export interface PlanStep {
  step: string;
  status: 'pending' | 'inProgress' | 'completed';
}
export interface Task {
  id: string;
  conversationId: string;
  sourceMessageId: string;
  agentId: string;
  goal: string;
  status: TaskStatus;
  plan: PlanStep[];
  changes: { at: number; text: string }[];
  parentId?: string;
  rootId: string;
  chain: string[];
  result?: string;
  verification?: string;
  unresolved?: string;
  artifacts: string[];
  createdAt: number;
  updatedAt: number;
  resultRunId?: string;
  waitReason?: string;
  continuationResetAt?: number;
  executionMode?: ExecutionMode;
  collaboration?: {
    leaderId: string;
    members: string[];
    confirmed: boolean;
    scope: string;
    grants: { requesterId: string; targetId: string; createdAt: number }[];
  };
}
export interface Run {
  id: string;
  conversationId: string;
  agentId: string;
  taskId?: string;
  status: RunStatus;
  model: string;
  reasoningEffort?: ReasoningEffort;
  workspace: string;
  threadId?: string;
  turnId?: string;
  startedAt: number;
  updatedAt: number;
  error?: string;
  activeTools: string[];
  permissionMode?: PermissionMode;
  usage?: unknown;
  contextEstimate?: { used: number; window?: number; at: number };
}
export interface Trace {
  imported?: boolean;
  toolInfo?: ToolInfo;
  id: string;
  runId: string;
  at: number;
  updatedAt?: number;
  afterMessageSeq?: number;
  kind: string;
  title: string;
  detail: string;
  itemId?: string;
  status?: string;
  taskAction?: TaskAction;
}
export interface Interaction {
  id: string;
  runId: string;
  method: string;
  requestId: string | number;
  kind: 'permission' | 'questions' | 'plan' | 'memory' | 'goal' | 'collaboration';
  title: string;
  payload: Record<string, unknown>;
  state: 'pending' | 'answered' | 'expired';
  answer?: unknown;
  createdAt: number;
}
export interface Memory {
  id: string;
  agentId: string;
  conversationId?: string;
  text: string;
  source: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}
export interface Mapping {
  pluginKey?: string;
  id: string;
  conversationId: string;
  agentId: string;
  threadId: string;
  fingerprint: string;
  lastSeq: number;
}
export interface QueueControl {
  id: string;
  paused: boolean;
  reason?: string;
}
export interface Handoff {
  id: string;
  sourceMessageId: string;
  rootTaskId: string;
  parentTaskId: string;
  targetId: string;
  chain: string[];
}
export interface AppState {
  plugins: import('./plugins').Plugin[];
  schedules: import('./schedules').ScheduledJob[];
  provider: Provider;
  settings: Settings;
  agents: Agent[];
  conversations: Conversation[];
  attachments: Attachment[];
  messages: Message[];
  deliveries: Delivery[];
  tasks: Task[];
  runs: Run[];
  traces: Trace[];
  interactions: Interaction[];
  memories: Memory[];
  mappings: Mapping[];
  queues: QueueControl[];
  handoffs: Handoff[];
  terminalProjects: TerminalProject[];
  terminals: TerminalRecord[];
  repositories: GitRepository[];
}
export interface UpdateState {
  source?: UpdateSource;
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error';
  version?: string;
  releaseNotes?: string;
  releaseDate?: string;
  checkedAt?: number;
  percent?: number;
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
  retry?: 'check' | 'download';
  error?: string;
}
export interface AuthorizationState {
  status: 'idle' | 'preparing' | 'waiting' | 'completing' | 'complete' | 'cancelled' | 'error';
  expiresAt?: number;
  message?: string;
}
export interface Snapshot extends AppState {
  dataRoot: string;
  appVersion: string;
  runtimeVersion: string;
  update: UpdateState;
  authorization?: AuthorizationState;
  terminalProcesses: TerminalProcess[];
  connections?: ConnectionsSnapshot;
}
export interface Bridge {
  filePath(file: File): string;
  call<T = unknown>(method: string, input?: unknown): Promise<T>;
  onChanged(callback: () => void): () => void;
  onWindowActive(callback: (active: boolean) => void): () => void;
  onWorkUpdate(callback: (id: string) => void): () => void;
  onTerminal(callback: (event: TerminalEvent) => void): () => void;
}
export const liveStatuses: RunStatus[] = [
  'queued',
  'starting',
  'thinking',
  'streaming',
  'working',
  'waiting_user',
  'stopping',
];
export const statusLabels: Record<string, string> = {
  queued: '排队中',
  starting: '正在输入中',
  thinking: '正在思考',
  streaming: '正在输出',
  working: '正在干活',
  waiting_user: '等待用户',
  stopping: '正在停止',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '已中断',
  pending: '待开始',
  planning: '规划中',
  awaiting_confirmation: '待确认',
  running: '执行中',
  waiting_children: '等待子任务',
  blocked: '待处理',
  review: '已完成',
  sending: '正在投递',
  accepted: '运行时已接收',
  uncertain: '投递结果不确定',
  discarded: '已丢弃',
};
