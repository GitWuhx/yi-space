import { useState } from 'react';
import { createPortal } from 'react-dom';
import { DEFAULT_REASONING_EFFORT, type ReasoningEffort } from '../shared/reasoning';
import { ModelInput } from './model-input';
import type { ModelOption } from '../shared/model-catalog';
import { ContextLimitInput } from './context-limit';
import { ReasoningSelect } from './reasoning-select';
import { Modal, type Act } from './ui';

export function AgentModelsDialog({
  initialModel,
  initialContextLimit,
  models,
  count,
  act,
  onClose,
  onApplied,
}: {
  initialModel: string;
  initialContextLimit: string;
  models: ModelOption[];
  count: number;
  act: Act;
  onClose: () => void;
  onApplied: (count: number) => void;
}) {
  const [model, setModel] = useState(initialModel);
  const [scope, setScope] = useState('model');
  const [limit, setLimit] = useState(initialContextLimit);
  const [effort, setEffort] = useState<ReasoningEffort>(DEFAULT_REASONING_EFFORT);
  const [busy, setBusy] = useState(false);
  const valid =
    scope === 'context'
      ? limit === '' || (Number.isSafeInteger(Number(limit)) && Number(limit) > 0)
      : !!model.trim() && model.trim().length <= 200;
  const apply = async () => {
    if (busy || !count || !valid) return;
    setBusy(true);
    try {
      const result =
        scope === 'context'
          ? await act('agents.contextLimit', { contextLimit: limit ? Number(limit) : null })
          : await act('agents.configureModels', { model: model.trim(), reasoningEffort: effort });
      if (result) onApplied(result.total);
    } finally {
      setBusy(false);
    }
  };
  return createPortal(
    <Modal
      title="统一设置 AI 伙伴"
      className="agent-models-modal"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="form-content"
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void apply();
        }}
      >
        <label>
          设置项目
          <select value={scope} disabled={busy} onChange={(e) => setScope(e.target.value)}>
            <option value="model">模型与思考等级</option>
            <option value="context">上下文展示上限</option>
          </select>
        </label>
        <p>
          将覆盖通讯录中全部 <strong>{count}</strong> 位 AI 伙伴的
          {scope === 'context' ? '上下文展示上限' : '模型和思考等级'}。
        </p>
        {scope === 'context' ? (
          <>
            <ContextLimitInput
              value={limit}
              onChange={setLimit}
              placeholder="留空跟随各自的模型设置"
              disabled={busy}
            />
            <small>仅用于会话头像中的占比估算。</small>
          </>
        ) : (
          <>
            <label>
              模型 ID
              <ModelInput
                label="统一模型 ID"
                value={model}
                onChange={setModel}
                models={models}
                placeholder="选择或填写模型 ID"
              />
            </label>
            <label>
              思考等级
              <ReasoningSelect value={effort} onChange={setEffort} disabled={busy} />
            </label>
            <p className="muted">从下次执行生效，当前回复不受影响。</p>
            <small>此操作不修改默认模型。</small>
          </>
        )}
        <div className="row end">
          <button type="button" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary" disabled={busy || !count || !valid}>
            {busy ? '正在应用…' : '确认覆盖'}
          </button>
        </div>
      </form>
    </Modal>,
    document.body,
  );
}
