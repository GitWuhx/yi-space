import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Users,
} from 'lucide-react';
import type { Agent, Conversation, Snapshot } from '../shared/types';
import { modelChoiceGroups, usesYxCatalog, type ModelOption } from '../shared/model-catalog';
import { BUILTIN_PROVIDER_BASE } from '../shared/provider';
import { ModelLogo } from './model-logo';
import { DEFAULT_REASONING_EFFORT, type ReasoningEffort } from '../shared/reasoning';
import type { GitRepository, WorkspaceBranches } from '../shared/workbench';
import { Modal, type Act } from './ui';
import './composer-controls.css';

export function Picker({
  label,
  caption,
  onOpen,
  children,
  disabled,
  action,
  icon,
  appearance = '',
  panelClass = '',
  showChevron = true,
  openOnHover = false,
}: {
  label: string;
  caption: ReactNode;
  children: (close: () => void) => ReactNode;
  onOpen?: () => void;
  disabled?: boolean;
  action?: string;
  icon?: ReactNode;
  appearance?: string;
  panelClass?: string;
  showChevron?: boolean;
  openOnHover?: boolean;
}) {
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`composer-chip ${action ? 'composer-choice' : ''} ${appearance}`}
        aria-label={label}
        title={openOnHover ? undefined : label}
        {...(openOnHover ? { interestfor: id } : {})}
        aria-expanded={open}
        popoverTarget={id}
        disabled={disabled}
      >
        {icon}
        {action ? (
          <span className="choice-labels" aria-hidden="true">
            <span>{caption}</span>
            <span>{action}</span>
          </span>
        ) : (
          caption
        )}
        {showChevron && <ChevronDown size={12} className="choice-chevron" />}
      </button>
      <div
        ref={popup}
        id={id}
        popover="auto"
        className={`composer-picker ${panelClass}`}
        role={action ? 'dialog' : 'group'}
        aria-label={label}
        onToggle={(event) => {
          const expanded = event.currentTarget.matches(':popover-open');
          setOpen(expanded);
          if (expanded) onOpen?.();
        }}
      >
        {open && children(() => popup.current?.hidePopover())}
      </div>
    </>
  );
}

const sliderLevels: ReasoningEffort[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const effortNames: Record<ReasoningEffort, string> = {
  default: '模型默认',
  none: '关闭',
  low: '轻度',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
  ultra: 'Ultra',
};

function ThinkingPanel<T extends string>({
  effort,
  select,
  levels,
  names,
  allowDefault,
}: {
  effort: T;
  select: (value: T) => void;
  levels: readonly T[];
  names: Record<string, string>;
  allowDefault: boolean;
}) {
  const slider = useRef<HTMLInputElement>(null);
  const [dragged, setDragged] = useState<T>();
  const value = dragged ?? effort;
  const index = Math.max(
    0,
    levels.findIndex((v) => v === (value === 'default' ? 'medium' : value)),
  );
  const name = names[value] ?? value;
  const label =
    ['none', 'default', 'ultra'].includes(value) || name.toLowerCase() === value.toLowerCase()
      ? name
      : `${name}（${value}）`;
  useEffect(() => {
    slider.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const input = slider.current;
    if (!input) return;
    // Native range change commits on release. Input updates the label throughout the drag.
    const commit = () => {
      select(levels[input.valueAsNumber]);
      setDragged(undefined);
    };
    input.addEventListener('change', commit);
    return () => input.removeEventListener('change', commit);
  }, [select, levels]);
  function choose(value: T) {
    setDragged(undefined);
    select(value);
    slider.current?.focus({ preventScroll: true });
  }
  return (
    <div className={`thinking-panel level-${value}`}>
      <div className="thinking-header">
        {allowDefault && (
          <button
            className="thinking-default"
            aria-pressed={value === 'default'}
            onClick={() => choose('default' as T)}
          >
            模型默认
          </button>
        )}
        <strong>{label}</strong>
        {value !== 'none' && levels.some((v) => v === 'none') && (
          <button aria-label="关闭思考" onClick={() => choose('none' as T)}>
            关闭
          </button>
        )}
      </div>
      <div
        className="thinking-slider"
        style={{ '--progress': `${(100 * index) / Math.max(1, levels.length - 1)}%` } as CSSProperties}
      >
        <div className="thinking-track" aria-hidden="true">
          <div className="thinking-stops">
            {levels.map((level, i) => (
              <i key={level} className={i <= index ? 'filled' : ''} />
            ))}
          </div>
        </div>
        <input
          ref={slider}
          type="range"
          min={0}
          max={levels.length - 1}
          disabled={levels.length < 2}
          step={1}
          value={index}
          aria-label="思考强度"
          aria-valuetext={label}
          onInput={(event) => setDragged(levels[event.currentTarget.valueAsNumber])}
        />
      </div>
    </div>
  );
}

function ModelChoices({
  groups,
  selected,
  choose,
  follow = true,
}: {
  groups: ReturnType<typeof modelChoiceGroups>;
  selected?: string;
  choose: (model: string | null) => void;
  follow?: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = list.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    row?.focus({ preventScroll: true });
    if (row && list.current)
      list.current.scrollTop = row.offsetTop - (list.current.clientHeight - row.offsetHeight) / 2;
  }, []);
  function row(model: ModelOption | null) {
    const active = (selected ?? null) === (model?.id ?? null);
    return (
      <button key={model?.id ?? ''} type="button" aria-pressed={active} onClick={() => choose(model?.id ?? null)}>
        <span className="model-icon">{model ? <ModelLogo url={model.logo} /> : <Users size={18} />}</span>
        <span className="model-info">
          <strong title={model?.id}>{model?.name || '跟随成员设置'}</strong>
          {model?.provider && <small>{model.provider}</small>}
        </span>
        {active && <Check size={16} className="model-check" />}
        {model?.multiplier !== undefined && <small title="模型倍率">{model.multiplier}×</small>}
      </button>
    );
  }
  return (
    <div ref={list} className="composer-model-list">
      {follow && row(null)}
      {groups.map(({ label, models }) => (
        <div key={label} className="composer-model-group" role="group" aria-label={label}>
          <h4>{label}</h4>
          {models.map(row)}
        </div>
      ))}
    </div>
  );
}

