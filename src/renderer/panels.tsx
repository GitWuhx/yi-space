import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CodexImportPanel } from './codex-import';
import type { CodexSessionPreview } from '../shared/codex-import';
import {
  FolderOpen,
  Plus,
  Search,
  Trash2,
  Check,
  ShieldCheck,
  RefreshCw,
  Users,
  X,
  Github,
  ExternalLink,
  MessageSquare,
} from 'lucide-react';
import type { Agent, Conversation, Memory, Snapshot } from '../shared/types';
import { defaultGroupName } from '../shared/conversation';
import { Avatar, IconButton, Modal, type Act } from './ui';
import { CopyButton } from './copy-button';
import { ConversationAvatar } from './conversation-avatar';
import { LogsPanel } from './logs-panel';
import { ModelInput } from './model-input';
import { modelChoices, usesYxCatalog } from '../shared/model-catalog';
import { AgentModelsDialog } from './agent-models-dialog';
import { ContextLimitInput, modelContextLimit } from './context-limit';
import { ReasoningSelect } from './reasoning-select';
import { UpdatePanel } from './update-panel';
import { FEEDBACK_URL } from '../shared/update-source';
import { DEFAULT_REASONING_EFFORT, type ReasoningEffort } from '../shared/reasoning';
import { avatarPresets, defaultAvatar } from '../shared/presets';
import {
  BUILTIN_DEFAULT_MODEL,
  DEFAULT_REQUEST_RETRIES,
  MAX_REQUEST_RETRIES,
  BUILTIN_PROVIDER_BASE,
  BUILTIN_PROVIDER_NAME,
  USER_CONSOLE_URL,
} from '../shared/provider';

