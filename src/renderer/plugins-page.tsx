import { useEffect, useState } from 'react';
import { Plus, FolderInput, Check, Circle } from 'lucide-react';
import { defaultMailSettings, type Plugin } from '../shared/plugins';
import { Modal, type Act } from './ui';
import { PluginLogo } from './plugin-logo';
import { PluginSwitch } from './plugin-switch';
import { InstallProgress, ManualInstall, type Installation } from './cli-install';
import { CopyButton } from './copy-button';
import './plugins.css';

function AccountSetup({
  plugin,
  busy,
  act,
  submit,
}: {
  plugin: Plugin;
  busy: boolean;
  act: Act;
  submit: (data: Record<string, unknown>) => Promise<void>;
}) {
  const [settings, setSettings] = useState(plugin.mailSettings ?? defaultMailSettings);
  const [secret, setSecret] = useState('');
  const email = plugin.id === 'qq-mail';
  return (
    <form
      className="plugin-account-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(email ? { account: { ...settings, password: secret.trim() } } : { token: secret.trim() });
      }}
    >
      {email ? (
        <>
          <p>登录 QQ 邮箱网页版，在「设置」的账号安全设置中开启 IMAP/SMTP 服务，生成客户端授权码。</p>
          <button type="button" onClick={() => void act('link.open', 'https://mail.qq.com/')}>
            打开 QQ 邮箱
          </button>
          <label>
            邮箱地址
            <input
              type="email"
              required
              value={settings.address}
              placeholder="你的账号@qq.com"
              onChange={(e) => setSettings({ ...settings, address: e.target.value.trim() })}
            />
          </label>
        </>
      ) : (
        <>
          <p>登录腾讯文档，在官方页面获取个人 Token，然后粘贴到下方。</p>
          <button
            type="button"
            onClick={() => void act('link.open', 'https://docs.qq.com/open/auth/mcp.html')}
          >
            获取腾讯文档 Token
          </button>
        </>
      )}
      <label>
        {email ? '邮箱授权码' : '腾讯文档个人 Token'}
        <input
          type="password"
          required
          autoComplete="new-password"
          spellCheck={false}
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
      </label>
      {email && (
        <details>
          <summary>收发服务器设置</summary>
          {(['imap', 'smtp'] as const).map((protocol) => (
            <fieldset key={protocol}>
              <legend>{protocol === 'imap' ? 'IMAP 收信' : 'SMTP 发信'}</legend>
              <label>
                服务器
                <input
                  required
                  aria-label={protocol.toUpperCase() + ' 服务器'}
                  value={settings[(protocol + 'Host') as 'imapHost' | 'smtpHost']}
                  onChange={(e) => setSettings({ ...settings, [protocol + 'Host']: e.target.value.trim() })}
                />
              </label>
              <label>
                端口
                <input
                  required
                  type="number"
                  min="1"
                  max="65535"
                  aria-label={protocol.toUpperCase() + ' 端口'}
                  value={settings[(protocol + 'Port') as 'imapPort' | 'smtpPort'] || ''}
                  onChange={(e) => setSettings({ ...settings, [protocol + 'Port']: Number(e.target.value) })}
                />
              </label>
              <label>
                加密方式
                <select
                  aria-label={protocol.toUpperCase() + ' 加密方式'}
                  value={settings[(protocol + 'Tls') as 'imapTls' | 'smtpTls']}
                  onChange={(e) => setSettings({ ...settings, [protocol + 'Tls']: e.target.value })}
                >
                  <option value="tls">SSL/TLS</option>
                  <option value="starttls">STARTTLS</option>
                </select>
              </label>
            </fieldset>
          ))}
        </details>
      )}
      <button className="primary" disabled={busy || !secret.trim() || (email && !settings.address)}>
        {busy ? '正在验证连接…' : '验证并开启'}
      </button>
    </form>
  );
}

