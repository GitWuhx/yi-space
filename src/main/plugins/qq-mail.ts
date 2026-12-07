import { createHash, randomUUID } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import nodemailer, { type SendMailOptions } from 'nodemailer';
import { simpleParser } from 'mailparser';
import { z } from 'zod';
import type { JsonValue } from '../runtime/protocol/serde_json/JsonValue';
import { toolResult, type PluginTools } from './plugin-tools';

const host = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[a-z\d.-]+$/i);
const port = z.number().int().min(1).max(65535);
const tls = z.enum(['tls', 'starttls']);
const mailAccount = z.object({
  address: z.email(),
  password: z.string().trim().min(1).max(1024),
  imapHost: host,
  imapPort: port,
  imapTls: tls,
  smtpHost: host,
  smtpPort: port,
  smtpTls: tls,
});
type Account = z.infer<typeof mailAccount>;
const folder = z.string().min(1).max(512).default('INBOX');
const ref = z.object({ folder, uid: z.number().int().positive(), uidValidity: z.string().regex(/^\d+$/) });
const list = z.object({
  folder,
  limit: z.number().int().min(1).max(50).default(20),
  beforeUid: z.number().int().positive().optional(),
});
const recipients = z.array(z.email()).min(1).max(100);
const attachment = z.object({
  filename: z.string().min(1).max(200),
  base64: z
    .string()
    .max(1398104)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/),
});
const compose = z.object({
  to: recipients,
  subject: z.string().max(998),
  text: z.string().max(256000),
  attachments: z.array(attachment).max(3).optional(),
});
const confirmation = z.string().uuid().optional();
const operations = {
  GetMe: ['查看当前发信邮箱地址', z.object({})],
  ListFolders: ['列出可用邮箱文件夹', z.object({})],
  ListMessages: ['列出最近邮件，可用 beforeUid 向前翻页', list],
  SearchMessages: ['在文件夹内全文搜索邮件', list.extend({ query: z.string().min(1).max(500) })],
  GetMessage: ['按文件夹、UID 和 UIDVALIDITY 读取邮件正文和附件列表', ref],
  ListAttachments: ['列出指定邮件的附件索引、名称和大小', ref],
  DownloadAttachment: [
    '按邮件和附件索引读取附件，返回 Base64',
    ref.extend({ index: z.number().int().nonnegative() }),
  ],
  SendMessage: ['发送邮件，可添加附件', compose.extend({ confirmationToken: confirmation })],
  ReplyMessage: [
    '回复原邮件发件人，保留邮件线程',
    ref.extend({ text: z.string().max(256000), confirmationToken: confirmation }),
  ],
  ForwardMessage: [
    '转发原邮件正文和附件',
    ref.extend({ to: recipients, text: z.string().max(256000).default(''), confirmationToken: confirmation }),
  ],
  DeleteMessage: ['将指定邮件移入垃圾箱', ref.extend({ confirmationToken: confirmation })],
} as const;
type Operation = keyof typeof operations;

