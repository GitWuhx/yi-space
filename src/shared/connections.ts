export type ConnectionTargetKind = 'chat' | 'acp';
export type ConnectionKind = 'weixin' | 'feishu';
export const WEIXIN_PUSH_LIMIT = 10;
export interface FeishuEnvironment {
  node: string | null;
  cli: string | null;
  im: boolean;
  profiles?: { name: string; active: boolean }[];
}
export type ConnectionStatus = 'draft' | 'connecting' | 'connected' | 'paused' | 'expired' | 'error';
export type LoginStatus =
  | 'creating'
  | 'wait'
  | 'scaned'
  | 'need_verifycode'
  | 'confirmed'
  | 'expired'
  | 'failed';
export type FeishuLoginStage = 'bot' | 'user' | 'binding';
export interface ConnectionLogin {
  feishuStage?: FeishuLoginStage;
  status: LoginStatus;
  message: string;
  expiresAt: number;
  qrImage?: string;
  url?: string;
  verifying?: boolean;
}
export interface ConnectionRecord {
  id: string;
  kind: ConnectionKind;
  name: string;
  conversationId: string;
  /** Older connections implicitly target a chat conversation. */
  targetKind?: ConnectionTargetKind;
  enabled: boolean;
  status: ConnectionStatus;
  account?: string;
  activated: boolean;
  remainingPushes?: number;
  mode?: 'p2p' | 'group';
  chatId?: string;
  pairingCode?: string;
  error?: string;
  createdAt: number;
  lastReceivedAt?: number;
  lastSentAt?: number;
  login?: ConnectionLogin;
}
export interface ConnectionActivity {
  id: string;
  connectionId: string;
  conversationId: string;
  direction: 'in' | 'out';
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'unknown' | 'cancelled';
  text: string;
  error?: string;
  createdAt: number;
  finishedAt?: number;
  retryable?: boolean;
}
export interface ConnectionsSnapshot {
  records: ConnectionRecord[];
  activities: ConnectionActivity[];
  error?: string;
}
export const connectionLabels: Record<ConnectionStatus, string> = {
  draft: '待连接',
  connecting: '扫码连接中',
  connected: '已连接',
  paused: '已暂停',
  expired: '登录已失效',
  error: '连接异常',
};
export const connectionTools = [
  { kind: 'weixin' as const, name: '微信', description: '通过微信与空间中的 AI 会话交流', available: true },
  { kind: 'feishu' as const, name: '飞书', description: '连接机器人私聊或群内 @ 消息', available: true },
];