export function ProviderForm({
  state,
  act,
  onDone,
  first = false,
  showBrand = true,
}: {
  state: Snapshot;
  act: Act;
  onDone?: () => void;
  first?: boolean;
  showBrand?: boolean;
}) {
  const p = state.provider;
  const [builtin, setBuiltin] = useState(p.name === BUILTIN_PROVIDER_NAME);
  const [customBase, setCustomBase] = useState(p.name === BUILTIN_PROVIDER_NAME ? '' : p.baseUrl);
  const name = builtin ? BUILTIN_PROVIDER_NAME : '自定义供应商';
  const base = builtin ? BUILTIN_PROVIDER_BASE : customBase;
  const [key, setKey] = useState('');
  const [model, setModel] = useState(p.defaultModel);
  const [contextLimit, setContextLimit] = useState(String(modelContextLimit(p, p.defaultModel) ?? ''));
  const [requestRetries, setRequestRetries] = useState(String(p.requestRetries ?? DEFAULT_REQUEST_RETRIES));
  const [customDraft, setCustomDraft] = useState<string>();
  const [fetched, setFetched] = useState<string[]>();
  const official = usesYxCatalog(base);
  const sameBase = base.replace(/\/+$/, '') === p.baseUrl;
  const catalogIds = new Set(official ? p.yxCatalog?.models.map((item) => item.id) : []);
  const excluded = new Set(official ? p.yxCatalog?.unsupported : []);
  const savedCustom = sameBase
    ? (p.customModels ?? p.models.filter((id) => (!official || id !== BUILTIN_DEFAULT_MODEL) && !catalogIds.has(id)))
        .filter((id) => !excluded.has(id))
    : [];
  const customText = customDraft ?? savedCustom.join('\n');
  const customIds = [...new Set(customText.split('\n').map((id) => id.trim()).filter(Boolean))];
  const discovered = fetched ?? (sameBase ? p.models.filter((id) => !savedCustom.includes(id)) : []);
  const ids = official ? customIds : [...new Set([...discovered, ...customIds])];
  const choices = modelChoices({
    ...p,
    baseUrl: base,
    name,
    defaultModel: sameBase ? p.defaultModel : '',
    models: ids,
    customModels: customIds,
  });
  useEffect(() => {
    if (official) void window.yispace.call('provider.models', { baseUrl: BUILTIN_PROVIDER_BASE }).catch(() => {});
  }, [official]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [showAgentModels, setShowAgentModels] = useState(false);
  const agentCount = state.agents.filter((agent) => !agent.deleted).length;
  const hasKey = !!key.trim() || (p.hasKey && base === p.baseUrl);
  const loadModels = async () => {
    if (busy || !base.trim() || (!official && !hasKey)) return;
    setBusy(true);
    const result = await act('provider.models', { baseUrl: base, apiKey: key.trim() || undefined, force: true });
    setBusy(false);
    if (result) {
      if (!official) setFetched(result);
      setMessage(
        result.length ? `已获取 ${result.length} 个模型，可选择默认模型。` : '暂无模型，请填写模型 ID。',
      );
    }
  };
  const save = async () => {
    setBusy(true);
    const customModels = official && model.trim() && !catalogIds.has(model.trim()) && model.trim() !== BUILTIN_DEFAULT_MODEL
      ? [...new Set([...customIds, model.trim()])] : customIds;
    const ok = await act('provider.save', {
      name,
      baseUrl: base,
      apiKey: key || undefined,
      defaultModel: model,
      ...(!first && { defaultModelContextLimit: contextLimit ? Number(contextLimit) : null }),
      ...(!first && { requestRetries: Number(requestRetries) }),
      models: ids,
      customModels,
    });
    setBusy(false);
    if (ok) {
      setKey('');
      setMessage('已保存，联系人可单独选择模型。');
      onDone?.();
    }
  };
  return (
    <form
      className="provider-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {first && showBrand && (
        <div className="login-brand">
          <button
            type="button"
            className="brand-mark big"
            aria-label="打开意心 Ai 用户中心"
            onClick={() => void act('link.open', USER_CONSOLE_URL)}
          >
            <img src="./icon.png" alt="YiSpace" />
          </button>
          <h1>
            YiSpace <span>意空间</span>
          </h1>
          <p>让每一份想法，都有伙伴一起完成。</p>
        </div>
      )}
      <label>
        模型供应商
        <select
          aria-label="模型供应商"
          value={builtin ? '意心 Ai' : 'custom'}
          disabled={busy}
          onChange={(e) => {
            setBuiltin(e.target.value !== 'custom');
            setKey('');
            setModel(e.target.value === 'custom' ? '' : BUILTIN_DEFAULT_MODEL);
            setContextLimit(
              e.target.value === 'custom' || p.name !== BUILTIN_PROVIDER_NAME
                ? ''
                : String(modelContextLimit(p, BUILTIN_DEFAULT_MODEL) ?? ''),
            );
            setCustomDraft(undefined);
            setFetched(undefined);
            setMessage('');
          }}
        >
          <option>意心 Ai</option>
          <option value="custom">自定义供应商</option>
        </select>
      </label>
      {!builtin && (
        <label>
          API 基础地址
          <input
            aria-label="API 基础地址"
            value={customBase}
            disabled={busy}
            onChange={(e) => {
              setCustomBase(e.target.value);
              setCustomDraft(undefined);
              setFetched(undefined);
            }}
            placeholder="https://example.com/v1"
            required
          />
        </label>
      )}
      <label>
        API Key
        <input
          aria-label="API Key"
          type="password"
          required={first && !p.hasKey}
          disabled={busy}
          autoComplete="off"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onBlur={() => {
            if (key.trim() && !official) void loadModels();
          }}
          placeholder={p.hasKey && base === p.baseUrl ? '留空保留已保存的 Key' : '输入 API Key，自动获取模型'}
        />
      </label>
      <label>
        默认模型
        <div className="input-action">
          <ModelInput
            label="默认模型"
            value={model}
            onChange={(next) => {
              setModel(next);
              setContextLimit(base === p.baseUrl ? String(modelContextLimit(p, next.trim()) ?? '') : '');
            }}
            models={choices}
            placeholder="选择或填写模型 ID"
          />
          <button
            type="button"
            disabled={busy || (!official && !hasKey) || !base.trim()}
            onClick={() => void loadModels()}
          >
            <RefreshCw size={15} />
            {busy ? '获取中…' : '获取模型'}
          </button>
        </div>
      </label>
      <small
        className="single-line"
        title="默认模型用于新联系人，已有联系人可单独设置；模型列表不代表连接已验证。"
      >
        默认模型用于新联系人，可随时修改。
      </small>
      {!first && (
        <ContextLimitInput value={contextLimit} onChange={setContextLimit} disabled={!model.trim()} />
      )}
      {!first && (
        <label>
          自定义模型 ID（每行一个）
          <textarea
            rows={3}
            value={customText}
            placeholder="填写支持 Responses 的模型 ID"
            onChange={(e) => setCustomDraft(e.target.value)}
          />
        </label>
      )}
      {!first && (
        <label>
          模型请求失败重试次数
          <input
            type="number"
            min={0}
            max={MAX_REQUEST_RETRIES}
            step={1}
            required
            value={requestRetries}
            onChange={(e) => setRequestRetries(e.target.value)}
          />
          <small>
            可设 0–{MAX_REQUEST_RETRIES} 次，0 次关闭。前 5 次间隔 1 秒，此后依次等待 2、4、8、16
            秒，每次翻倍。
          </small>
        </label>
      )}
      <div className="row">
        <button
          type="button"
          disabled={busy || !model || !hasKey || !base.trim()}
          onClick={async () => {
            setBusy(true);
            const result = await act('provider.test', { baseUrl: base, model, apiKey: key || undefined });
            setBusy(false);
            if (result) setMessage(`${result.ok ? '✓' : '×'} ${result.detail}`);
          }}
        >
          <ShieldCheck size={16} />
          测试连接
        </button>
        <button className="primary" disabled={busy || (first && (!hasKey || !model.trim()))} type="submit">
          {busy ? '请稍候…' : first ? '保存并进入 YiSpace' : '保存配置'}
        </button>
        {!first && (
          <button
            type="button"
            disabled={busy || !agentCount}
            onClick={() => setShowAgentModels(true)}
            title="统一设置模型、思考等级或上下文展示上限"
          >
            <Users size={16} />
            应用到全部 AI 伙伴
          </button>
        )}
      </div>
      {!first && showAgentModels && (
        <AgentModelsDialog
          initialModel={model.trim() || p.defaultModel}
          initialContextLimit={contextLimit}
          models={choices}
          count={agentCount}
          act={act}
          onClose={() => setShowAgentModels(false)}
          onApplied={(count) => {
            setShowAgentModels(false);
            setMessage(`已应用到 ${count} 位 AI 伙伴。`);
          }}
        />
      )}
      {message && (
        <p className="notice provider-notice single-line" title={message} role="status">
          {message}
        </p>
      )}
      {first ? (
        <button type="button" className="text-button skip" onClick={() => void act('onboard.skip')}>
          跳过登录，直接进入
        </button>
      ) : (
        <>
          <p className="muted single-line" title="请在任务结束后更换供应商或 Key；联系人保留已选择的模型。">
            更换供应商或 Key 后，联系人保留已选择的模型。
          </p>
          <button
            type="button"
            className="danger"
            onClick={async () => {
              if (await act('provider.logout')) {
                setKey('');
                setMessage('已停止执行并清除凭据，聊天记录与文件保留。');
              }
            }}
          >
            退出登录并清除 API Key
          </button>
        </>
      )}
      {first && state.settings.signedOut && (
        <small className="single-line">已退出登录，本地内容保留；可重新配置或跳过。</small>
      )}
    </form>
  );
}

