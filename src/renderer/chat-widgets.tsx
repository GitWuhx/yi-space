import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Conversation, PanelWidthKey, Settings } from '../shared/types';
import { limitName, userName } from '../shared/conversation';
import type { Act } from './ui';

type PanelLimits = { min?: number; max?: number; fraction?: number };
function panelBounds(axis: 'width' | 'height', limits: PanelLimits) {
  const min = limits.min ?? (axis === 'width' ? 220 : 170);
  const max = Math.max(
    min,
    Math.min(
      limits.max ?? (axis === 'width' ? 480 : 520),
      (axis === 'width' ? window.innerWidth : window.innerHeight) *
        (limits.fraction ?? (axis === 'width' ? 0.36 : 0.52)),
    ),
  );
  return { min, max, bound: (n: number) => Math.round(Math.max(min, Math.min(n, max))) };
}
export function usePanelSize(
  saved: number | undefined,
  fallback: number,
  axis: 'width' | 'height',
  limits: PanelLimits = {},
) {
  const bound = (n: number) => panelBounds(axis, limits).bound(n);
  const [size, setSize] = useState(() => bound(saved ?? fallback));
  useEffect(() => setSize(bound(saved ?? fallback)), [saved]);
  useEffect(() => {
    const resize = () => setSize((n) => bound(n));
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [axis, limits.min, limits.max, limits.fraction]);
  return [size, (n: number) => setSize(bound(n))] as const;
}

export function useSavedPanelWidth(
  settings: Settings,
  act: Act,
  key: PanelWidthKey,
  fallback: number,
  limits: PanelLimits = { min: 180, max: 420, fraction: 0.25 },
) {
  const [size, onChange] = usePanelSize(settings.panelWidths?.[key], fallback, 'width', limits);
  return {
    width: size,
    splitter: {
      axis: 'width' as const,
      size,
      onChange,
      limits,
      onSave: (width: number) => {
        void act('layout.save', { panelWidths: { [key]: width } });
      },
    },
  };
}

export function Splitter({
  axis,
  size,
  onChange,
  onSave,
  reverse = false,
  label,
  limits = {},
}: {
  axis: 'width' | 'height';
  size: number;
  onChange: (size: number) => void;
  onSave: (size: number) => void;
  reverse?: boolean;
  label?: string;
  limits?: PanelLimits;
}) {
  const start = useRef<{ position: number; size: number } | undefined>(undefined);
  const current = useRef(size);
  current.current = size;
  const { min, max, bound } = panelBounds(axis, limits);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label ?? (axis === 'width' ? '调整对话列表宽度' : '调整输入框高度')}
      aria-orientation={axis === 'width' ? 'vertical' : 'horizontal'}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={Math.round(max)}
      className={`panel-splitter ${axis}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { position: axis === 'width' ? e.clientX : e.clientY, size };
      }}
      onPointerMove={(e) => {
        if (start.current)
          onChange(
            start.current.size +
              (axis === 'width' ? e.clientX - start.current.position : start.current.position - e.clientY) *
                (reverse ? -1 : 1),
          );
      }}
      onPointerUp={(e) => {
        if (!start.current) return;
        start.current = undefined;
        e.currentTarget.releasePointerCapture(e.pointerId);
        onSave(current.current);
      }}
      onPointerCancel={() => {
        start.current = undefined;
        onSave(current.current);
      }}
      onKeyDown={(e) => {
        const direction =
          axis === 'width' ? { ArrowLeft: -16, ArrowRight: 16 } : { ArrowDown: -16, ArrowUp: 16 };
        const delta = direction[e.key as keyof typeof direction];
        if (!delta) return;
        e.preventDefault();
        const next = bound(size + delta * (reverse ? -1 : 1));
        onChange(next);
        onSave(next);
      }}
    />
  );
}

function GroupAnnouncement({ conversation, act }: { conversation: Conversation; act: Act }) {
  const [draft, setDraft] = useState<string>();
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState('');
  if (draft === undefined) return (
    <button className="profile-row editable-profile-row" onClick={() => { setDraft(conversation.announcement ?? ''); setError(''); }}>
      <small>群公告</small><span>{conversation.announcement || '点击设置'}</span><ChevronRight size={15} />
    </button>
  );
  return <div className="profile-field">
    <small>群公告</small>
    <textarea autoFocus aria-label="群公告" rows={3} maxLength={4000} value={draft} disabled={publishing} onChange={event => setDraft(event.target.value)} />
    <div className="dialog-actions">
      <button disabled={publishing} onClick={() => setDraft(undefined)}>取消</button>
      <button className="primary" disabled={publishing || draft === (conversation.announcement ?? '')} onClick={async () => {
        setPublishing(true);
        if (await act('conversation.updateGroup', { id: conversation.id, announcement: draft })) setDraft(undefined);
        else setError('发布失败，请重试');
        setPublishing(false);
      }}>发布公告</button>
    </div>
    {error && <small role="alert">{error}</small>}
  </div>;
}

export function EditableGroupField({
  conversation: c,
  field,
  label,
  act,
  heading = false,
  profile,
}: {
  conversation: Conversation;
  field: 'name' | 'remark' | 'nickname';
  label: string;
  act: Act;
  heading?: boolean;
  profile?: import('../shared/types').UserProfile;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(c[field] || '');
  const [status, setStatus] = useState('');
  const draft = useRef(value);
  const saved = useRef(c[field] || '');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saving = useRef(false);
  const composing = useRef(false);
  const commitRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!editing) {
      setValue(c[field] || '');
      draft.current = c[field] || '';
      saved.current = c[field] || '';
    }
  }, [c[field], editing]);
  async function commit() {
    clearTimeout(timer.current);
    if (saving.current || composing.current || draft.current === saved.current) return;
    const next = field === 'name' || field === 'nickname' ? draft.current.trim() : draft.current;
    if (next === saved.current) return;
    if (field === 'name' && !next) {
      setStatus('群名称不能为空');
      return;
    }
    saving.current = true;
    setStatus('保存中…');
    const result = await act('conversation.updateGroup', { id: c.id, [field]: next });
    saving.current = false;
    if (result) {
      saved.current = next;
      setStatus('已自动保存');
    } else setStatus('保存失败，点击重试');
    if (result && draft.current !== next) timer.current = setTimeout(() => void commitRef.current(), 500);
  }
  commitRef.current = commit;
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      void commitRef.current();
    },
    [],
  );
  const start = () => {
    setEditing(true);
    setStatus('');
  };
  if (!editing)
    return heading ? (
      <h2
        className="editable-chat-title"
        title="双击编辑群名称"
        onDoubleClick={start}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'F2') start();
        }}
      >
        {c.name}
      </h2>
    ) : (
      <button className="profile-row editable-profile-row" onClick={start}>
        <small>{label}</small>
        <span>{field === 'nickname' ? userName(c, profile) : c[field] || '点击设置'}</span>
        <ChevronRight size={15} />
      </button>
    );
  const props = {
    autoFocus: true,
    'aria-label': label,
    value,
    maxLength: field === 'name' ? 40 : field === 'remark' ? 1000 : 60,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const next = field === 'name' ? limitName(e.target.value) : e.target.value;
      draft.current = next;
      setValue(next);
      setStatus('待保存');
      clearTimeout(timer.current);
      if (!composing.current) timer.current = setTimeout(() => void commitRef.current(), 650);
    },
    onCompositionStart: () => {
      composing.current = true;
      clearTimeout(timer.current);
    },
    onCompositionEnd: () => {
      composing.current = false;
      timer.current = setTimeout(() => void commitRef.current(), 650);
    },
    onBlur: () => {
      void commitRef.current().then(() => {
        if (draft.current.trim() === saved.current.trim()) setEditing(false);
      });
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' && !e.nativeEvent.isComposing && (field === 'name' || field === 'nickname')) {
        e.preventDefault();
        (e.target as HTMLElement).blur();
      }
    },
  };
  return (
    <div className={heading ? 'title-field' : 'profile-field'}>
      {!heading && <small>{label}</small>}
      {field === 'remark' ? (
        <textarea {...props} rows={3} />
      ) : (
        <input {...props} />
      )}
      <small role="status" onClick={() => void commitRef.current()}>
        {status || '修改后自动保存'}
      </small>
    </div>
  );
}
export function GroupProfile({
  conversation,
  act,
  profile,
}: {
  conversation: Conversation;
  act: Act;
  profile?: import('../shared/types').UserProfile;
}) {
  return (
    <section className="group-profile">
      <h3>群管理</h3>
      <label>未点名时的群聊回复
        <select value={conversation.replyMode ?? 'leader'} onChange={event => void act('conversation.updateGroup', {
          id: conversation.id, replyMode: event.target.value,
        })}>
          <option value="leader">负责人回复</option><option value="mentions">仅点名时回复</option><option value="all">全员回复</option>
        </select>
      </label>
      {(
        [
          ['name', '群聊名称'],
          ['announcement', '群公告'],
          ['remark', '群备注'],
          ['nickname', '我在本群的昵称'],
        ] as const
      ).map(([field, label]) => field === 'announcement' ? (
        <GroupAnnouncement key={`${conversation.id}:announcement`} conversation={conversation} act={act} />
      ) : (
        <EditableGroupField
          key={field}
          conversation={conversation}
          field={field}
          label={label}
          act={act}
          profile={profile}
        />
      ))}
      <p className="muted">群资料对本群所有 Agent 公开，修改自动保存。</p>
    </section>
  );
}
