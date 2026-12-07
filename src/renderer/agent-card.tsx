import { useLayoutEffect, useRef, useState } from 'react';
import { Bot, Brain, MessageCircle, MoreHorizontal, Pencil } from 'lucide-react';
import type { Agent, Snapshot } from '../shared/types';
import { modelChoices } from '../shared/model-catalog';
import { ModelLogo } from './model-logo';
import { Avatar, type Act } from './ui';
import { ReasoningSelect } from './reasoning-select';
import type { ReasoningEffort } from '../shared/reasoning';
import { ContextLimitInput, conversationContextSamples, memberContext } from './context-limit';

export type OpenAgentCard = (id: string, anchor: HTMLElement, conversationId?: string) => void;

export function AgentCard({
  agent,
  state,
  anchor,
  conversationId,
  act,
  onClose,
  onEdit,
  onMessage,
  onMemory,
}: {
  agent: Agent;
  state: Snapshot;
  anchor: HTMLElement;
  conversationId?: string;
  act: Act;
  onClose: () => void;
  onEdit: () => void;
  onMessage: () => void;
  onMemory: () => void;
}) {
  const card = useRef<HTMLElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 46 });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [limitDraft, setLimitDraft] = useState(String(agent.contextLimit ?? ''));
  const record = conversationId ? conversationContextSamples(state, conversationId).get(agent.id) : undefined;
  const { modelLimit, sample, limit, percent, source } = memberContext(agent, state.provider, record);
  const models = modelChoices(state.provider, [agent.model]);
  const configure = async (patch: {
    model?: string;
    reasoningEffort?: ReasoningEffort;
    contextLimit?: number | null;
  }) => {
    setSaving(true);
    setSaveError('');
    try {
      if (!(await act('agent.configure', { id: agent.id, ...patch }))) setSaveError('保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };
  useLayoutEffect(() => {
    const element = card.current!;
    element.showPopover();
    element.focus({ preventScroll: true });
    function place() {
      if (!anchor.isConnected) {
        onClose();
        return;
      }
      const source = anchor.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      const left =
        source.right + 12 + box.width <= window.innerWidth - 12
          ? source.right + 12
          : source.left - box.width - 12;
      setPosition({
        left: Math.max(12, Math.min(left, window.innerWidth - box.width - 12)),
        top: Math.max(46, Math.min(source.top, window.innerHeight - box.height - 12)),
      });
    }
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && !element.contains(event.target)) place();
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [anchor, onClose]);
  const groupCount = state.conversations.filter(
    (c) => c.kind === 'group' && c.members.includes(agent.id),
  ).length;
  const memoryCount = state.memories.filter((m) => m.agentId === agent.id).length;
  return (
    <section
      ref={card}
      popover="auto"
      role="dialog"
      aria-label={`${agent.name}的资料`}
      tabIndex={-1}
      className="agent-card"
      style={position}
      onToggle={(event) => {
        if (event.newState === 'closed') onClose();
      }}
    >
      <div className="agent-card-scroll">
        <header className="agent-card-heading">
          <Avatar value={agent.avatar} size={88} />
          <div className="agent-card-identity">
            <h2>{agent.name}</h2>
            <span className="agent-card-kind">
              <Bot size={17} />
              {agent.deleted ? '已删除的 AI 联系人' : 'AI 联系人'}
            </span>
            <dl className="agent-card-meta">
              <div>
                <dt>编号</dt>
                <dd title={agent.id}>{agent.id.slice(0, 8)}</dd>
              </div>
            </dl>
          </div>
          <button
            type="button"
            className="icon-button agent-card-more"
            title="在通讯录中修改"
            aria-label="在通讯录中修改"
            onClick={onEdit}
            disabled={agent.deleted}
          >
            <MoreHorizontal size={23} />
          </button>
        </header>
        <section className="agent-card-model-settings" aria-label="模型与思考设置">
          <div>
            <label>
              模型
              <select
                aria-label="资料模型"
                value={models.some((item) => item.id === agent.model) ? agent.model : ''}
                disabled={saving || agent.deleted || !models.length}
                title={agent.model || '待配置'}
                onChange={(e) => void configure({ model: e.target.value })}
              >
                {!models.some((item) => item.id === agent.model) && (
                  <option value="" disabled>
                    待配置
                  </option>
                )}
                {models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.logo && <ModelLogo url={model.logo} size={18} />}
                    {model.name}{model.multiplier !== undefined ? ` · ${model.multiplier}×` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              思考等级
              <ReasoningSelect
                value={agent.reasoningEffort}
                disabled={saving || agent.deleted}
                onChange={(reasoningEffort) => void configure({ reasoningEffort })}
              />
            </label>
          </div>
          <ContextLimitInput
            value={limitDraft}
            onChange={setLimitDraft}
            disabled={saving || agent.deleted}
            placeholder={modelLimit ? `跟随模型 · ${modelLimit.toLocaleString()}` : undefined}
            onCommit={(value) => {
              if (value !== (agent.contextLimit ?? null)) void configure({ contextLimit: value });
            }}
          />
          <small role={saveError ? 'alert' : 'status'}>
            {saveError || (saving ? '保存中…' : '自动保存，上限仅用于估算。')}
          </small>
        </section>
        {conversationId && (
          <section className="agent-card-section context-estimate" aria-label="本会话上下文估算">
            <h3>本会话上下文（预估）</h3>
            {sample ? (
              <>
                <strong>
                  {percent === undefined
                    ? '上限未知'
                    : `约 ${percent.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`}
                </strong>
                {percent !== undefined && (
                  <progress aria-label="预估上下文占用" max={100} value={Math.min(percent, 100)} />
                )}
                <small>
                  最近一次用量 {sample.used.toLocaleString()} tokens
                  {limit ? ` · 上限 ${limit.toLocaleString()}（${source}）` : ''}
                </small>
                <small>上报于 {new Date(sample.at).toLocaleString()}</small>
              </>
            ) : (
              <small>
                暂无用量记录
                {limit ? ` · 上限 ${limit.toLocaleString()} tokens（${source}）` : ' · 等待 Codex 上报'}
              </small>
            )}
          </section>
        )}
        <section className="agent-card-section">
          <h3>伙伴资料</h3>
          <dl>
            <div>
              <dt>简介</dt>
              <dd>{agent.description || '未设置'}</dd>
            </div>
            <div>
              <dt>人格</dt>
              <dd className="agent-card-personality">{agent.personality || '未设置'}</dd>
            </div>
          </dl>
        </section>
        <section className="agent-card-section">
          <h3>更多信息</h3>
          <dl>
            <div>
              <dt>共同群聊</dt>
              <dd>{groupCount} 个</dd>
            </div>
            <div>
              <dt>长期记忆</dt>
              <dd>
                {agent.memoryEnabled ? '已启用' : '已停用'} · {memoryCount} 条
              </dd>
            </div>
            <div>
              <dt>工作目录</dt>
              <dd className="agent-card-workspace" title={agent.workspace}>
                {agent.workspace}
              </dd>
            </div>
            <div>
              <dt>添加时间</dt>
              <dd>{new Date(agent.createdAt).toLocaleDateString('sv-SE')}</dd>
            </div>
          </dl>
        </section>
      </div>
      <footer className="agent-card-actions">
        <button type="button" onClick={onMessage} disabled={agent.deleted}>
          <MessageCircle />
          <span>发消息</span>
        </button>
        <button type="button" onClick={onEdit} disabled={agent.deleted}>
          <Pencil />
          <span>修改资料</span>
        </button>
        <button type="button" onClick={onMemory}>
          <Brain />
          <span>长期记忆</span>
        </button>
      </footer>
    </section>
  );
}