export function AgentForm({
  state,
  agent,
  act,
  onDone,
}: {
  state: Snapshot;
  agent?: Agent;
  act: Act;
  onDone: () => void;
}) {
  const [name, setName] = useState(agent?.name ?? '');
  const [avatar, setAvatar] = useState(agent?.avatar ?? defaultAvatar);
  const [description, setDescription] = useState(agent?.description ?? '');
  const [personality, setPersonality] = useState(agent?.personality ?? '');
  const [model, setModel] = useState(agent?.model ?? state.provider.defaultModel);
  const [contextLimit, setContextLimit] = useState(String(agent?.contextLimit ?? ''));
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(
    agent?.reasoningEffort ?? DEFAULT_REASONING_EFFORT,
  );
  const [workspace, setWorkspace] = useState(agent?.workspace ?? '');
  const [memoryEnabled, setMemoryEnabled] = useState(agent?.memoryEnabled ?? true);
  return (
    <form
      className="form-content"
      onSubmit={async (e) => {
        e.preventDefault();
        const saved = await act('agent.save', {
          id: agent?.id,
          name,
          avatar,
          description,
          personality,
          model,
          reasoningEffort,
          contextLimit: contextLimit ? Number(contextLimit) : null,
          workspace,
          memoryEnabled,
        });
        if (saved) onDone();
      }}
    >
      <div className="avatar-picker">
        <Avatar value={avatar} size={64} />
        <div className="row">
          {avatarPresets.map((x) => (
            <button
              key={x.id}
              type="button"
              aria-label={`选择${x.label}头像`}
              title={x.label}
              className={`portrait-choice ${avatar === `builtin:${x.id}` ? 'selected' : ''}`}
              onClick={() => setAvatar(`builtin:${x.id}`)}
            >
              <Avatar value={`builtin:${x.id}`} size={38} />
            </button>
          ))}
          <button
            type="button"
            onClick={async () => {
              const image = await act('avatar.pick');
              if (image) setAvatar(image);
            }}
          >
            上传头像
          </button>
        </div>
      </div>
      <label>
        姓名
        <input
          autoFocus
          aria-label="联系人姓名"
          required
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="给你的 AI 伙伴起个名字"
        />
      </label>
      <label>
        简介
        <input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={500}
          placeholder="例如：擅长写作、整理资料"
        />
      </label>
      <label>
        人格与工作偏好
        <textarea
          aria-label="人格指令"
          rows={4}
          value={personality}
          onChange={(e) => setPersonality(e.target.value)}
          placeholder="描述角色、语气与专长。"
        />
      </label>
      <label>
        该联系人的模型
        <ModelInput
          label="联系人模型"
          value={model}
          onChange={setModel}
          models={modelChoices(state.provider)}
          placeholder="可以留空，保存为联系人草稿"
        />
      </label>
      <label>
        思考等级
        <ReasoningSelect value={reasoningEffort} onChange={setReasoningEffort} />
      </label>
      <small className="single-line" title="思考等级越高通常等待越久；可用等级取决于模型和供应商。">
        思考越深入，通常等待越久。
      </small>
      <ContextLimitInput
        value={contextLimit}
        onChange={setContextLimit}
        placeholder={
          modelContextLimit(state.provider, model)
            ? `跟随模型 · ${modelContextLimit(state.provider, model)?.toLocaleString()}`
            : undefined
        }
      />
      <small>
        {model && state.provider.verified[model]
          ? state.provider.verified[model].detail
          : '此模型尚未验证。供应商在全局设置中配置。'}
      </small>
      <label>
        工作目录
        <div className="input-action">
          <input
            value={workspace}
            onChange={(e) => setWorkspace(e.target.value)}
            placeholder={`${state.settings.workspaceRoot}\\<联系人 ID>`}
          />
          <button
            type="button"
            onClick={async () => {
              const path = await act('directory.pick');
              if (path) setWorkspace(path);
            }}
          >
            <FolderOpen size={17} />
            选择
          </button>
        </div>
      </label>
      <label className="check">
        <input type="checkbox" checked={memoryEnabled} onChange={(e) => setMemoryEnabled(e.target.checked)} />
        启用已确认的长期记忆
      </label>
      <p className="muted">人格、模型、目录与记忆修改从下一轮执行生效。共享目录的执行会依次进行。</p>
      <div className="row end">
        <button type="button" onClick={onDone}>
          取消
        </button>
        <button className="primary" type="submit">
          保存联系人
        </button>
      </div>
    </form>
  );
}

