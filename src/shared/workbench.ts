import type { WorkEngine } from './work-engines';

export type WorkMode = 'terminal' | 'acp';
export type AcpTurnResult =
  | { status: 'completed' | 'cancelled' }
  | { status: 'failed'; reason: string };

export interface AcpEntry {
  /** Outcome of the prompt that started this turn, attached to its user entry. */
  turnResult?: AcpTurnResult;
  id: string;
  kind: 'user' | 'assistant' | 'thought' | 'tool' | 'plan';
  images?: AcpImage[];
  title?: string;
  status?: string;
  output?: string;
  edits?: AcpFileEdit[];
  text: string;
}
export interface AcpImage {
  id: string;
  name: string;
}
export interface AcpFileEdit {
  path: string;
  patch?: string;
  oldText?: string;
  newText?: string;
}
export type WorkspacePreview =
  | { kind: 'text'; content: string; size: number; revision: string }
  | { kind: 'image'; content: string; size: number }
  | { kind: 'binary' | 'large'; size: number };
export interface AcpOption {
  id: string;
  kind: 'model' | 'effort';
  value: string;
  choices: { value: string; name: string }[];
}
export interface AcpSnapshot {
  options?: AcpOption[];
  usage?: { used: number; size: number };
  entries: AcpEntry[];
  queued: { id: string; text: string }[];
  sendingNowId?: string;
  queuePaused: boolean;
  working: boolean;
  lastTurnStatus?: AcpTurnResult['status'];
  turnStartedAt?: number;
  turnDurationMs?: number;
  connected: boolean;
  error?: string;
}
export interface AcpEnvironment {
  cli: boolean;
  adapter: boolean;
  npm: boolean;
}
export interface TerminalProject {
  id: string;
  name: string;
  workspace: string;
  listOrder?: number;
}
export interface TerminalRecord {
  /** Full remote session creation URL. Credentials are stored separately by the main process. */
  remoteEndpoint?: string;
  projectId?: string;
  pinned?: boolean;
  mode?: WorkMode;
  id: string;
  name: string;
  engine: WorkEngine;
  listOrder?: number;
  workspace: string;
  acpModel?: string;
  acpReasoningEffort?: string;
  extraArgs?: string;
  /** Legacy data retained only when its options cannot be migrated. Never executed. */
  startupCommand?: string;
  legacyCommandNeedsReview?: boolean;
  sessionId?: string;
  resumePicker?: boolean;
  yolo?: boolean;
  noDaemon?: boolean;
  startedAt?: number;
  createdAt: number;
  updatedAt: number;
}
export type TerminalTurnStatus = 'idle' | 'working' | 'blocked' | 'completed' | 'failed' | 'cancelled';
export interface TerminalProcess {
  acpConnected?: boolean;
  pendingMode?: WorkMode;
  id: string;
  status: 'starting' | 'running' | 'exited';
  turnStatus: TerminalTurnStatus;
  exitCode?: number;
  error?: string;
  command?: string;
}
export interface TerminalEvent {
  id: string;
  sequence: number;
  data: string;
}
export interface TerminalBuffer {
  data: string;
  sequence: number;
  truncated: boolean;
}
export type CodexConfigName = 'config.toml' | 'auth.json';
export interface CodexConfigFile {
  name: CodexConfigName;
  path: string;
  exists: boolean;
  size: number;
}
export interface CodexConfigDocument extends CodexConfigFile {
  content: string;
  revision: string;
}
export interface ToolEnvironment {
  windows: boolean;
  powershell: string;
  codex: string;
  npm: string;
  adapter?: string;
  claude?: string;
  claudeAdapter?: string;
  agy?: string;
  node?: string;
  git: string;
}
export interface TreeEntry {
  name: string;
  path: string;
  directory: boolean;
  link: boolean;
}
export interface GitRepository {
  id: string;
  name: string;
  path: string;
  createdAt: number;
}
export interface GitFile {
  path: string;
  originalPath?: string;
  index: string;
  worktree: string;
  conflict: boolean;
}
export interface GitBranch {
  name: string;
  current: boolean;
  remote: boolean;
  upstream: string;
}
export interface GitCommit {
  hash: string;
  short: string;
  author: string;
  date: string;
  subject: string;
}
export interface GitStatus {
  branch: string;
  upstream: string;
  ahead: number;
  behind: number;
  files: GitFile[];
  branches: GitBranch[];
  commits: GitCommit[];
  remotes: { name: string; url: string }[];
  stashes: { ref: string; message: string }[];
  merging: boolean;
  user: { name: string; email: string };
}
export interface WorkspaceBranches {
  root: string;
  branch: string;
  branches: string[];
  conflicted: boolean;
}