export function ComposerModelBar({
  provider,
  extraModels = [],
  protocol = 'Responses',
  nativeModels,
  effortChoices,
  model,
  effort,
  follow = false,
  disabled,
  hint,
  notice,
  onModel,
  onEffort,
  collapsible = true,
}: {
  collapsible?: boolean;
  provider: Snapshot['provider'];
  extraModels?: string[];
  protocol?: 'Messages' | 'Responses' | 'native';
  nativeModels?: { value: string; name: string }[];
  effortChoices?: { value: string; name: string }[];
  model?: string;
  effort: string;
  follow?: boolean;
  disabled?: boolean;
  hint?: ReactNode;
  notice?: ReactNode;
  onModel: (id: string | null) => void;
  onEffort: (value: string) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const [browsing, setBrowsing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const groups: ReturnType<typeof modelChoiceGroups> = protocol === 'native'
    ? [{ label: 'Antigravity CLI', models: (nativeModels ?? []).map(({ value, name }) => ({ id: value, name })) }]
    : modelChoiceGroups(provider, [...extraModels, ...(model ? [model] : [])], protocol);
  const levels = effortChoices?.map(c => c.value).filter(v => v !== 'default') ?? sliderLevels;
  const names = effortChoices ? Object.fromEntries(effortChoices.map(c => [c.value, effortNames[c.value as ReasoningEffort] ?? c.name])) : effortNames;
  const empty = protocol === 'Messages' && !groups.length && <p role="status">
    {loading ? '正在读取模型库…' : loadError || '模型库中暂无 Messages 模型'}
  </p>;
  const selected = groups.flatMap((group) => group.models).find((item) => item.id === model);
  const following = follow && !model;
  const caption = selected?.name ?? (following ? '跟随成员' : model || '请选择模型');
  const level = following ? '跟随成员' : names[effort as ReasoningEffort] || effort;
  return (
    <div className="composer-models">
      {collapsible && (
        <button
          type="button"
          className="composer-chip"
          aria-label="会话模型与思考等级"
          aria-expanded={expanded}
          title="会话模型与思考等级"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
        </button>
      )}
      {(expanded || !collapsible) && (
        <>
          {levels.length > 0 && <Picker
            label={`思考强度，${following ? '跟随成员' : '当前为' + level}`}
            action="思考强度"
            caption={level}
            icon={<Brain size={16} />}
            panelClass="thinking-picker"
            disabled={disabled || (follow && !selected)}
            appearance={`effort-choice ${effort === 'none' ? '' : 'compact'} ${effort === 'ultra' ? 'peak' : ''}`}
          >
            {() => (
              <>
                {hint}
                <ThinkingPanel
                  effort={effort}
                  levels={levels}
                  names={names}
                  allowDefault={!effortChoices || effortChoices.some(c => c.value === 'default')}
                  select={onEffort}
                />
              </>
            )}
          </Picker>}
          <Picker
            label={`选择模型，当前为${caption}`}
            action="选择模型"
            caption={caption}
            icon={<ModelLogo url={selected?.logo} size={16} />}
            panelClass="model-picker"
            disabled={disabled || (protocol === 'native' && !nativeModels?.length)}
            onOpen={() => {
              if (protocol !== 'native' && (protocol === 'Messages' || usesYxCatalog(provider.baseUrl))) {
                setLoading(true);
                setLoadError('');
                const baseUrl = protocol === 'Messages' ? BUILTIN_PROVIDER_BASE : provider.baseUrl;
                void window.yispace.call('provider.models', { baseUrl })
                  .catch(() => setLoadError('读取模型库失败，请重新打开模型选择器重试'))
                  .finally(() => setLoading(false));
              }
            }}
          >
            {(close) => (
              <>
                {hint}
                {empty}
                <ModelChoices
                  groups={groups}
                  selected={model}
                  follow={follow}
                  choose={(id) => {
                    onModel(id);
                    close();
                  }}
                />
                <button
                  className="model-browse"
                  onClick={() => {
                    close();
                    setBrowsing(true);
                  }}
                >
                  浏览全部模型 <ChevronRight size={14} />
                </button>
              </>
            )}
          </Picker>
        </>
      )}
      {notice}
      {browsing && createPortal(
        <Modal title="切换模型" className="composer-catalog" onClose={() => setBrowsing(false)}>
          {hint}
          {empty}
          <ModelChoices groups={groups} selected={model} follow={follow} choose={(id) => {
            onModel(id);
            setBrowsing(false);
          }} />
        </Modal>,
        document.body,
      )}
    </div>
  );
}

export function ComposerModels({
  conversation,
  contacts,
  provider,
  running,
  act,
}: {
  conversation: Conversation;
  contacts: Agent[];
  provider: Snapshot['provider'];
  running: boolean;
  act: Act;
}) {
  const [savedDuringRun, setSavedDuringRun] = useState(false);
  useEffect(() => {
    if (!running) setSavedDuringRun(false);
  }, [running, savedDuringRun]);
  const nextTurnHint = running && (
    <small className="model-timing">当前执行沿用原设置，模型和思考强度的更改从下一轮执行生效。</small>
  );
  type Choice = NonNullable<Conversation['modelOverride']> | null;
  const [pending, setPending] = useState<Choice>();
  const queued = useRef<Choice | undefined>(undefined);
  const writing = useRef(false);
  const current = pending === undefined ? conversation.modelOverride : pending;
  const leader = contacts.find((agent) => agent.id === conversation.leaderId);
  const model = current?.model || leader?.model || provider.defaultModel;
  const effort = current?.reasoningEffort ?? leader?.reasoningEffort ?? DEFAULT_REASONING_EFFORT;
  async function save(settings: Choice) {
    queued.current = settings;
    setPending(settings);
    if (writing.current) return;
    writing.current = true;
    try {
      while (queued.current !== undefined) {
        const next = queued.current;
        queued.current = undefined;
        const saved = await act('conversation.configureModel', { id: conversation.id, settings: next });
        setSavedDuringRun(!!saved && running);
      }
    } finally {
      writing.current = false;
      setPending(undefined);
    }
  }
  function chooseModel(id: string | null) {
    void save(id ? { model: id, reasoningEffort: effort } : null);
  }
  return (
    <ComposerModelBar
      provider={provider}
      extraModels={[model, ...contacts.map((agent) => agent.model)]}
      model={current?.model}
      effort={effort}
      follow
      hint={nextTurnHint}
      notice={
        running &&
        savedDuringRun && (
          <small role="status" className="model-saved">
            已保存，下一轮执行生效
          </small>
        )
      }
      onModel={chooseModel}
      onEffort={(value) => {
        if (current) void save({ model: current.model, reasoningEffort: value as ReasoningEffort });
      }}
    />
  );
}

export function ComposerGit({
  workspace,
  act,
  openGit,
}: {
  workspace?: string;
  act: Act;
  openGit: (id: string) => void;
}) {
  const [info, setInfo] = useState<WorkspaceBranches | null>(null);
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    const next = workspace
      ? await window.yispace
          .call<WorkspaceBranches | null>('git.workspaceBranches', workspace)
          .catch(() => null)
      : null;
    if (request === sequence.current) setInfo(next);
  }, [workspace]);
  useEffect(() => {
    setInfo(null);
    void refresh();
    const tick = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('focus', tick);
    const timer = window.setInterval(tick, 20000);
    return () => {
      sequence.current++;
      window.removeEventListener('focus', tick);
      window.clearInterval(timer);
    };
  }, [refresh]);
  if (!info)
    return (
      <button
        type="button"
        className="composer-chip"
        disabled
        aria-label="当前 Git 分支 无"
        title="当前工作目录无可用 Git 分支"
      >
        <GitBranch size={14} />
        <span>无</span>
      </button>
    );
  const choose = async (branch?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const repo: GitRepository | undefined = await act('git.add', info.root);
      if (!repo) return;
      if (branch === undefined) openGit(repo.id);
      else {
        await act('git.action', { id: repo.id, action: 'branch.switch', name: branch });
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Picker
      label={`当前 Git 分支 ${info.branch}`}
      caption={
        <>
          <GitBranch size={14} />
          <span>{info.branch}</span>
        </>
      }
      disabled={busy}
      onOpen={() => void refresh()}
    >
      {(close) => (
        <>
          <small>{info.conflicted ? '请先解决工作区冲突' : '切换本地分支'}</small>
          {info.branches.map((branch) => (
            <button
              key={branch}
              disabled={busy || info.conflicted || branch === info.branch}
              onClick={() => {
                close();
                void choose(branch);
              }}
            >
              {branch}
              {branch === info.branch && <Check size={15} />}
            </button>
          ))}
          <button
            onClick={() => {
              close();
              void choose();
            }}
          >
            打开 Git 工作台
            <ArrowUpRight size={15} />
          </button>
        </>
      )}
    </Picker>
  );
}