export function GroupForm({
  state,
  conversation,
  act,
  onDone,
  mode = 'create',
  onBusy,
}: {
  state: Snapshot;
  conversation?: Conversation;
  act: Act;
  onDone: (id?: string) => void;
  onBusy: (busy: boolean) => void;
  mode?: 'create' | 'add' | 'remove';
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [leader, setLeader] = useState(conversation?.leaderId ?? '');
  const [workspace, setWorkspace] = useState('');
  const [source, setSource] = useState<CodexSessionPreview>();
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const contacts = state.agents.filter(
    (x) =>
      !x.deleted &&
      x.name.toLowerCase().includes(query.toLowerCase()) &&
      (mode === 'add'
        ? !conversation?.members.includes(x.id)
        : mode === 'remove'
          ? conversation?.members.includes(x.id)
          : true),
  );
  const chosen = selected.map((id) => state.agents.find((a) => a.id === id)!).filter(Boolean);
  const resultingMembers = !conversation
    ? selected
    : mode === 'remove'
      ? conversation.members.filter((id) => !selected.includes(id))
      : [...conversation.members, ...selected];
  const resultingLeader = resultingMembers.includes(leader) ? leader : (resultingMembers[0] ?? '');
  function toggle(a: Agent) {
    const next = selected.includes(a.id) ? selected.filter((x) => x !== a.id) : [...selected, a.id];
    setSelected(next);
    if (!conversation && !next.includes(leader)) setLeader(next[0] ?? '');
  }
  return (
    <form
      className="group-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (saving) return;
        setSaving(true);
        onBusy(true);
        const c = await act('conversation.saveGroup', {
          id: conversation?.id,
          ...(!conversation && { workspace: workspace || undefined, sourceKey: source?.session.key }),
          members: resultingMembers,
          leaderId: resultingLeader,
          ...(conversation ? { avatar: conversation.avatar } : {}),
        });
        setSaving(false);
        onBusy(false);
        if (c) onDone(c.id);
      }}
    >
      <div className="member-select">
        <label className="search-box">
          <Search size={17} />
          <input
            aria-label="搜索建聊联系人"
            placeholder="搜索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <p className="muted">
          {mode === 'remove' ? '选择要移除的群成员' : mode === 'add' ? '选择要新增的伙伴' : '联系人'}
        </p>
        <div className="member-select-list">
          {contacts.map((a) => (
            <button
              type="button"
              aria-label={a.name}
              aria-pressed={selected.includes(a.id)}
              key={a.id}
              className="member-option"
              onClick={() => toggle(a)}
            >
              <span className={`round-check ${selected.includes(a.id) ? 'checked' : ''}`}>
                {selected.includes(a.id) && <Check size={16} />}
              </span>
              <Avatar value={a.avatar} />
              <span>{a.name}</span>
              {!conversation && a.id === resultingLeader && (
                <small className="group-leader-badge">负责人</small>
              )}
            </button>
          ))}
          {!contacts.length && (
            <p className="muted">{mode === 'add' ? '没有可添加的伙伴' : '没有匹配的联系人'}</p>
          )}
        </div>
      </div>
      <div className="group-settings">
        <h3>{mode === 'add' ? '新增群成员' : mode === 'remove' ? '移除群成员' : '选择联系人'}</h3>
        <p className="muted">
          已选择 {selected.length} 位联系人 · {mode === 'remove' ? '移除后' : ''}含你共{' '}
          {resultingMembers.length + 1} 人
        </p>
        <div className="selected-member-list">
          {chosen.map((a) => (
            <div key={a.id}>
              <Avatar value={a.avatar} size={36} />
              <span>{a.name}</span>
              {!conversation && a.id === resultingLeader && (
                <small className="group-leader-badge">负责人</small>
              )}
              <IconButton title={`移除 ${a.name}`} onClick={() => toggle(a)}>
                <X size={16} />
              </IconButton>
            </div>
          ))}
        </div>
        {conversation ? (
          <label>
            主 Agent
            <select aria-label="主 Agent" value={resultingLeader} onChange={(e) => setLeader(e.target.value)}>
              {resultingMembers
                .map((id) => state.agents.find((a) => a.id === id)!)
                .filter(Boolean)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </label>
        ) : (
          <div className="creation-preview">
            <strong>{selected.length ? '创建群聊' : '选择一起交谈的伙伴'}</strong>
            {selected.length > 0 && (
              <div className="group-avatar-preview">
                <ConversationAvatar
                  conversation={
                    {
                      kind: 'group',
                      name: defaultGroupName(
                        chosen.map((a) => a.name),
                        state.settings.userProfile,
                      ),
                      members: selected,
                    } as Conversation
                  }
                  agents={state.agents}
                  userAvatar={state.settings.userProfile?.avatar}
                  size={56}
                />
                <p>
                  {defaultGroupName(
                    chosen.map((a) => a.name),
                    state.settings.userProfile,
                  )}
                </p>
              </div>
            )}
            <small>
              {selected.length > 0
                ? `负责人：${chosen[0]?.name}，之后可在群管理中修改。`
                : '首位选中的 AI 伙伴将成为负责人。'}
            </small>
          </div>
        )}
        {!conversation && (
          <div className="group-create-options">
            <div>
              <small>工作空间 · 选填</small>
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  const path = await act('directory.pick');
                  if (path) setWorkspace(path);
                }}
                title={workspace || (source?.workspaceExists ? source.session.cwd : '')}
              >
                <FolderOpen size={15} />
                <span>{workspace || (source?.workspaceExists ? source.session.cwd : '选择文件夹')}</span>
              </button>
              {workspace && (
                <IconButton title="清除工作空间" onClick={() => setWorkspace('')}>
                  <X size={14} />
                </IconButton>
              )}
            </div>
            <div>
              <small>聊天历史 · 选填</small>
              <button type="button" disabled={saving} onClick={() => setPicking(true)}>
                <span>{source?.session.title || '从 Codex 导入'}</span>
              </button>
              {source && (
                <IconButton title="移除所选历史" onClick={() => setSource(undefined)}>
                  <X size={14} />
                </IconButton>
              )}
            </div>
          </div>
        )}
        <div className="row end group-form-actions">
          <button type="button" disabled={saving} onClick={() => onDone()}>
            取消
          </button>
          <button
            type="submit"
            className="primary"
            disabled={saving || !selected.length || !resultingMembers.length || !resultingLeader}
          >
            {saving ? '保存中…' : mode === 'add' ? '添加成员' : mode === 'remove' ? '移除成员' : '完成'}
          </button>
        </div>
      </div>
      {picking &&
        createPortal(
          <Modal title="选择 Codex 会话" className="codex-import-modal" onClose={() => setPicking(false)}>
            <CodexImportPanel
              onSelect={(preview) => {
                setSource(preview);
                setPicking(false);
              }}
            />
          </Modal>,
          document.body,
        )}
    </form>
  );
}