export function PluginsPage({
  plugins,
  autoStart,
  act,
  active,
}: {
  plugins: Plugin[];
  autoStart: boolean;
  act: Act;
  active: boolean;
}) {
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [editor, setEditor] = useState<{ id?: string; name: string; body: string }>();
  const [remove, setRemove] = useState<Plugin>();
  const [wizard, setWizard] = useState<{ id: string; step: 1 | 2 | 3; installation?: Installation; installFailed?: boolean; loginCommand?: string }>();
  const current = plugins.find((p) => p.id === wizard?.id);
  async function perform(method: string, id: string, enabled?: boolean, data?: Record<string, unknown>) {
    setBusy((old) => ({ ...old, [id]: method }));
    try {
      return await act('plugin.' + method, { id, enabled, ...data });
    } finally {
      setBusy((old) => ({ ...old, [id]: '' }));
    }
  }
  useEffect(() => {
    if (active) {
      void perform('check', 'qq-mail');
      void perform('check', 'tencent-docs');
      void perform('check', 'tmeet');
    }
  }, [active, act]);
  function openWizard(id: string) {
    setWizard({ id, step: 1 });
    void perform('check', id);
  }
  async function installMeeting() {
    const installation = { startedAt: performance.now(), complete: false };
    setWizard(w => w && { ...w, installation, installFailed: false });
    const installed = await perform('install', 'tmeet');
    setWizard(w => w?.installation !== installation ? w : installed
      ? { ...w, installation: { ...installation, complete: true }, step: 2 }
      : { ...w, installation: undefined, installFailed: true });
  }
  function closeWizard() {
    if (wizard && busy[wizard.id]) void act('plugin.cancel', { id: wizard.id });
    setWizard(undefined);
  }
  if (!active) return null;
  return (
    <section className="plugins-page" aria-label="插件管理">
      <header>
        <h1>插件</h1>
        <div className="row">
          <button onClick={() => void act('plugin.import')}>
            <FolderInput size={16} />
            导入技能文件夹
          </button>
          <button className="primary" onClick={() => setEditor({ name: '', body: '' })}>
            <Plus size={16} />
            新增插件
          </button>
        </div>
      </header>
      <label className="plugin-autostart">
        <input
          type="checkbox"
          checked={autoStart}
          onChange={(e) => void act('plugin.autoStart', e.target.checked)}
        />
        启动 YiSpace 时自动开启上次已开启的内置插件
      </label>
      <div className="plugin-list">
        {plugins.map((p) => {
          const builtin = p.kind === 'builtin';
          const operation = busy[p.id];
          return (
            <article className="plugin-card" key={p.id} aria-label={p.name}>
              <div className="plugin-title">
                <PluginLogo id={p.id} />
                <div>
                  <h2>{p.name}</h2>
                  <small>{builtin ? 'YiSpace 官方内置插件' : '自定义技能'}</small>
                </div>
              </div>
              <div className="plugin-state">
                <PluginSwitch
                  label={'开启' + p.name}
                  checked={p.enabled}
                  disabled={!!operation}
                  onChange={(enabled) => {
                    if (enabled && builtin && !p.configured) openWizard(p.id);
                    else void perform('toggle', p.id, enabled);
                  }}
                >
                  {p.enabled ? '已开启' : '已关闭'}
                </PluginSwitch>
                {builtin && (
                  <span className={p.connected ? 'connected' : ''}>
                    <Circle size={7} fill="currentColor" />
                    {operation === 'toggle' ? '连接中…' : p.connected ? '已连接' : '未连接'}
                  </span>
                )}
              </div>
              <div className="plugin-actions">
                {builtin ? (
                  <>
                    <small>
                      {operation === 'check'
                        ? '检测中…'
                        : p.id === 'qq-mail'
                          ? 'IMAP / SMTP'
                          : p.id === 'tencent-docs'
                            ? '官方 MCP'
                            : !p.checked
                              ? '待检测'
                              : p.installed
                                ? 'CLI 已安装'
                                : 'CLI 未安装'}
                    </small>
                    <button disabled={!!operation} onClick={() => openWizard(p.id)}>
                      {p.configured
                        ? '重新配置'
                          : p.checked && !p.installed && p.id === 'tmeet'
                            ? '安装插件'
                            : '配置插件'}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      onClick={async () => {
                        const body = await act('plugin.read', { id: p.id });
                        if (typeof body === 'string') setEditor({ id: p.id, name: p.name, body });
                      }}
                    >
                      编辑
                    </button>
                    <button onClick={() => setRemove(p)}>删除</button>
                  </>
                )}
              </div>
              {builtin && p.error && (
                <p className="plugin-error" role="alert">
                  {p.error}
                </p>
              )}
            </article>
          );
        })}
      </div>
      {wizard && current && (
        <Modal title={current.name + '设置'} onClose={closeWizard}>
          <div className="form-content plugin-wizard">
            <ol>
              {['检测安装', '配置授权', '完成'].map((label, i) => (
                <li key={label} aria-current={wizard.step === i + 1 ? 'step' : undefined}>
                  {wizard.step > i + 1 ? <Check size={14} /> : i + 1} {label}
                </li>
              ))}
            </ol>
            {wizard.installation && wizard.step < 3 && <InstallProgress label="腾讯会议 CLI" installation={wizard.installation} />}
            {wizard.step === 1 && (
              <>
                <p>
                  {busy[current.id]
                    ? busy[current.id] === 'install'
                      ? '正在安装…'
                      : '正在检测…'
                    : (current.detail ?? '请检测插件所需的环境。')}
                </p>
                {current.id === 'tmeet' && !busy[current.id] && (!current.installed || wizard.installFailed) &&
                  <ManualInstall part="tmeet" failed={wizard.installFailed} />}
                <div className="plugin-wizard-actions">
                  {!busy[current.id] &&
                    (!current.checked || !current.installed || wizard.installFailed) && (
                      <button onClick={() => void perform('check', current.id)}>重新检测</button>
                    )}
                  {current.id === 'tmeet' && current.installed &&
                    <button disabled={!!busy[current.id]} onClick={() => void installMeeting()}>重新安装 CLI</button>}
                  {current.id === 'tmeet' &&
                    current.checked &&
                    !current.installed &&
                    current.detail?.includes('需要 Node.js') && (
                      <button onClick={() => void act('link.open', 'https://nodejs.org/zh-cn/download')}>
                        Node.js 官网
                      </button>
                    )}
                  <button
                    className="primary"
                    disabled={
                      !!busy[current.id] || !current.checked || (current.id === 'qq-mail' && !current.installed)
                    }
                    onClick={async () => {
                      if (!current.installed && current.id === 'tmeet') return installMeeting();
                      if (!current.installed && !(await perform('install', current.id))) return;
                      setWizard((w) => (w && w.id === current.id ? { ...w, step: 2 } : w));
                    }}
                  >
                    {current.installed ? '下一步' : '安装并继续'}
                  </button>
                </div>
              </>
            )}
            {wizard.step === 2 && current.id !== 'tmeet' && (
              <AccountSetup
                key={current.id}
                plugin={current}
                busy={!!busy[current.id]}
                act={act}
                submit={async (data) => {
                  if (await perform('configure', current.id, undefined, data))
                    setWizard((w) => (w?.id === current.id ? { ...w, step: 3 } : w));
                }}
              />
            )}
            {wizard.step === 2 && current.id === 'tmeet' && (
              <>
                <p>{busy[current.id] ? '正在检查或等待授权…' : '已有有效登录可直接开启。首次登录请在授权页确认。'}</p>
                {wizard.loginCommand && <div className="cli-login-command">
                  <p>在 PowerShell 执行并打开终端显示的授权链接。完成后点击「配置并授权」。</p>
                  <pre>{wizard.loginCommand}</pre><CopyButton value={wizard.loginCommand} label="复制授权命令" />
                </div>}
                <div className="plugin-wizard-actions">
                  <button disabled={!!busy[current.id]} onClick={() => setWizard({ id: current.id, step: 1 })}>返回检测安装</button>
                  {!wizard.loginCommand && <button disabled={!!busy[current.id]} onClick={async () => {
                    const loginCommand = await act('plugin.meetingLoginCommand', { id: current.id });
                    if (typeof loginCommand === 'string') setWizard(w => w?.id === current.id ? { ...w, loginCommand } : w);
                  }}>手动授权命令</button>}
                  <button
                    className="primary"
                    disabled={!!busy[current.id]}
                    onClick={async () => {
                      if (await perform('configure', current.id))
                        setWizard((w) => (w && w.id === current.id ? { ...w, step: 3 } : w));
                    }}
                  >
                    配置并授权
                  </button>
                </div>
              </>
            )}
            {wizard.step !== 3 && current.error && (
              <p role="alert" className="plugin-error">
                {current.error}
              </p>
            )}
            {wizard.step === 3 && (
              <>
                <p>
                  <Check size={18} /> {current.name}已连接并开启，可在会话中勾选。
                </p>
                <div className="plugin-wizard-actions">
                  <button className="primary" onClick={closeWizard}>完成</button>
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
      {editor && (
        <Modal title={editor.id ? '编辑插件' : '新增插件'} onClose={() => setEditor(undefined)}>
          <form
            className="form-content"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await act('plugin.save', editor)) setEditor(undefined);
            }}
          >
            <label>
              插件名称
              <input
                required
                maxLength={100}
                value={editor.name}
                onChange={(e) => setEditor({ ...editor, name: e.target.value })}
              />
            </label>
            <label>
              技能说明（SKILL.md）
              <textarea
                rows={12}
                required
                value={editor.body}
                onChange={(e) => setEditor({ ...editor, body: e.target.value })}
              />
            </label>
            <button className="primary" disabled={!editor.body.trim() || !editor.name.trim()}>
              保存插件
            </button>
          </form>
        </Modal>
      )}
      {remove && (
        <Modal title="删除自定义插件" onClose={() => setRemove(undefined)}>
          <div className="form-content">
            <p>删除「{remove.name}」及其导入副本，并从所有会话移除。</p>
            <button
              className="danger"
              onClick={async () => {
                if (await perform('delete', remove.id)) setRemove(undefined);
              }}
            >
              确认删除
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