function smtp(a: Account) {
  return nodemailer.createTransport({
    host: a.smtpHost,
    port: a.smtpPort,
    secure: a.smtpTls === 'tls',
    requireTLS: a.smtpTls === 'starttls',
    auth: { user: a.address, pass: a.password },
    connectionTimeout: 12000,
    greetingTimeout: 12000,
    socketTimeout: 30000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  });
}
async function imap<T>(a: Account, signal: AbortSignal, work: (client: ImapFlow) => Promise<T>) {
  signal.throwIfAborted();
  const client = new ImapFlow({
    host: a.imapHost,
    port: a.imapPort,
    secure: a.imapTls === 'tls',
    doSTARTTLS: a.imapTls === 'starttls',
    auth: { user: a.address, pass: a.password },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 12000,
    greetingTimeout: 12000,
    socketTimeout: 30000,
  });
  client.on('error', () => {});
  const abort = () => client.close();
  signal.addEventListener('abort', abort, { once: true });
  try {
    await client.connect();
    signal.throwIfAborted();
    return await work(client);
  } finally {
    signal.removeEventListener('abort', abort);
    client.close();
  }
}
async function message(client: ImapFlow, uid: number) {
  const size = await client.fetchOne(String(uid), { size: true }, { uid: true });
  if (!size || !size.size || size.size > 32 * 1024 * 1024)
    throw new Error('邮件不存在或超出 32 MiB 读取上限。');
  const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
  if (!msg || !msg.source) throw new Error('邮件已移动或删除。');
  return simpleParser(msg.source, { skipImageLinks: true });
}
export class QQMail {
  private confirmations = new Map<string, { hash: string; expires: number }>();
  constructor(
    private read: () => string,
    private save: (value: string) => void,
  ) {}
  private account(): Account {
    const value = this.read();
    if (!value) throw new Error('请先配置 QQ 邮箱授权码。');
    const account = mailAccount.safeParse(JSON.parse(value));
    if (!account.success) throw new Error('请重新配置 QQ 邮箱的 IMAP 和 SMTP。');
    return account.data;
  }
  async verify(signal: AbortSignal, account = this.account()) {
    try {
      await imap(account, signal, async (c) => {
        await c.mailboxOpen('INBOX', { readOnly: true });
      });
    } catch {
      throw new Error('IMAP 收信验证失败，请检查服务器、端口、加密方式和邮箱授权码。');
    }
    signal.throwIfAborted();
    const transport = smtp(account);
    try {
      await transport.verify();
    } catch {
      throw new Error('SMTP 发信验证失败，请检查服务器、端口、加密方式和邮箱授权码。');
    } finally {
      transport.close();
    }
  }
  async configure(raw: unknown, signal: AbortSignal) {
    const parsed = mailAccount.safeParse(raw);
    if (!parsed.success) throw new Error('请填写完整的邮箱地址、授权码、服务器和端口。');
    await this.verify(signal, parsed.data);
    signal.throwIfAborted();
    this.save(JSON.stringify(parsed.data));
    const { password, ...settings } = parsed.data;
    return settings;
  }
  clear() {
    this.save('');
    this.confirmations.clear();
  }
  private confirm(key: string, op: Operation, args: Record<string, unknown>) {
    const { confirmationToken, ...content } = args;
    const hash = createHash('sha256')
      .update(JSON.stringify([key, op, content]))
      .digest('hex');
    for (const [id, r] of this.confirmations) if (r.expires <= Date.now()) this.confirmations.delete(id);
    if (typeof confirmationToken === 'string' && this.confirmations.get(confirmationToken)?.hash === hash) {
      this.confirmations.delete(confirmationToken);
      return;
    }
    const id = randomUUID();
    this.confirmations.set(id, { hash, expires: Date.now() + 600000 });
    return toolResult(
      { confirmationToken: id, message: '请向用户展示操作摘要并取得确认，再携带此凭据和相同参数执行。' },
      false,
    );
  }
  tools(check: () => void, key: string): PluginTools {
    const controller = new AbortController();
    return {
      open: async () =>
        Object.entries(operations).map(([name, [description, schema]]) => ({
          type: 'function',
          name: 'qq_mail_' + name,
          description,
          inputSchema: z.toJSONSchema(schema, { io: 'input' }) as JsonValue,
          deferLoading: false,
        })),
      close: async () => {
        controller.abort();
      },
      call: async (name, input) => {
        check();
        const op = name.slice('qq_mail_'.length) as Operation;
        const schema = operations[op]?.[1];
        if (!schema) throw new Error('未知邮箱工具。');
        const args = schema.parse(input);
        if (['SendMessage', 'ForwardMessage', 'ReplyMessage', 'DeleteMessage'].includes(op)) {
          const pending = this.confirm(key, op, args);
          if (pending) return pending;
        }
        return toolResult(await this.execute(op, args, this.account(), controller.signal, check));
      },
    };
  }
  private async execute(
    op: Operation,
    args: Record<string, unknown>,
    a: Account,
    signal: AbortSignal,
    check: () => void,
  ) {
    if (op === 'GetMe') return { address: a.address };
    const send = async (mail: SendMailOptions) => {
      signal.throwIfAborted();
      check();
      const transport = smtp(a);
      try {
        const result = await transport.sendMail({ ...mail, from: a.address });
        return { messageId: result.messageId, accepted: result.accepted, rejected: result.rejected };
      } finally {
        transport.close();
      }
    };
    if (op === 'SendMessage') {
      const data = compose.parse(args);
      return send({
        ...data,
        attachments: data.attachments?.map((f) => ({
          filename: f.filename,
          content: Buffer.from(f.base64, 'base64'),
        })),
      });
    }
    return imap(a, signal, async (c) => {
      if (op === 'ListFolders') return (await c.list()).map((f) => ({ path: f.path, usage: f.specialUse }));
      const box = await c.mailboxOpen(folder.parse(args.folder), { readOnly: op !== 'DeleteMessage' });
      const validity = String(box.uidValidity);
      if (op === 'ListMessages' || op === 'SearchMessages') {
        const { beforeUid, limit } = list.parse(args);
        if (beforeUid === 1 || !box.exists) return [];
        const found = await c.search(
          {
            ...(op === 'SearchMessages' ? { text: String(args.query) } : { all: true }),
            ...(beforeUid && { uid: '1:' + (beforeUid - 1) }),
          },
          { uid: true },
        );
        const ids = found && found.slice(-limit);
        if (!ids || !ids.length) return [];
        const rows = await c.fetchAll(ids, { envelope: true, uid: true }, { uid: true });
        return rows
          .sort((x, y) => y.uid - x.uid)
          .map((m) => ({
            folder: box.path,
            uid: m.uid,
            uidValidity: validity,
            subject: m.envelope?.subject,
            from: m.envelope?.from,
            date: m.envelope?.date,
          }));
      }
      const { uid, uidValidity } = ref.parse(args);
      if (validity !== uidValidity) throw new Error('邮箱文件夹已更新，请重新查找该邮件。');
      if (op === 'DeleteMessage') {
        const trash = (await c.list()).find((f) => f.specialUse === '\\Trash');
        if (!trash || trash.path === box.path) throw new Error('无法将此邮件移入垃圾箱。');
        check();
        if (!(await c.messageMove(String(uid), trash.path, { uid: true }))) throw new Error('移动邮件失败。');
        return { movedTo: trash.path };
      }
      const m = await message(c, uid);
      const attachments = m.attachments.map((f, index) => ({
        index,
        filename: f.filename,
        size: f.size,
        contentType: f.contentType,
      }));
      if (op === 'ListAttachments') return attachments;
      if (op === 'GetMessage')
        return {
          subject: m.subject,
          date: m.date,
          from: m.from?.text,
          to: m.to,
          text: m.text?.slice(0, 120000),
          truncated: (m.text?.length ?? 0) > 120000,
          attachments,
        };
      if (op === 'DownloadAttachment') {
        const f = m.attachments[Number(args.index)];
        if (!f || f.size > 1024 * 1024) throw new Error('附件不存在或超出 1 MiB 下载上限。');
        return { filename: f.filename, base64: f.content.toString('base64') };
      }
      if (op === 'ReplyMessage') {
        const to = (m.replyTo ?? m.from)?.value.map((v) => v.address).filter(Boolean) as string[] | undefined;
        if (!to?.length) throw new Error('原邮件没有回复地址。');
        return send({
          to,
          subject: 'Re: ' + (m.subject ?? ''),
          text: String(args.text),
          inReplyTo: m.messageId,
          references: [...[m.references ?? []].flat(), ...(m.messageId ? [m.messageId] : [])],
        });
      }
      return send({
        to: recipients.parse(args.to),
        subject: 'Fwd: ' + (m.subject ?? ''),
        text: String(args.text) + '\n\n' + (m.text ?? ''),
        attachments: m.attachments.map((f) => ({
          filename: f.filename,
          content: f.content,
          contentType: f.contentType,
        })),
      });
    });
  }
}
