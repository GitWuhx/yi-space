import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Store, addMessage } from '../src/main/store';
import { ConnectionManager, type ConnectionDependencies } from '../src/main/connections/manager';
import { feishuCli, type FeishuEvent } from '../src/main/connections/feishu-cli';
import { archiveAndNewConversation, archiveConversation, deleteArchivedConversations } from '../src/main/conversation-list';
import { weixinBaseUrl, WeixinError, type WeixinRequest } from '../src/main/connections/weixin-api';
import {
  bindConnectionCommand,
  executeConnectionCommand,
  questionNotification,
} from '../src/main/connections/commands';

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const cleanup of cleanups.splice(0)) cleanup();
});
async function until(condition: () => boolean) {
  await vi.waitFor(() => expect(condition()).toBe(true), { timeout: 1500, interval: 5 });
}
function fixture(feishu?: typeof feishuCli, acp?: ConnectionDependencies['acp']) {
  const root = mkdtempSync(join(tmpdir(), 'yispace-connections-'));
  const store = new Store(root);
  store.mutate((s) => {
    for (const id of ['one', 'two'])
      s.conversations.push({
        id,
        kind: 'direct',
        name: id,
        avatar: '',
        members: ['A'],
        leaderId: 'A',
        createdAt: 1,
        updatedAt: 1,
        readSeq: 0,
      });
  });
  const key = randomBytes(32);
  const encrypt = (text: string) => {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(text), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  };
  const decrypt = (buffer: Buffer) => {
    const cipher = createDecipheriv('aes-256-gcm', key, buffer.subarray(0, 12));
    cipher.setAuthTag(buffer.subarray(12, 28));
    return Buffer.concat([cipher.update(buffer.subarray(28)), cipher.final()]).toString();
  };
  let inbound: any[] = [];
  let loginStatus = 'confirmed';
  let loginUser = 'owner';
  let failSend = false;
  let receives = 0;
  let prepare: (() => Promise<void>) | undefined;
  const sent: any[] = [];
  const uploads: any[] = [];
  const respond = vi.fn((interactionId: string, answer: unknown) =>
    store.mutate((s) => {
      const interaction = s.interactions.find((i) => i.id === interactionId)!;
      interaction.state = 'answered';
      interaction.answer = answer;
    }),
  );
  const stop = vi.fn(async (_conversationId: string) => {});
  const request: WeixinRequest = async (_base, endpoint, options) => {
    if (endpoint.includes('get_bot_qrcode'))
      return { qrcode: 'qr-secret', qrcode_img_content: 'https://weixin.qq.com/fixture' };
    if (endpoint.includes('get_qrcode_status'))
      return {
        status: loginStatus,
        bot_token: 'BOT_SECRET',
        ilink_bot_id: `bot-${loginUser}`,
        ilink_user_id: loginUser,
      };
    if (endpoint.includes('getupdates')) return { get_updates_buf: 'cursor', msgs: inbound.splice(0) };
    if (endpoint.includes('getuploadurl')) {
      uploads.push(options!.body);
      return { upload_param: 'test/image' };
    }
    if (endpoint.includes('sendmessage')) {
      sent.push(options!.body);
      if (failSend) throw new WeixinError('timeout', false, true, true);
      return {};
    }
    throw new Error('unexpected endpoint');
  };
  const dependencies = {
    acp,
    feishu,
    encrypt,
    decrypt,
    request,
    command: async (input: any) =>
      executeConnectionCommand(store, { respond, stop }, input.conversationId, input.command),
    receive: async (input: any) => {
      await prepare?.();
      if (!manager.canReceive(input.source.connectionId, input.clientId)) throw new Error('Input cancelled');
      receives++;
      return store.mutate((s) => {
        const m = addMessage(s, {
          conversationId: input.conversationId,
          sender: 'user',
          senderId: 'user',
          senderName: '我',
          avatar: '',
          text: input.text,
          kind: 'text',
          attachments: [],
          mentions: [],
          source: input.source,
        });
        m.id = input.clientId;
        return m;
      });
    },
  };
  let manager = new ConnectionManager(store, dependencies);
  manager.start();
  cleanups.push(() => {
    manager.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const create = async (conversationId = 'one') =>
    (await manager.call('connection.create', { name: '微信', kind: 'weixin', conversationId })) as string;
  const connect = async (id: string) => {
    await manager.call('connection.login', id);
    manager.tick();
    await until(() => manager.snapshot().records.find((r) => r.id === id)?.status === 'connected');
  };
  const poll = async (id: string, messages: any[], waitForReceive = true) => {
    inbound.push(...messages);
    (manager as any).nextPoll.delete(id);
    manager.tick();
    await until(() => !(manager as any).polling.has(id));
    manager.tick();
    if (waitForReceive)
      await until(() => !(manager as any).receiving.has(id) && !(manager as any).stopping.has(id));
  };
  const message = (id: string, from = 'owner') => ({
    message_id: id,
    from_user_id: from,
    message_type: 1,
    context_token: 'CONTEXT_SECRET',
    item_list: [{ type: 1, text_item: { text: `hello-${id}` } }],
  });
  return {
    root,
    store,
    get manager() {
      return manager;
    },
    create,
    connect,
    poll,
    message,
    sent,
    uploads,
    respond,
    stop,
    setPrepare: (callback: () => Promise<void>) => {
      prepare = callback;
    },
    addQuestion: (id: string, conversationId = 'one', kind = 'questions') =>
      store.mutate((s) => {
        s.runs.push({
          id: `run-${id}`,
          conversationId,
          agentId: 'A',
          status: 'waiting_user',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          workspace: root,
        } as any);
        s.interactions.push({
          id,
          runId: `run-${id}`,
          state: 'pending',
          kind,
          title: `需要哪个文件 ${id}`,
          method: 'item/tool/call',
          requestId: id,
          createdAt: Date.now(),
          payload: { questions: [{ id: 'answer', question: '需要哪个文件？' }] },
        } as any);
      }),
    get receives() {
      return receives;
    },
    setFailSend: () => {
      failSend = true;
    },
    setLoginUser: (user: string) => {
      loginUser = user;
    },
    setLoginStatus: (status: string) => {
      loginStatus = status;
    },
    restart: () => {
      manager.stop();
      manager = new ConnectionManager(store, dependencies);
      manager.start();
    },
  };
}

it('routes ACP turns only to their originating Weixin or Feishu connection and preserves offline bindings', async () => {
  const replies: ((text: string) => void)[] = [];
  let open = false;
  let emit!: (event: FeishuEvent) => void;
  const acp = {
    isOpen: (id: string) => id === 'desktop' && open,
    send: vi.fn(async (_id: string, _text: string, accepting: () => boolean, reply: (text: string) => void) => {
      expect(accepting()).toBe(true);
      replies.push(reply);
    }),
    stop: vi.fn(async () => true),
  };
  const cli = {
    ...feishuCli,
    check: async () => ({ node: 'v22', cli: '1', im: true }),
    configure: async () => ({ botId: 'ou_bot', name: '机器人' }),
    groupMode: async () => 'group',
    send: vi.fn(async () => 'oc_target'),
    history: async (_profile: string, _chat: string, _mode: string, _since: number, _until: number, _signal: AbortSignal, onEvent: typeof emit) => { emit = onEvent; },
  };
  const f = fixture(cli, acp);
  f.store.mutate(s => s.terminals.push({ id: 'desktop', mode: 'acp', engine: 'codex', workspace: f.root, name: 'Work', createdAt: 1, updatedAt: 1 }));
  const target = { conversationId: 'desktop', targetKind: 'acp', name: 'Work' };
  const create = (kind: 'weixin' | 'feishu') => f.manager.call('connection.create', { ...target, kind,
    ...(kind === 'feishu' && { mode: 'group', chatId: 'oc_target', profile: 'fixture' }) }) as Promise<string>;
  await expect(create('weixin')).rejects.toThrow('打开');
  open = true;
  const wx = await create('weixin'), fs = await create('feishu');
  await f.connect(wx);
  await f.connect(fs);
  await f.poll(wx, [f.message('wx')]);
  emit({ type: 'im.message.receive_v1', sender_type: 'user', sender_id: 'ou_user', message_id: 'om_fs',
    chat_type: 'group', chat_id: 'oc_target', message_type: 'text', content: 'from feishu', mentions: [{ id: 'ou_bot' }] });
  f.manager.tick();
  await until(() => replies.length === 2);
  expect(acp.send.mock.calls.map(args => args.slice(0, 2))).toEqual([['desktop', 'hello-wx'], ['desktop', 'from feishu']]);
  replies[1]('飞书回答'); replies[0]('微信回答'); replies[0]('重复回执');
  f.manager.tick();
  await until(() => f.manager.snapshot().activities.filter(a => a.direction === 'out' && a.status === 'sent').length === 2);
  expect(f.sent[0].msg.item_list[0].text_item.text).toBe('微信回答');
  expect(cli.send).toHaveBeenCalledWith('fixture', 'oc_target', '飞书回答', expect.any(String), expect.any(AbortSignal));
  expect(f.receives).toBe(0);
  await f.poll(wx, [{ ...f.message('stop'), item_list: [{ type: 1, text_item: { text: '/stop' } }] }]);
  expect(acp.stop).toHaveBeenCalledOnce();
  await f.poll(wx, [f.message('later')]);
  await f.manager.call('connection.update', { id: wx, enabled: false });
  await f.manager.call('connection.update', { id: wx, conversationId: 'two' });
  replies[2]('旧绑定回复');
  expect(f.manager.snapshot().activities.some(a => a.text === '旧绑定回复')).toBe(false);
  open = false;
  f.restart();
  expect(f.manager.snapshot().records.find(r => r.id === fs)).toMatchObject({ targetKind: 'acp', enabled: true, conversationId: 'desktop', status: 'error' });
  open = true;
  expect(f.manager.snapshot().records.find(r => r.id === fs)?.status).toBe('connected');
});

it('holds the eleventh push until a fresh owner reply, including non-text, and persists the budget', async () => {
  const f = fixture();
  const id = await f.create();
  await f.connect(id);
  const remaining = () => f.manager.snapshot().records[0].remainingPushes;
  expect(remaining()).toBe(0);
  await f.poll(id, [f.message('first')]);
  expect(remaining()).toBe(10);
  f.store.mutate(s => {
    for (let i = 0; i < 11; i++) addMessage(s, { conversationId: 'one', sender: 'agent', senderId: 'A',
      senderName: 'A', avatar: '', text: '推送' + i, kind: 'text', attachments: [], mentions: [] });
  });
  for (let i = 1; i <= 10; i++) {
    f.manager.tick();
    await until(() => f.manager.snapshot().activities.filter(a => a.direction === 'out' && a.status === 'sent').length === i);
  }
  f.restart();
  await f.poll(id, [f.message('first'), f.message('other', 'someone-else')]);
  expect(remaining()).toBe(0);
  expect(f.sent).toHaveLength(10);
  await f.poll(id, [{ ...f.message('photo'), item_list: [{ type: 2 }] }]);
  await until(() => f.sent.length === 11);
  expect(remaining()).toBe(9);
  await f.poll(id, [f.message('another')]);
  expect(remaining()).toBe(10);
});

it.each(['p2p', 'group'] as const)('binds Feishu %s, filters and deduplicates events and sends only to its chat', async mode => {
  let emit!: (event: FeishuEvent) => void;
  const cli = {
    ...feishuCli,
    check: async () => ({ node: 'v22', cli: '1.0', im: true }),
    configure: async () => ({ botId: 'ou_bot', name: '测试机器人' }),
    groupMode: async () => mode,
    send: vi.fn(async () => 'oc_target'),
    history: async (_profile: string, _chat: string, _mode: string, _since: number, _until: number, _signal: AbortSignal, onEvent: typeof emit) => {
      emit = onEvent;
    },
  };
  const f = fixture(cli);
  const id = await f.manager.call('connection.create', { kind: 'feishu', mode, name: '飞书',
    conversationId: 'one', chatId: mode === 'p2p' ? 'ou_owner' : 'oc_target', profile: 'fixture' }) as string;
  await f.connect(id);
  if (mode === 'p2p')
    expect(cli.send).toHaveBeenCalledWith('fixture', 'ou_owner', expect.stringContaining('绑定'), id, expect.any(AbortSignal));
  f.manager.tick();
  const event: FeishuEvent = { type: 'im.message.receive_v1', sender_type: 'user', sender_id: 'ou_owner',
    message_id: 'om_1', chat_type: mode, chat_id: 'oc_target', message_type: 'text', content: '你好',
    mentions: [{ id: 'ou_bot' }] };
  if (mode === 'group') {
    emit({ ...event, mentions: [{ id: 'ou_someone' }] });
  }
  emit({ ...event, sender_type: 'bot' });
  emit({ ...event, chat_id: 'oc_other' });
  expect(f.manager.snapshot().activities).toHaveLength(0);
  emit(event);
  emit(event);
  f.manager.tick();
  await until(() => f.receives === 1);
  expect(f.store.state.messages.at(-1)?.source).toEqual({ kind: 'feishu', connectionId: id });
  f.store.mutate(s => addMessage(s, { conversationId: 'one', sender: 'agent', senderId: 'A', senderName: 'A',
    avatar: '', text: '收到', kind: 'text', attachments: [], mentions: [] }));
  f.manager.tick();
  await until(() => f.manager.snapshot().activities.some(a => a.direction === 'out' && a.status === 'sent'));
  expect(cli.send).toHaveBeenCalledWith('fixture', 'oc_target', 'A\n收到', expect.any(String), expect.any(AbortSignal));
  f.restart();
  f.manager.tick();
  emit(event);
  expect(f.manager.snapshot().records[0].activated).toBe(true);
  expect(f.manager.snapshot().activities.filter(a => a.direction === 'in')).toHaveLength(1);
  await f.manager.call('connection.update', { id, enabled: false });
  emit({ ...event, message_id: 'om_paused' });
  expect(f.manager.snapshot().activities.filter(a => a.direction === 'in')).toHaveLength(1);
});

it('delivers a screenshot as a decryptable WeChat image and does not replay it after restart', async () => {
  const f = fixture();
  const id = await f.create();
  await f.connect(id);
  await f.poll(id, [f.message('activate')]);
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB1sAAAAASUVORK5CYII=', 'base64');
  const path = join(f.root, 'screenshot.png');
  writeFileSync(path, image);
  const cdn = vi.fn(async (url: URL, options: RequestInit) => {
    expect(url.hostname).toBe('novac2c.cdn.weixin.qq.com');
    expect(url.searchParams.get('encrypted_query_param')).toBe('test/image');
    const key = Buffer.from(f.uploads[0].aeskey, 'hex');
    const decipher = createDecipheriv('aes-128-ecb', key, null);
    expect(Buffer.concat([decipher.update(options.body as Buffer), decipher.final()])).toEqual(image);
    return new Response(null, { headers: { 'x-encrypted-param': 'download-image' } });
  });
  vi.stubGlobal('fetch', cdn);
  f.store.mutate((state) => {
    state.attachments.push({ id: 'image', path, name: 'screenshot.png', kind: 'file', result: true, mime: 'application/octet-stream', size: image.length });
    addMessage(state, { conversationId: 'one', sender: 'agent', senderId: 'A', senderName: '伙伴', avatar: '', text: '截图', kind: 'text', attachments: ['image'], mentions: [] });
  });
  f.manager.tick();
  await until(() => f.manager.snapshot().activities.some((a) => a.direction === 'out' && a.status === 'sent'));
  f.manager.tick();
  await until(() => f.sent.length === 2);
  expect(f.sent[0].msg.item_list[0].text_item.text).toBe('伙伴\n截图');
  const item = f.sent[1].msg.item_list[0];
  expect(item).toMatchObject({ type: 2, image_item: { media: { encrypt_query_param: 'download-image', encrypt_type: 1 } } });
  expect(Buffer.from(item.image_item.media.aes_key, 'base64').toString()).toBe(f.uploads[0].aeskey);
  f.restart();
  f.manager.tick();
  expect(cdn).toHaveBeenCalledTimes(1);
});

it.each(['archive-new', 'legacy-archive'])('retains activation, routes new messages and allows archived deletion after %s', async (mode) => {
  const f = fixture();
  f.store.mutate((state) => state.agents.push({ id: 'A', deleted: false } as any));
  const id = await f.create();
  await f.connect(id);
  await f.poll(id, [f.message('first')]);
  const successor = f.store.mutate((state) => mode === 'archive-new' ? archiveAndNewConversation(state, 'one').id : archiveConversation(state, 'one', true));
  f.restart();
  const record = f.manager.snapshot().records[0];
  expect(record).toMatchObject({ id, status: 'connected', account: 'owner', activated: true });
  expect(record.conversationId).not.toBe('one');
  if (successor) expect(record.conversationId).toBe(successor);
  await f.poll(id, [f.message('first'), f.message('second')]);
  expect(f.store.state.messages.filter((message) => message.conversationId === record.conversationId).map((message) => message.text)).toEqual(['hello-second']);
  f.store.mutate((state) => deleteArchivedConversations(state, ['one']));
  await f.manager.call('connection.login', id);
  expect(f.manager.snapshot().records[0].login?.qrImage).toMatch(/^data:image/);
});

it('requires a real conversation, generates a local QR and never exposes credentials', async () => {
  const f = fixture();
  await expect(
    f.manager.call('connection.create', { kind: 'weixin', name: 'wx', conversationId: 'missing' }),
  ).rejects.toThrow('会话');
  const id = await f.create();
  await f.manager.call('connection.login', id);
  expect(f.manager.snapshot().records[0].login?.qrImage).toMatch(/^data:image\/svg\+xml;base64,/);
  f.manager.tick();
  await until(() => f.manager.snapshot().records[0].status === 'connected');
  expect(JSON.stringify(f.manager.snapshot())).not.toContain('BOT_SECRET');
  expect(readFileSync(join(f.root, 'config', 'connections.bin')).includes(Buffer.from('BOT_SECRET'))).toBe(
    false,
  );
});

it('routes only the scanned owner to the selected conversation, with restart deduplication', async () => {
  const f = fixture(),
    id = await f.create('two');
  await f.connect(id);
  await f.poll(id, [
    f.message('1'),
    f.message('1'),
    f.message('foreign', 'other'),
    { ...f.message('group'), group_id: 'group' },
  ]);
  expect(f.receives).toBe(1);
  expect(f.store.state.messages[0]).toMatchObject({
    conversationId: 'two',
    text: 'hello-1',
    source: { kind: 'weixin', connectionId: id },
  });
  f.restart();
  await f.poll(id, [f.message('1')]);
  expect(f.receives).toBe(1);
  expect(JSON.stringify(f.manager.snapshot())).not.toContain('CONTEXT_SECRET');
});

it('does not send old history or streaming fragments, and sends a completed reply once', async () => {
  const f = fixture();
  const add = (text: string, runId?: string) =>
    f.store.mutate((s) =>
      addMessage(s, {
        conversationId: 'one',
        sender: 'agent',
        senderId: 'A',
        senderName: '伙伴',
        avatar: '',
        text,
        runId,
        kind: 'text',
        attachments: [],
        mentions: [],
      }),
    );
  add('old history');
  const id = await f.create();
  await f.connect(id);
  await f.poll(id, [f.message('activate')]);
  f.store.mutate((s) =>
    s.runs.push({
      id: 'run',
      conversationId: 'one',
      agentId: 'A',
      status: 'streaming',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      workspace: f.root,
    } as any),
  );
  const m = add('partial', 'run');
  f.manager.tick();
  expect(f.sent).toHaveLength(0);
  f.store.mutate((s) => {
    s.runs[0].status = 'completed';
    s.messages.find((x) => x.id === m.id)!.text = 'final reply';
  });
  f.manager.tick();
  await until(() => f.sent.length === 1);
  await until(() =>
    f.manager.snapshot().activities.some((a) => a.direction === 'out' && a.status === 'sent'),
  );
  f.manager.tick();
  expect(f.sent).toHaveLength(1);
  expect(JSON.stringify(f.sent)).toContain('final reply');
  expect(JSON.stringify(f.sent)).not.toContain('old history');
});

it('keeps uncertain sends visible without retrying, and cancels queued messages when paused', async () => {
  const f = fixture(),
    id = await f.create();
  await f.connect(id);
  await f.poll(id, [f.message('activate')]);
  f.setFailSend();
  f.store.mutate((s) =>
    addMessage(s, {
      conversationId: 'one',
      sender: 'agent',
      senderId: 'A',
      senderName: '伙伴',
      avatar: '',
      text: 'reply',
      kind: 'text',
      attachments: [],
      mentions: [],
    }),
  );
  f.manager.tick();
  await until(() => f.manager.snapshot().activities.some((a) => a.status === 'unknown'));
  const activity = f.manager.snapshot().activities.find((a) => a.status === 'unknown')!;
  await expect(f.manager.call('connection.retry', activity.id)).rejects.toThrow('未知');
  f.restart();
  f.manager.tick();
  expect(f.sent).toHaveLength(1);
  await f.manager.call('connection.update', { id, enabled: false });
  expect(f.manager.snapshot().records[0].status).toBe('paused');
  await f.manager.call('connection.update', { id, conversationId: 'two' });
  expect(f.manager.snapshot().records[0].conversationId).toBe('two');
});

it('supports several connections and rejects ambiguous duplicate accounts', async () => {
  const f = fixture(),
    one = await f.create();
  await f.connect(one);
  const two = await f.create('two');
  await f.manager.call('connection.login', two);
  f.manager.tick();
  await until(() => f.manager.snapshot().records[1].login?.status === 'failed');
  f.setLoginUser('second-owner');
  await f.connect(two);
  expect(f.manager.snapshot().records.filter((r) => r.status === 'connected')).toHaveLength(2);
  await expect(f.manager.call('connection.update', { id: one, conversationId: 'two' })).rejects.toThrow(
    '暂停',
  );
});

it('supports verification and cancellation without a stale confirmation re-binding', async () => {
  const f = fixture(),
    id = await f.create();
  f.setLoginStatus('need_verifycode');
  await f.manager.call('connection.login', id);
  f.manager.tick();
  await until(() => f.manager.snapshot().records[0].login?.status === 'need_verifycode');
  await expect(f.manager.call('connection.verify', { id, code: 'abc' })).rejects.toThrow();
  await f.manager.call('connection.verify', { id, code: '1234' });
  f.setLoginStatus('confirmed');
  f.manager.tick();
  await f.manager.call('connection.cancelLogin', id);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(f.manager.snapshot().records[0].account).toBeUndefined();
});

it('allows only official HTTPS WeChat service hosts', () => {
  expect(weixinBaseUrl('https://ilinkai.weixin.qq.com')).toBe('https://ilinkai.weixin.qq.com');
  for (const url of [
    'http://weixin.qq.com',
    'https://weixin.qq.com.evil.test',
    'https://user:secret@weixin.qq.com',
    'https://weixin.qq.com:8443',
    'https://weixin.qq.com/path',
  ])
    expect(() => weixinBaseUrl(url)).toThrow();
});

it('handles plain owner replies once, /stop locally, and other slash text as normal messages', async () => {
  const f = fixture(),
    id = await f.create();
  await f.connect(id);
  f.addQuestion('aaaaaaaa-1111-4111-a111-111111111111');
  f.addQuestion('bbbbbbbb-1111-4111-a111-111111111111', 'two');
  const cmd = (key: string, text: string, from = 'owner') => ({
    ...f.message(key, from),
    item_list: [{ type: 1, text_item: { text } }],
  });
  await f.poll(id, [
    cmd('stranger', 'report.pdf', 'someone-else'),
    cmd('foreign-stop', '/stop', 'someone-else'),
  ]);
  expect(f.respond).not.toHaveBeenCalled();
  expect(f.stop).not.toHaveBeenCalled();
  await f.poll(id, [cmd('approve', 'report.pdf'), cmd('approve', 'report.pdf')]);
  expect(f.receives).toBe(0);
  expect(f.respond).toHaveBeenCalledExactlyOnceWith('aaaaaaaa-1111-4111-a111-111111111111', {
    text: 'report.pdf',
  });
  expect(f.store.state.interactions[1].state).toBe('pending');
  f.restart();
  await f.poll(id, [cmd('approve', 'report.pdf')]);
  expect(f.respond).toHaveBeenCalledTimes(1);
  await f.poll(id, [cmd('stop', '/stop'), cmd('stop', '/stop')]);
  expect(f.stop).toHaveBeenCalledExactlyOnceWith('one');
  await f.poll(id, [cmd('unknown', '/未知')]);
  expect(f.receives).toBe(1);
  expect(f.respond).toHaveBeenCalledTimes(1);
  await f.poll(id, [cmd('ordinary', '正文里面的 /stop 是说明')]);
  expect(f.receives).toBe(2);
});

it('binds plain answers to one question and rejects ambiguous, stale or foreign requests', async () => {
  const f = fixture();
  const a = 'aaaaaaaa-1111-4111-a111-111111111111',
    b = 'bbbbbbbb-1111-4111-a111-111111111111';
  f.addQuestion(a);
  const bound = bindConnectionCommand(f.store.state, 'one', 'report.pdf')!;
  expect(bound).toEqual({ kind: 'answer', interactionId: a, text: 'report.pdf' });
  f.addQuestion(b);
  expect(bindConnectionCommand(f.store.state, 'one', 'report.pdf')?.kind).toBe('help');
  await executeConnectionCommand(f.store, f, 'one', bound);
  expect(f.respond).toHaveBeenCalledExactlyOnceWith(a, {
    text: 'report.pdf',
  });
  await executeConnectionCommand(f.store, f, 'one', bound);
  await executeConnectionCommand(f.store, f, 'two', { kind: 'answer', interactionId: b, text: 'report.pdf' });
  expect(f.respond).toHaveBeenCalledTimes(1);
  const notification = questionNotification(f.store.state, 'one', f.store.state.interactions[1], '伙伴');
  expect(notification).toContain('需要哪个文件');
  expect(notification).toContain('直接发送文字');
  expect(notification).toContain('/stop');
  expect(notification).not.toContain('/回复');
  f.store.mutate((s) => {
    s.interactions[1].kind = 'permission';
  });
  expect(bindConnectionCommand(f.store.state, 'one', 'report.pdf')).toBeUndefined();
});

it('does not replay a command whose persisted processing was interrupted by restart', async () => {
  const f = fixture(),
    id = await f.create();
  await f.connect(id);
  f.addQuestion('aaaaaaaa-1111-4111-a111-111111111111');
  await f.poll(id, [
    { ...f.message('approval'), item_list: [{ type: 1, text_item: { text: 'report.pdf' } }] },
  ]);
  expect(f.respond).toHaveBeenCalledTimes(1);
  // Simulate a crash after the side effect, before the receipt was committed.
  const activity = f.manager.snapshot().activities.find((a) => a.direction === 'in')!;
  (f.manager as any).mutate((d: any) => {
    const a = d.activities.find((a: any) => a.id === activity.id);
    a.status = 'pending';
    a.commandStarted = true;
  });
  f.restart();
  f.manager.tick();
  expect(f.manager.snapshot().activities.find((a) => a.id === activity.id)?.status).toBe('unknown');
  await expect(f.manager.call('connection.retry', activity.id)).rejects.toThrow('未知');
  expect(f.respond).toHaveBeenCalledTimes(1);
});

it('retires old approval commands without answering a question', async () => {
  const f = fixture();
  f.addQuestion('aaaaaaaa-1111-4111-a111-111111111111');
  expect(bindConnectionCommand(f.store.state, 'one', '/审批通过')).toBeUndefined();
  expect(
    await executeConnectionCommand(f.store, f, 'one', {
      kind: 'approve',
      interactionId: 'aaaaaaaa-1111-4111-a111-111111111111',
    }),
  ).toContain('已取消');
  expect(f.respond).not.toHaveBeenCalled();
});

it('processes /stop ahead of queued input even while previous input is still preparing', async () => {
  const f = fixture(),
    id = await f.create();
  await f.connect(id);
  let release!: () => void;
  const preparation = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.setPrepare(() => preparation);
  await f.poll(id, [f.message('slow')], false);
  expect((f.manager as any).receiving.has(id)).toBe(true);
  await f.poll(
    id,
    [
      f.message('queued'),
      {
        ...f.message('stop'),
        item_list: [{ type: 1, text_item: { text: '/stop' } }],
      },
    ],
    false,
  );
  await until(() => f.stop.mock.calls.length === 1);
  expect(f.stop).toHaveBeenCalledWith('one');
  release();
  await until(() => !(f.manager as any).receiving.has(id));
  expect(f.receives).toBe(0);
  expect(
    f.manager.snapshot().activities.filter((a) => a.direction === 'in' && a.status === 'cancelled'),
  ).toHaveLength(2);
});
