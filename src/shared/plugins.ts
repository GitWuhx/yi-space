export interface Plugin {
  id: string;
  kind: 'builtin' | 'custom';
  name: string;
  enabled: boolean;
  installed: boolean;
  configured: boolean;
  connected?: boolean;
  error?: string;
  checked?: boolean;
  detail?: string;
  revision: number;
  mailSettings?: MailSettings;
}

export const defaultMailSettings = {
  address: '',
  imapHost: 'imap.qq.com',
  imapPort: 993,
  imapTls: 'tls' as 'tls' | 'starttls',
  smtpHost: 'smtp.qq.com',
  smtpPort: 465,
  smtpTls: 'tls' as 'tls' | 'starttls',
};
export type MailSettings = typeof defaultMailSettings;

export function builtinPlugins(): Plugin[] {
  return [
    ['qq-mail', 'QQ 邮箱'],
    ['tmeet', '腾讯会议'],
    ['tencent-docs', '腾讯文档'],
  ].map(([id, name]) => ({
    id,
    name,
    kind: 'builtin',
    enabled: false,
    installed: false,
    configured: false,
    revision: 1,
  }));
}
export function availablePlugin(p: Plugin) {
  return p.enabled && p.configured && (p.kind === 'custom' || !!p.connected);
}
export function selectedPlugins(plugins: Plugin[], ids?: string[]) {
  return plugins.filter((p) => availablePlugin(p) && ids?.includes(p.id));
}
