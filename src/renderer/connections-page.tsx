import { useEffect, useState } from 'react';
import { InstallProgress, ManualInstall, type Installation } from './cli-install';
import {
  Plus,
  Plug,
  ArrowUpRight,
  ArrowDownLeft,
  RefreshCw,
  Pause,
  Play,
  Trash2,
  Check,
  Search,
  MessageCircle,
  Send,
  ShieldCheck,
  LoaderCircle,
  Folder,
  Link2,
  ChevronRight,
} from 'lucide-react';
import type { Snapshot } from '../shared/types';
import { connectionLabels, connectionTools, WEIXIN_PUSH_LIMIT, type ConnectionKind, type ConnectionLogin, type FeishuEnvironment } from '../shared/connections';
import { Modal, IconButton, type Act } from './ui';
import { EngineMark } from './codex-mark';
import { workEngines } from '../shared/work-engines';
import { compareListOrder } from '../shared/list-order';
import { ConversationAvatar } from './conversation-avatar';
import { partitionConversations } from '../shared/conversation-list';
import './connections.css';
import { Splitter, useSavedPanelWidth } from './chat-widgets';

function ToolMark({ kind, small = false }: { kind: ConnectionKind; small?: boolean }) {
  if (kind === 'feishu') return <span className={`weixin-mark feishu-mark ${small ? 'small' : ''}`} aria-hidden="true"><Send size={small ? 20 : 29} /></span>;
  return (
    <span className={`weixin-mark ${small ? 'small' : ''}`} aria-hidden="true">
      <MessageCircle size={small ? 21 : 30} strokeWidth={2.2} />
      <span>••</span>
    </span>
  );
}
const when = (at?: number) => (at ? new Date(at).toLocaleString('zh-CN', { hour12: false }) : '暂无');