export function MemoryPanel({
  state,
  agentId,
  conversationId,
  act,
}: {
  state: Snapshot;
  agentId: string;
  conversationId?: string;
  act: Act;
}) {
  const [editing, setEditing] = useState<Memory>();
  const [text, setText] = useState('');
  const [scope, setScope] = useState(conversationId ?? '');
  const [source, setSource] = useState('用户手动添加');
  const [enabled, setEnabled] = useState(true);
  const memories = state.memories.filter((x) => x.agentId === agentId);
  const conversations = state.conversations.filter((x) => x.members.includes(agentId));
  return (
    <div className="form-content">
      <p className="muted">仅注入已启用、作用域匹配的记忆。删除后下一轮不再注入；原聊天记录保留。</p>
      {memories.map((m) => (
        <article className="memory-card" key={m.id}>
          <div className="row between">
            <small>
              {m.conversationId
                ? (state.conversations.find((x) => x.id === m.conversationId)?.name ?? '原会话')
                : '此联系人所有会话'}{' '}
              · {m.enabled ? '已启用' : '已停用'}
            </small>
            <div className="row">
              <button
                onClick={() => {
                  setEditing(m);
                  setText(m.text);
                  setScope(m.conversationId ?? 'all');
                  setSource(m.source);
                  setEnabled(m.enabled);
                }}
              >
                编辑
              </button>
              <IconButton title="删除记忆" onClick={() => void act('memory.delete', m.id)}>
                <Trash2 size={15} />
              </IconButton>
            </div>
          </div>
          <p>{m.text}</p>
          <small className="muted">来源：{m.source}</small>
        </article>
      ))}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!scope) return;
          const ok = await act('memory.save', {
            id: editing?.id,
            agentId,
            conversationId: scope === 'all' ? undefined : scope,
            text,
            source,
            enabled,
          });
          if (ok) {
            setEditing(undefined);
            setText('');
            setSource('用户手动添加');
            setEnabled(true);
          }
        }}
      >
        <h3>{editing ? '编辑记忆' : '添加记忆'}</h3>
        <label>
          作用域
          <select required aria-label="记忆作用域" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="">请选择当前会话</option>
            {conversations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.kind === 'direct' ? '单聊' : '群聊'}
              </option>
            ))}
            <option value="all">显式共享给此联系人的所有会话</option>
          </select>
        </label>
        <label>
          记忆内容
          <textarea
            required
            aria-label="记忆内容"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
          />
        </label>
        <label>
          来源
          <input value={source} onChange={(e) => setSource(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          启用此记忆
        </label>
        <button type="submit" className="primary">
          保存记忆
        </button>
      </form>
    </div>
  );
}

