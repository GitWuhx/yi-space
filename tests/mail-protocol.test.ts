import { it, expect } from 'vitest';
import { createServer, getCACertificates, setDefaultCACertificates, type TLSSocket } from 'node:tls';
import { createInterface } from 'node:readline';
import { generate } from 'selfsigned';
import { QQMail } from '../src/main/plugins/qq-mail';
import { defaultMailSettings } from '../src/shared/plugins';

it('authenticates IMAP and SMTP, reads a message and sends a confirmed reply over TLS', async () => {
  const cert = await generate([{ name: 'commonName', value: 'localhost' }], {
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: true },
      {
        name: 'subjectAltName',
        altNames: [
          { type: 7, ip: '127.0.0.1' },
          { type: 2, value: 'localhost' },
        ],
      },
    ],
  });
  const roots = getCACertificates('default');
  setDefaultCACertificates([...roots, cert.cert]);
  const sockets = new Set<TLSSocket>();
  const servers: ReturnType<typeof createServer>[] = [];
  let sent = '',
    smtpAuth = false,
    stored = '';
  const source =
    'From: Sender <sender@example.com>\r\nTo: test@qq.com\r\nSubject: Hello\r\nMessage-ID: <hello@example.com>\r\n\r\nTest message.';
  async function listen(kind: 'smtp' | 'imap') {
    const server = createServer({ key: cert.private, cert: cert.cert }, (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {});
      let data = false;
      socket.write(kind === 'smtp' ? '220 local fixture\r\n' : '* OK [CAPABILITY IMAP4rev1] test server\r\n');
      createInterface({ input: socket }).on('line', (line) => {
        if (kind === 'smtp') {
          if (data) {
            if (line === '.') {
              data = false;
              socket.write('250 accepted\r\n');
            } else sent += line + '\n';
            return;
          }
          const verb = line.split(' ')[0];
          if (verb === 'EHLO') socket.write('250-localhost\r\n250 AUTH PLAIN\r\n');
          else if (verb === 'AUTH') {
            smtpAuth = Buffer.from(line.split(' ')[2], 'base64')
              .toString()
              .endsWith('test@qq.com\x00test-pass');
            socket.write(smtpAuth ? '235 auth ok\r\n' : '535 invalid\r\n');
          } else if (verb === 'DATA') {
            data = true;
            socket.write('354 go ahead\r\n');
          } else if (verb === 'QUIT') socket.end('221 bye\r\n');
          else socket.write('250 ok\r\n');
          return;
        }
        const [tag, command] = line.split(' ');
        if (command === 'CAPABILITY') socket.write('* CAPABILITY IMAP4rev1\r\n');
        if (command === 'LOGIN' && !line.includes('test-pass')) {
          socket.write(tag + ' NO invalid\r\n');
          return;
        }
        if (command === 'LIST') socket.write('* LIST () "/" "INBOX"\r\n');
        if (command === 'EXAMINE' || command === 'SELECT')
          socket.write('* FLAGS ()\r\n* 1 EXISTS\r\n* OK [UIDVALIDITY 1] valid\r\n');
        if (line.includes('UID SEARCH')) socket.write('* SEARCH 1\r\n');
        if (line.includes('UID FETCH')) {
          if (line.includes('BODY.PEEK[]'))
            socket.write(
              '* 1 FETCH (UID 1 BODY[] {' + Buffer.byteLength(source) + '}\r\n' + source + ')\r\n',
            );
          else if (line.includes('RFC822.SIZE'))
            socket.write('* 1 FETCH (UID 1 RFC822.SIZE ' + Buffer.byteLength(source) + ')\r\n');
          else socket.write('* 1 FETCH (UID 1 ENVELOPE (NIL "Hello" NIL NIL NIL NIL NIL NIL NIL NIL))\r\n');
        }
        socket.write(tag + ' OK done\r\n');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    servers.push(server);
    return (server.address() as { port: number }).port;
  }
  try {
    const account = {
      ...defaultMailSettings,
      address: 'test@qq.com',
      password: 'test-pass',
      imapHost: '127.0.0.1',
      smtpHost: '127.0.0.1',
      imapPort: await listen('imap'),
      smtpPort: await listen('smtp'),
    };
    const mail = new QQMail(
      () => stored,
      (v) => {
        stored = v;
      },
    );
    await expect(
      mail.configure({ ...account, password: 'wrong' }, AbortSignal.timeout(10000)),
    ).rejects.toThrow('IMAP');
    expect(stored).toBe('');
    expect(await mail.configure(account, AbortSignal.timeout(10000))).not.toHaveProperty('password');
    expect(smtpAuth).toBe(true);
    const tools = mail.tools(() => {}, 'test');
    const result = async (name: string, args: Record<string, unknown>) =>
      JSON.parse((await tools.call('qq_mail_' + name, args)).contentItems[0].text);
    const messages = await result('ListMessages', {});
    expect(messages[0]).toMatchObject({ uid: 1, uidValidity: '1', subject: 'Hello' });
    const ref = { uid: 1, uidValidity: '1' };
    expect((await result('GetMessage', ref)).text).toContain('Test message.');
    const args = { ...ref, text: 'Received' };
    const pending = await result('ReplyMessage', args);
    expect(sent).toBe('');
    await result('ReplyMessage', { ...args, confirmationToken: pending.confirmationToken });
    expect(sent).toContain('To: sender@example.com');
    expect(sent).toContain('In-Reply-To: <hello@example.com>');
    await tools.close();
  } finally {
    for (const s of sockets) s.destroy();
    for (const server of servers) await new Promise<void>((r) => server.close(() => r()));
    setDefaultCACertificates(roots);
  }
}, 30000);