function FeishuScanProgress({ login }: { login: ConnectionLogin }) {
  const complete = login.feishuStage === 'binding' || login.status === 'confirmed';
  const current = login.feishuStage === 'user' ? 1 : 0;
  const failed = login.status === 'failed' || login.status === 'expired';
  return (
    <div className="feishu-scan-progress">
      <strong role="status">{complete ? '两步验证已完成' : `第 ${current + 1} 步，共 2 步`}</strong>
      <ol aria-label="飞书私聊扫码进度">
        {['配置机器人', '确认私聊账号'].map((label, index) => {
          const done = complete || index < current;
          const active = !done && index === current;
          return (
            <li key={label} className={done ? 'done' : active ? (failed ? 'failed' : 'current') : ''}
              aria-current={active ? 'step' : undefined}>
              <b aria-hidden="true">{done ? <Check size={13} /> : index + 1}</b>
              <span>{label}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function bindingConversations(state: Snapshot, query = '') {
  const { pinned, regular } = partitionConversations(state.conversations.filter(c => !c.scheduleId), query);
  return [...pinned, ...regular];
}

function openDesktopProjects(state: Snapshot, query = '') {
  const open = new Set(state.terminalProcesses.filter(p => p.acpConnected).map(p => p.id));
  const search = query.trim().toLowerCase();
  return state.terminalProjects.slice().sort(compareListOrder).flatMap(project => {
    const sessions = state.terminals.filter(t => t.projectId === project.id && open.has(t.id)
      && [project.name, t.name, workEngines[t.engine].name].some(name => name.toLowerCase().includes(search)))
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || compareListOrder(a, b));
    return sessions.length ? [{ project, sessions }] : [];
  });
}

export function ConnectionsPage({
  state,
  act,
  active,
  onOpenConversation,
  onOpenDesktop,
}: {
  state: Snapshot;
  act: Act;
  active: boolean;
  onOpenConversation: (id: string) => void;
  onOpenDesktop: (id: string) => void;
}) {
  const data = state.connections ?? { records: [], activities: [] };
  const list = useSavedPanelWidth(state.settings, act, 'connectionsList', 230);
  const [selected, setSelected] = useState('');
  const [adding, setAdding] = useState<ConnectionKind | 'choose'>();
  const [removing, setRemoving] = useState(false);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');
  const [code, setCode] = useState('');
  const record = data.records.find((r) => r.id === selected) ?? data.records[0];
  const feishu = record?.kind === 'feishu';
  const channel = feishu ? '飞书' : '微信';
  const privateLogin = feishu && record.mode === 'p2p' && record.login?.feishuStage &&
    (record.status !== 'paused' || ['failed', 'expired'].includes(record.login.status)) ? record.login : undefined;
  const conversations = bindingConversations(state);
  const desktop = record?.targetKind === 'acp';
  const conversation = !desktop && conversations.find(c => c.id === record?.conversationId);
  const terminal = desktop && state.terminals.find(t => t.id === record.conversationId);
  const projects = openDesktopProjects(state);
  const ready = !!conversation || (desktop && projects.some(p => p.sessions.some(t => t.id === record.conversationId)));
  const pendingLogin = !!record?.login && !['confirmed', 'expired', 'failed'].includes(record.login.status);
  const run = async (method: string, input?: unknown) => {
    setBusy(method);
    try {
      return await act(method, input);
    } finally {
      setBusy('');
    }
  };
  useEffect(() => {
    setCode('');
    setRemoving(false);
  }, [record?.id]);
  if (!active) return null;
  return (
    <section className="workbench connections-page" aria-label="连接管理">
      <aside className="workbench-list connections-list" style={{ width: list.width }}>
        <header>
          <h2>连接</h2>
          <IconButton title="新增连接" onClick={() => setAdding('choose')}>
            <Plus size={19} />
          </IconButton>
        </header>
        <label className="connection-search">
          <Search size={15} />
          <input
            aria-label="搜索连接"
            placeholder="搜索连接"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="workbench-items">
          {data.records
            .filter((r) => r.name.toLowerCase().includes(query.toLowerCase()))
            .map((r) => (
              <button
                key={r.id}
                className={`workbench-item connection-list-item ${r.id === record?.id ? 'selected' : ''}`}
                onClick={() => setSelected(r.id)}
              >
                <ToolMark kind={r.kind} small />
                <span>
                  <strong>{r.name}</strong>
                  <small>
                    {(r.targetKind === 'acp' ? state.terminals : state.conversations).find(c => c.id === r.conversationId)?.name ?? '会话不可用'}
                  </small>
                </span>
                <i className={`connection-dot ${r.status}`} title={connectionLabels[r.status]} />
              </button>
            ))}
          {!data.records.length && (
            <p className="connection-list-empty">
              连接你的工具
              <br />
              在熟悉的地方继续对话
            </p>
          )}
        </div>
        <footer>
          <Plug size={14} />
          <span>
            {data.records.filter((r) => r.status === 'connected').length} 个连接在线 · {data.records.length}{' '}
            个已保存
          </span>
        </footer>
      </aside>
      <Splitter {...list.splitter} label="调整连接列表宽度" />
      <main className="workbench-main">
        <header className="workbench-header">
          <div>
            <strong>{record?.name ?? '工具连接'}</strong>
            <small>{record ? '一个连接，一个专属会话' : '把消息带进来，让协作延续到常用工具'}</small>
          </div>
          {record && (
            <>
              <button
                disabled={!!busy || pendingLogin || !record.account || (!record.enabled && !ready)}
                onClick={() => void run('connection.update', { id: record.id, enabled: !record.enabled })}
              >
                {record.enabled ? <Pause size={15} /> : <Play size={15} />}
                {record.enabled ? '暂停' : '启用'}
              </button>
              <IconButton title="移除连接" disabled={!!busy} onClick={() => setRemoving(true)}>
                <Trash2 size={17} />
              </IconButton>
            </>
          )}
        </header>
        {data.error && (
          <p className="workbench-error" role="alert">
            {data.error}
          </p>
        )}
        <div className="connection-content">
          {!record ? (
            <div className="connection-welcome">
              <div className="connection-hero-icon">
                <Plug size={30} strokeWidth={1.6} />
              </div>
              <small className="connection-eyebrow">你的工具，你的空间</small>
              <h1>让对话，自然连接。</h1>
              <p>
                把常用工具连接到现有会话。
                <br />
                无论从哪里发起，AI 伙伴都能接着处理。
              </p>
              <div className="connection-tool-grid">
                {connectionTools.map((tool) => (
                  <button className="connection-tool-card" key={tool.kind} onClick={() => setAdding(tool.kind)}>
                    <ToolMark kind={tool.kind} />
                    <span>
                      <strong>
                        {tool.name}
                        <em>{tool.kind === 'weixin' ? '内置' : 'CLI'}</em>
                      </strong>
                      <small>{tool.description}</small>
                    </span>
                    <Plus size={19} />
                  </button>
                ))}
              </div>
              <div className="connection-steps">
                <span>
                  <b>1</b>选择工具
                </span>
                <ChevronRight size={14} />
                <span>
                  <b>2</b>绑定会话
                </span>
                <ChevronRight size={14} />
                <span>
                  <b>3</b>扫码连接
                </span>
              </div>
              <p className="connection-footnote">
                <ShieldCheck size={15} />
                登录凭据加密保存在本机
              </p>
            </div>
          ) : (
            <>
              <section className="connection-summary">
                <ToolMark kind={record.kind} />
                <div>
                  <div className="connection-summary-title">
                    <h2>{channel}{feishu && (record.mode === 'group' ? '群聊' : '私聊')}</h2>
                    <span className={`connection-state ${record.status}`}>
                      <i className={`connection-dot ${record.status}`} />
                      {connectionLabels[record.status]}
                    </span>
                  </div>
                  <p>
                    {feishu ? (record.chatId || '绑定机器人的私聊') : record.activated
                      ? '微信消息与所选会话保持联动'
                      : record.status === 'connected'
                        ? '请在微信中给机器人发送第一条消息，激活对话'
                        : '扫码后，在微信中继续与 AI 伙伴交流'}
                  </p>
                </div>
              </section>
              <div className="connection-detail-grid">
                <div className="connection-settings">
                  <section className="connection-card">
                    <h3>
                      <Link2 size={17} />
                      绑定会话
                    </h3>
                    {conversation && (
                      <button
                        className="connection-conversation"
                        onClick={() => onOpenConversation(conversation.id)}
                      >
                        <ConversationAvatar
                          conversation={conversation}
                          agents={state.agents}
                          userAvatar={state.settings.userProfile?.avatar}
                          size={38}
                        />
                        <span>
                          <strong>{conversation.name}</strong>
                          <small>
                            {conversation.kind === 'group'
                              ? '群聊 · 按群回复设置接收消息'
                              : '单聊 · 当前 AI 伙伴接收消息'}
                          </small>
                        </span>
                        <ArrowUpRight size={17} />
                      </button>
                    )}
                    {terminal && (
                      <button className="connection-conversation" disabled={!ready} onClick={() => onOpenDesktop(terminal.id)}>
                        <EngineMark engine={terminal.engine} size={28} />
                        <span><strong>{terminal.name}</strong><small>{state.terminalProjects.find(p => p.id === terminal.projectId)?.name} · {terminal.remoteEndpoint ? '远程ACP' : '桌面端 ACP'}</small></span>
                        <ArrowUpRight size={17} />
                      </button>
                    )}
                    <label>
                      更换会话
                      <select
                        aria-label="绑定会话"
                        disabled={record.enabled || pendingLogin || !!busy}
                        value={desktop ? 'acp:' + record.conversationId : record.conversationId}
                        onChange={e => {
                          const value = e.target.value;
                          const isAcp = value.startsWith('acp:');
                          void run('connection.update', { id: record.id, targetKind: isAcp ? 'acp' : 'chat', conversationId: isAcp ? value.slice(4) : value });
                        }}
                      >
                        {!ready && <option value={desktop ? 'acp:' + record.conversationId : record.conversationId} disabled>{terminal ? terminal.name + ' · 未开启' : '请选择会话'}</option>}
                        <optgroup label="聊天会话">{conversations
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} · {c.kind === 'group' ? '群聊' : '单聊'}
                            </option>
                          ))}</optgroup>
                        {projects.map(({ project, sessions }) => <optgroup key={project.id} label={'桌面端 · ' + project.name}>
                          {sessions.map(t => <option key={t.id} value={'acp:' + t.id}>{t.name} · {t.remoteEndpoint ? '远程ACP' : 'ACP'}</option>)}
                        </optgroup>)}
                      </select>
                    </label>
                    <small className="muted">暂停连接后可以更换，历史消息保留在原会话。</small>
                  </section>
                  <section className="connection-card">
                    <h3>连接信息</h3>
                    <label>
                      备注名称
                      <input
                        key={record.id + record.name}
                        aria-label="连接备注名称"
                        defaultValue={record.name}
                        maxLength={40}
                        onBlur={(e) => {
                          const name = e.target.value.trim();
                          if (name && name !== record.name)
                            void run('connection.update', { id: record.id, name });
                        }}
                      />
                    </label>
                    <dl>
                      <dt>最近接收</dt>
                      <dd>{when(record.lastReceivedAt)}</dd>
                      <dt>最近发送</dt>
                      <dd>{when(record.lastSentAt)}</dd>
                      <dt>连接时间</dt>
                      <dd>{when(record.createdAt)}</dd>
                    </dl>
                  </section>
                </div>
                <section className="connection-card connection-login-card">
                  <h3>{pendingLogin ? '扫码连接' + channel : '连接状态'}</h3>
                  {privateLogin && <FeishuScanProgress login={privateLogin} />}
                  {record.login?.qrImage && pendingLogin ? (
                    <div className="connection-qr">
                      <img src={record.login.qrImage} alt={privateLogin
                        ? (privateLogin.feishuStage === 'user' ? '飞书私聊账号授权二维码' : '飞书机器人配置二维码')
                        : channel + '连接二维码'} />
                      {record.login.status === 'scaned' && (
                        <span className="qr-scanned">
                          <Check size={36} />
                          已扫码
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className={`connection-status-illustration ${record.status}`}>
                      {record.login?.status === 'creating' ? (
                        <LoaderCircle size={40} className="spin" />
                      ) : record.status === 'connected' ? (
                        <Check size={40} />
                      ) : (
                        <Plug size={40} strokeWidth={1.4} />
                      )}
                    </div>
                  )}
                  <strong className={feishu ? 'feishu-login-message' : undefined} aria-live="polite">
                    {((privateLogin || record.status !== 'paused') && record.login?.message) ||
                      (record.status === 'connected'
                        ? channel + '已连接'
                        : record.status === 'paused'
                          ? '收发已暂停'
                          : '连接' + channel + '，开始对话')}
                  </strong>
                  {pendingLogin && record.login?.url && (
                    <button onClick={() => void act('link.open', record.login!.url)}>
                      {privateLogin?.feishuStage === 'user' ? '打开账号授权页' : '打开飞书配置页'}
                    </button>
                  )}
                  {record.error && (
                    <p className="connection-error" role="alert">
                      {record.error}
                    </p>
                  )}
                  {record.login?.status === 'need_verifycode' && (
                    <form
                      className="connection-verify"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void run('connection.verify', { id: record.id, code }).then((ok) => {
                          if (ok) setCode('');
                        });
                      }}
                    >
                      <label>
                        手机显示的验证数字
                        <input
                          autoComplete="off"
                          inputMode="numeric"
                          aria-label="微信验证数字"
                          value={code}
                          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 12))}
                        />
                      </label>
                      <button className="primary" disabled={!code || !!busy || record.login.verifying}>
                        确认验证
                      </button>
                    </form>
                  )}
                  {pendingLogin ? (
                    <button disabled={!!busy} onClick={() => void run('connection.cancelLogin', record.id)}>
                      取消扫码
                    </button>
                  ) : (
                    <button
                      className={record.status === 'connected' ? '' : 'primary'}
                      disabled={!!busy || !ready}
                      onClick={() => void run('connection.login', record.id)}
                    >
                      <RefreshCw size={15} />
                      {feishu ? (record.account ? '重新连接飞书 CLI' : '配置飞书机器人') : record.account ? '重新扫码连接' : '获取微信二维码'}
                    </button>
                  )}
                  <p className="connection-footnote">
                    {feishu ? (record.mode === 'group' ? '在群里 @ 机器人，回复会发回群聊。' : '机器人会在飞书私聊中回复你。')
                      : desktop ? '微信私聊文字会进入桌面端会话，本轮文字回复会发回微信。' : '微信私聊文字会进入绑定会话，AI 的完整回复和图片会同步到微信。'}
                    <br />
                    连接期间请保持 YiSpace 运行，可最小化到托盘。
                  </p>
                </section>
              </div>
              <div className="connection-info">
                <ShieldCheck size={17} />
                <span>
                  {feishu ? '飞书私聊文字或指定群里 @ 机器人的文字会进入绑定会话，AI 的完整文字回复会发回该飞书会话。' :
                    <>受微信安全限制，两次用户回复之间最多可推送 {WEIXIN_PUSH_LIMIT} 条消息。用户在微信回复任意消息后，额度恢复为 {WEIXIN_PUSH_LIMIT} 条。文字分段和图片分别计数。<br />
                    <strong>剩余可推送 {record.remainingPushes ?? 0} 条</strong>{record.enabled && !record.remainingPushes && ' · 等待微信回复'}</>}
                </span>
              </div>
              <section className="connection-card connection-commands">
                <h3>停止执行</h3>
                <div>
                  <code>/stop</code>
                  <span>立即停止绑定会话的全部执行</span>
                </div>
              </section>
              <section className="connection-card connection-activity">
                <h3>
                  最近收发
                  <span>{data.activities.filter((a) => a.connectionId === record.id).length} 条记录</span>
                </h3>
                {!data.activities.some((a) => a.connectionId === record.id) ? (
                  <p className="connection-activity-empty">
                    连接成功后，在{channel}发送一句话试试。收发结果会显示在这里。
                  </p>
                ) : (
                  data.activities
                    .filter((a) => a.connectionId === record.id)
                    .slice(0, 50)
                    .map((a) => (
                      <details key={a.id}>
                        <summary>
                          {a.direction === 'in' ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />}
                          <span className="activity-preview">
                            <strong>{a.direction === 'in' ? channel + ' → 会话' : '会话 → ' + channel}</strong>
                            <span>{a.text}</span>
                          </span>
                          <small>{when(a.createdAt)}</small>
                          <em className={a.status}>
                            {
                              {
                                pending: '等待处理',
                                sending: '发送中',
                                sent: a.direction === 'in' ? '已接收' : '已发送',
                                failed: '失败',
                                unknown: '结果待核对',
                                cancelled: '已取消',
                              }[a.status]
                            }
                          </em>
                        </summary>
                        <div className="activity-body">
                          <p>{a.text}</p>
                          {a.error && <p className="connection-error">{a.error}</p>}
                          {a.status === 'failed' &&
                            a.retryable !== false &&
                            !a.error?.includes('文字过长') && (
                              <button
                                disabled={!!busy || !record.enabled}
                                onClick={() => void run('connection.retry', a.id)}
                              >
                                重试此消息
                              </button>
                            )}
                        </div>
                      </details>
                    ))
                )}
              </section>
            </>
          )}
        </div>
      </main>
      {adding && (
        <AddConnection
          initial={adding}
          state={state}
          act={act}
          onClose={() => setAdding(undefined)}
          onCreated={(id) => {
            setSelected(id);
            setAdding(undefined);
            void run('connection.login', id);
          }}
        />
      )}
      {removing && record && (
        <Modal title="移除连接" onClose={() => setRemoving(false)} className="connection-remove-modal">
          <div className="connection-remove-body">
            <p>移除「{record.name}」{feishu ? '并停止飞书收发。飞书 CLI 中的应用配置可继续使用。' : '并清除本机微信登录凭据。'}绑定会话和聊天记录会保留。</p>
            <div className="row end">
              <button onClick={() => setRemoving(false)}>取消</button>
              <button
                className="danger"
                disabled={!!busy}
                onClick={() =>
                  void run('connection.remove', record.id).then((ok) => {
                    if (ok) {
                      setRemoving(false);
                      setSelected('');
                    }
                  })
                }
              >
                确认移除
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}

function FeishuCheck({ act, next, back }: { act: Act; next: (env: FeishuEnvironment) => void; back: () => void }) {
  const [env, setEnv] = useState<FeishuEnvironment>();
  const [busy, setBusy] = useState('check');
  const [installation, setInstallation] = useState<(Installation & { part: 'cli' | 'im' })>();
  const [failed, setFailed] = useState<'cli' | 'im'>();
  useEffect(() => {
    let active = true;
    void act('connection.feishu.check').then(result => {
      if (active) { setEnv(result); setBusy(''); }
    });
    return () => { active = false; };
  }, [act]);
  async function update(part: 'check' | 'cli' | 'im') {
    setBusy(part);
    setFailed(undefined);
    if (part !== 'check') setInstallation({ part, startedAt: performance.now(), complete: false });
    try {
      const result = part === 'check' ? await act('connection.feishu.check') : await act('connection.feishu.install', part);
      if (result) setEnv(result);
      if (part !== 'check') {
        if (result?.[part]) setInstallation(i => i && { ...i, complete: true });
        else { setInstallation(undefined); setFailed(part); }
      }
    } finally { setBusy(''); }
  }
  return <>
    <h3>飞书环境检测</h3>
    {(['node', 'cli', 'im'] as const).map(part => {
      const label = { node: 'Node.js', cli: '飞书 CLI', im: '飞书 IM 插件' }[part];
      return <div key={part}><div className="feishu-check">
        <strong>{label}</strong><small>{typeof env?.[part] === 'string' ? env[part] : ''}</small>
        <span className={env?.[part] ? 'installed' : ''}>{busy === 'check' ? '检测中…' : !env ? '检测失败' : env[part] ? '已安装' : '未安装'}</span>
        {env && !env[part] && (part === 'node' ? <button onClick={() => void act('link.open', 'https://nodejs.org/zh-cn/download')}>Node.js 官网</button>
          : <button disabled={!!busy || !env?.node || (part === 'im' && !env.cli)}
            onClick={() => void update(part)}>{busy === part ? '安装中…' : '安装' + label}</button>)}
      </div>
        {installation?.part === part && <InstallProgress label={label} installation={installation} />}
        {part !== 'node' && env && !env[part] && (part === 'cli' || env.cli) &&
          busy !== part && <ManualInstall part={part} failed={failed === part} />}
      </div>;
    })}
    <div className="connection-form-actions">
      <button onClick={back} disabled={!!busy}>上一步</button>
      <button disabled={!!busy} onClick={() => void update('check')}>重新检测</button>
      <button className="primary" disabled={!!busy || !env?.node || !env.cli || !env.im} onClick={() => env && next(env)}>下一步</button>
    </div>
  </>;
}

function AddConnection({
  initial,
  state,
  act,
  onClose,
  onCreated,
}: {
  initial: ConnectionKind | 'choose';
  state: Snapshot;
  act: Act;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [kind, choose] = useState<ConnectionKind | 'choose'>(initial);
  const [step, setStep] = useState(initial === 'choose' ? 0 : initial === 'feishu' ? 1 : 2);
  const [name, setName] = useState(initial === 'feishu' ? '我的飞书' : '我的微信');
  const [mode, setMode] = useState<'group' | 'p2p'>('p2p');
  const [chatId, setChatId] = useState('');
  const [profiles, setProfiles] = useState<NonNullable<FeishuEnvironment['profiles']>>([]);
  const [profile, setProfile] = useState('');
  const [conversationId, setConversationId] = useState('');
  const [targetKind, setTargetKind] = useState<'chat' | 'acp'>('chat');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const conversations = bindingConversations(state, query);
  const projects = openDesktopProjects(state, query);
  const valid = targetKind === 'acp'
    ? state.terminalProcesses.some(p => p.id === conversationId && p.acpConnected)
    : state.conversations.some(c => c.id === conversationId && !c.archivedAt && !c.scheduleId);
  return (
    <Modal title="新增连接" onClose={onClose} className="connection-add-modal">
      <div className="connection-add-body">
        <div className="connection-steps">
          <span className={step === 0 ? 'current' : ''}>
            <b>{step > 0 ? <Check size={13} /> : 1}</b>选择工具
          </span>
          <ChevronRight size={14} />
          {kind === 'feishu' && <span className={step === 1 ? 'current' : ''}>环境检测</span>}
          <span className={step === 2 ? 'current' : ''}>
            <b>2</b>绑定会话
          </span>
          <ChevronRight size={14} />
          <span>
            <b>3</b>扫码连接
          </span>
        </div>
        {step === 0 ? (
          <>
            <h3>选择要连接的工具</h3>
            <p className="muted">为每个连接指定一个会话，随时可以暂停或更换。</p>
            {connectionTools.map((tool) => (
              <button key={tool.kind} className="connection-tool-card" onClick={() => {
                choose(tool.kind); setName('我的' + tool.name); setStep(tool.kind === 'feishu' ? 1 : 2);
              }}>
                <ToolMark kind={tool.kind} />
                <span>
                  <strong>
                    {tool.name}
                    <em>{tool.kind === 'feishu' ? 'CLI' : '内置'}</em>
                  </strong>
                  <small>{tool.description}</small>
                </span>
                <ChevronRight size={18} />
              </button>
            ))}
          </>
        ) : step === 1 ? (
          <FeishuCheck act={act} back={() => setStep(0)} next={env => {
            const options = env.profiles ?? [];
            setProfiles(options); setProfile(options.find(p => p.active)?.name ?? ''); setStep(2);
          }} />
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!valid || busy) return;
              setBusy(true);
              void act('connection.create', { kind, name, conversationId, targetKind, ...(kind === 'feishu' && { mode, ...(mode === 'group' && { chatId: chatId.trim() }), profile: profile || undefined }) })
                .then((id) => {
                  if (id) onCreated(id);
                })
                .finally(() => setBusy(false));
            }}
          >
            {kind === 'feishu' && <>
              {!!profiles.length && <label>飞书 CLI 配置<select value={profile} onChange={e => setProfile(e.target.value)}>
                {profiles.map(p => <option key={p.name} value={p.name}>{p.name}{p.active ? '（当前）' : ''}</option>)}
                <option value="">扫码或打开链接配置机器人</option></select></label>}
              <label>飞书会话类型<select value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
                <option value="p2p">私聊</option><option value="group">群聊</option></select></label>
              {mode === 'group' ? (
                <label>飞书群会话 ID<input required placeholder="oc_…" value={chatId} onChange={e => setChatId(e.target.value)} />
                  <small>填写已邀请机器人加入的群会话 ID。</small></label>
              ) : (
                <p className="muted feishu-scan-hint">
                  {profile ? '将使用所选机器人的配置。若私聊账号尚未授权，下一步会显示账号二维码。'
                    : '首次连接需扫两张码。先配置机器人，再用接收私聊的飞书账号扫码确认。'}
                </p>
              )}
            </>}
            <label>
              连接备注
              <input
                aria-label="新连接备注"
                maxLength={40}
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              选择一个会话
              <span className="connection-search">
                <Search size={15} />
                <input
                  aria-label="搜索绑定会话"
                  placeholder="搜索项目或会话名称"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </span>
            </label>
            <div className="connection-picker" role="group" aria-label="选择绑定会话">
              {!!conversations.length && <h4>聊天会话</h4>}
              {conversations
                .map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    aria-pressed={targetKind === 'chat' && conversationId === c.id}
                    className={targetKind === 'chat' && conversationId === c.id ? 'selected' : ''}
                    onClick={() => { setTargetKind('chat'); setConversationId(c.id); }}
                  >
                    <ConversationAvatar
                      conversation={c}
                      agents={state.agents}
                      userAvatar={state.settings.userProfile?.avatar}
                      size={34}
                    />
                    <span>
                      <strong>{c.name}</strong>
                      <small>{c.kind === 'group' ? '群聊' : '单聊'}</small>
                    </span>
                    {targetKind === 'chat' && conversationId === c.id && <Check size={17} />}
                  </button>
                ))}
              <h4>桌面端 ACP</h4>
              {projects.map(({ project, sessions }) => <section key={project.id} aria-label={project.name}>
                <h5><Folder size={14} />{project.name}</h5>
                {sessions.map(t => {
                  const selected = targetKind === 'acp' && conversationId === t.id;
                  return <button key={t.id} type="button" aria-pressed={selected} className={selected ? 'selected' : ''}
                    onClick={() => { setTargetKind('acp'); setConversationId(t.id); }}>
                    <EngineMark engine={t.engine} size={20} />
                    <span><strong>{t.name}</strong><small>{workEngines[t.engine].name} · {t.remoteEndpoint ? '远程ACP' : 'ACP'}</small></span>
                    {selected && <Check size={17} />}
                  </button>;
                })}
              </section>)}
              {!projects.length && <p>{query.trim() ? '没有匹配的已开启桌面端会话。' : '在「终端与桌面端」打开项目的桌面端会话并连接 ACP 后，即可在此选择。'}</p>}
            </div>
            <div className="connection-form-actions">
              <button type="button" onClick={() => setStep(kind === 'feishu' ? 1 : 0)}>
                上一步
              </button>
              <button className="primary" disabled={!valid || !name.trim() || busy ||
                (kind === 'feishu' && mode === 'group' && !/^oc_[\w-]{1,128}$/.test(chatId.trim()))}>
                {busy ? '正在保存…' : kind === 'feishu' ? (mode === 'p2p' ? '开始连接私聊' : '配置飞书机器人') : '生成微信二维码'}
              </button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