export function SettingsPanel({
  state,
  act,
  initial = 'provider',
}: {
  state: Snapshot;
  act: Act;
  initial?: string;
}) {
  const [tab, setTab] = useState(initial);
  const [settings, setSettings] = useState({ ...state.settings });
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState('');
  const [purge, setPurge] = useState(false);
  const save = async () => {
    const {workspaceRoot, concurrency, theme, fontSize, terminalFontSize} = settings;
    if (await act('settings.save', {workspaceRoot, concurrency, theme, fontSize, terminalFontSize})) setNotice('设置已保存');
  };
  const tabs = [
    ['provider', '模型供应商'],
    ['directory', '默认目录'],
    ['appearance', '外观'],
    ['data', '数据管理'],
    ['logs', '日志'],
    ['about', '下载与更新'],
    ['contact', '问题与反馈'],
  ];
  return (
    <div className="settings-layout">
      <aside>
        {tabs.map(([id, name]) => (
          <button
            key={id}
            className={tab === id ? 'selected' : ''}
            onClick={() => {
              setTab(id);
              setNotice('');
            }}
          >
            {name}
          </button>
        ))}
      </aside>
      <div className="settings-content">
        <h2>{tabs.find((x) => x[0] === tab)?.[1]}</h2>
        {tab === 'provider' && <ProviderForm state={state} act={act} />}
        {tab === 'logs' && <LogsPanel act={act} />}
        {tab === 'directory' && (
          <>
            <label>
              新联系人的默认工作目录
              <div className="input-action">
                <input
                  value={settings.workspaceRoot}
                  onChange={(e) => setSettings({ ...settings, workspaceRoot: e.target.value })}
                />
                <button
                  onClick={async () => {
                    const path = await act('directory.pick');
                    if (path) setSettings({ ...settings, workspaceRoot: path });
                  }}
                >
                  选择
                </button>
              </div>
            </label>
            <p className="muted">每位联系人使用独立的 ID 子目录。已有联系人的目录保持不变。</p>
            <label>
              最多同时执行的 Agent
              <input
                type="number"
                min={1}
                max={8}
                value={settings.concurrency}
                onChange={(e) => setSettings({ ...settings, concurrency: Number(e.target.value) })}
              />
            </label>
            <p className="muted">
              默认 3 个。相同或包含关系的工作目录会串行执行。等待你回复的 Agent 释放执行名额，但保留目录占用。
            </p>
            <button className="primary" onClick={() => void save()}>
              保存设置
            </button>
          </>
        )}
        {tab === 'appearance' && (
          <>
            <label>
              外观
              <select
                value={settings.theme}
                onChange={(e) => setSettings({ ...settings, theme: e.target.value as typeof settings.theme })}
              >
                <option value="dark">深色模式</option>
                <option value="light">浅色模式</option>
                <option value="system">跟随系统</option>
              </select>
            </label>
            <label>
              字体大小 · {settings.fontSize}px
              <input
                type="range"
                min={12}
                max={20}
                value={settings.fontSize}
                onChange={(e) => setSettings({ ...settings, fontSize: Number(e.target.value) })}
              />
            </label>
            <label>
              终端字体大小 · {settings.terminalFontSize ?? 16}px
              <input type="range" min={10} max={32} value={settings.terminalFontSize ?? 16}
                onChange={(e) => setSettings({ ...settings, terminalFontSize: Number(e.target.value) })} />
            </label>
            <button className="primary" onClick={() => void save()}>
              应用外观
            </button>
            <p className="muted">Enter 发送 · Shift + Enter 换行 · 中文输入法候选确认不会发送。</p>
          </>
        )}
        {tab === 'data' && (
          <>
            <label>
              本地数据目录<p className="path">{state.dataRoot}</p>
            </label>
            <div className="row">
              <button onClick={() => void act('data.open')}>
                <FolderOpen size={16} />
                打开数据目录
              </button>
              <button
                onClick={async () => {
                  const path = await act('data.backup');
                  if (path) setNotice(`数据库备份已生成：${path}。附件与工作文件请另行备份。`);
                }}
              >
                备份数据库
              </button>
            </div>
            <p className="muted">
              联系人、聊天、队列、任务、计划及记忆存储在事务数据库；附件为独立副本。凭据使用 Windows
              安全存储加密。
            </p>
            <hr />
            <ArchivedConversations state={state} act={act} />
            <hr />
            <h3>清除本地记录</h3>
            <p className="muted">
              会停止任务、备份数据库并清除业务记录与
              Key。工作文件、附件副本、运行时历史和备份保留，请在数据目录中自行管理。
            </p>
            <label className="check">
              <input type="checkbox" checked={purge} onChange={(e) => setPurge(e.target.checked)} />
              同时清除应用附件、运行时历史和日志（保留工作文件与备份）
            </label>
            <input
              aria-label="清除确认"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="输入：清除 YiSpace 本地记录"
            />
            <button
              className="danger"
              disabled={confirm !== '清除 YiSpace 本地记录'}
              onClick={async () => {
                const result = await act('data.clear', { confirmation: confirm, purgeManagedFiles: purge });
                if (result) setNotice(result);
              }}
            >
              备份并清除记录
            </button>
          </>
        )}
        {tab === 'about' && (
          <>
            <div className="about-brand update-brand">
              <div className="brand-mark">
                <img src="./icon.png" alt="YiSpace" />
              </div>
              <h2>YiSpace · 意空间</h2>
              <p>
                版本 {state.appVersion} · Codex {state.runtimeVersion}
              </p>
            </div>
            <UpdatePanel update={state.update} currentVersion={state.appVersion} act={act} />
          </>
        )}
        {tab === 'contact' && (
          <div className="contact-panel">
            <div className="contact-symbol">
              <Github size={28} />
            </div>
            <h3>你的反馈，让 YiSpace 更好。</h3>
            <p>
              YiSpace 是本地客户端，目前统一通过 GitHub Issues 接收反馈。提交时请登录
              GitHub，后续回复和处理进度都在同一个 Issue 中查看。
            </p>
            <div className="contact-flow">
              <span>反馈</span>
              <span>回复</span>
              <span>处理与迭代</span>
              <span>版本发布</span>
            </div>
            <div className="feedback-address">
              <button onClick={() => void act('link.open', FEEDBACK_URL)} title={FEEDBACK_URL}>
                {FEEDBACK_URL}
              </button>
              <CopyButton value={FEEDBACK_URL} label="复制反馈地址" />
            </div>
            <div className="row feedback-actions">
              <button
                className="primary"
                onClick={() => {
                  const url = new URL(`${FEEDBACK_URL}/new`);
                  url.searchParams.set(
                    'body',
                    `### 问题或建议\n\n请描述遇到的问题或期待的功能。\n\n### 复现步骤\n\n1. \n\n### 预期与实际表现\n\n\n### 版本信息\n\nYiSpace ${state.appVersion} · Windows\n`,
                  );
                  void act('link.open', url.href);
                }}
              >
                <MessageSquare size={16} />
                提交反馈
                <ExternalLink size={14} />
              </button>
              <button onClick={() => void act('link.open', FEEDBACK_URL)}>查看反馈与回复</button>
            </div>
            <small>
              新反馈会带上当前版本号。请补充复现步骤或截图；需要日志时可到「日志」打开文件夹，分享前请去掉密钥等敏感信息。
            </small>
            <button onClick={() => setTab('logs')}>
              <FolderOpen size={15} />
              查看日志
            </button>
          </div>
        )}
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}
      </div>
    </div>
  );
}

function ArchivedConversations({ state, act }: { state: Snapshot; act: Act }) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<string[]>();
  const [notice, setNotice] = useState('');
  const archived = state.conversations
    .filter((c) => c.archivedAt)
    .sort((a, b) => b.archivedAt! - a.archivedAt!);
  const selectedIds = selected.filter((id) => archived.some((c) => c.id === id));
  return (
    <details className="archive-data">
      <summary>
        归档数据 <span>{archived.length} 个会话</span>
      </summary>
      <p className="muted">归档会话保留消息和附件，恢复后重新显示在聊天列表。正在执行的任务会继续运行。</p>
      <input
        aria-label="搜索归档会话"
        placeholder="搜索归档会话"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="archive-list">
        {archived
          .filter((c) => c.name.toLowerCase().includes(query.toLowerCase()))
          .map((c) => (
            <label key={c.id} className="archive-row">
              <input
                type="checkbox"
                aria-label={`选择归档会话 ${c.name}`}
                checked={selected.includes(c.id)}
                disabled={busy}
                onChange={(e) =>
                  setSelected((ids) => (e.target.checked ? [...ids, c.id] : ids.filter((id) => id !== c.id)))
                }
              />
              <ConversationAvatar
                conversation={c}
                agents={state.agents}
                userAvatar={state.settings.userProfile?.avatar}
                size={36}
              />
              <span>
                <strong>{c.name}</strong>
                <small>
                  {state.messages.filter((m) => m.conversationId === c.id).length} 条消息 ·{' '}
                  {new Date(c.archivedAt!).toLocaleDateString()} 归档
                </small>
              </span>
            </label>
          ))}
        {!archived.length && <p className="muted">暂无归档会话</p>}
      </div>
      <div className="archive-actions">
        <button
          className="primary"
          disabled={busy || !selectedIds.length}
          onClick={async () => {
            setBusy(true);
            setNotice('');
            try {
              for (const id of selectedIds)
                if (archived.some((c) => c.id === id) && (await act('conversation.restore', id)))
                  setSelected((ids) => ids.filter((x) => x !== id));
            } finally {
              setBusy(false);
            }
          }}
        >
          恢复所选会话
        </button>
        <button
          className="danger"
          disabled={busy || !selectedIds.length}
          onClick={() => setDeleting([...selectedIds])}
        >
          <Trash2 size={15} />
          删除所选会话
        </button>
        {selectedIds.length > 0 && <small>已选择 {selectedIds.length} 个</small>}
      </div>
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      {deleting && (
        <Modal
          title="删除归档会话？"
          onClose={() => {
            if (!busy) setDeleting(undefined);
          }}
          className="archive-delete-modal"
        >
          <div className="archive-delete-content">
            <p>将删除这 {deleting.length} 个会话的消息、任务、执行记录和会话记忆，无法在应用中恢复。</p>
            <ul>
              {deleting.map((id) => (
                <li key={id}>{state.conversations.find((c) => c.id === id)?.name ?? '已移除的会话'}</li>
              ))}
            </ul>
            <small>
              附件副本、工作区文件和 Codex
              历史文件保留。微信绑定随新会话继续使用。有任务正在执行时，请先停止任务。
            </small>
            <div className="archive-delete-actions">
              <button disabled={busy} onClick={() => setDeleting(undefined)}>
                取消
              </button>
              <button
                className="danger"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const result = await act('conversation.deleteArchived', deleting);
                    if (result) {
                      setSelected((ids) => ids.filter((id) => !deleting.includes(id)));
                      setDeleting(undefined);
                      setNotice(`已删除 ${result.deleted} 个归档会话`);
                    }
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? '正在删除…' : '确认删除'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </details>
  );
}
