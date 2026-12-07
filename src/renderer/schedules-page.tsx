import { useState, type FormEvent } from 'react';
import { CalendarClock, List, Plus } from 'lucide-react';
import type { ScheduledJob } from '../shared/schedules';
import type { Agent, Snapshot } from '../shared/types';
import { Badge, Empty, IconButton, Modal, type Act } from './ui';
import './schedules.css';

function defaultStart() {
  const date = new Date(Date.now() + 60_000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function CreateSchedule({
  agents,
  act,
  close,
  created,
}: {
  agents: Agent[];
  act: Act;
  close: () => void;
  created: (id: string) => void;
}) {
  const [repeat, setRepeat] = useState(false);
  const [start] = useState(defaultStart);
  const [saving, setSaving] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving) return;
    const data = new FormData(e.currentTarget);
    setSaving(true);
    try {
      const job = await act('schedule.create', {
        name: data.get('name'),
        prompt: data.get('prompt'),
        agentId: data.get('agent'),
        nextAt: new Date(String(data.get('start'))).getTime(),
        mode: data.get('mode'),
        maxRuns: repeat ? Number(data.get('max')) : 1,
        intervalMinutes: repeat ? Number(data.get('interval')) : 0,
      });
      if (job) created(job.id);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal title="创建定时任务" onClose={close}>
      <form className="schedule-form" onSubmit={submit}>
        <label>
          任务名称
          <input name="name" maxLength={100} required autoFocus />
        </label>
        <label>
          执行联系人
          <select name="agent" required>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          任务内容
          <textarea name="prompt" rows={4} maxLength={32000} required />
        </label>
        <div className="schedule-fields">
          <label>
            首次执行时间
            <input type="datetime-local" name="start" defaultValue={start} required />
          </label>
          <label>
            执行频率
            <select
              value={repeat ? 'repeat' : 'once'}
              onChange={(e) => setRepeat(e.target.value === 'repeat')}
            >
              <option value="once">仅一次</option>
              <option value="repeat">按间隔重复</option>
            </select>
          </label>
        </div>
        {repeat && (
          <div className="schedule-fields">
            <label>
              间隔（分钟）
              <input name="interval" type="number" min={1} max={525600} required defaultValue={60} />
            </label>
            <label>
              最大执行次数
              <input name="max" type="number" min={1} max={10000} required defaultValue={10} />
            </label>
          </div>
        )}
        <label>
          执行会话
          <select name="mode">
            <option value="separate">每次新建独立会话</option>
            <option value="shared">本任务共用一个会话</option>
          </select>
        </label>
        <small className="muted">YiSpace 运行时自动执行，恢复运行后只补最近一次。</small>
        <footer>
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="primary" disabled={saving || !agents.length}>
            创建任务
          </button>
        </footer>
      </form>
    </Modal>
  );
}

function nextRun(job: ScheduledJob) {
  if (job.history.length >= job.maxRuns) return '已达执行上限';
  if (job.paused) return '已暂停';
  return '下次 ' + new Date(job.nextAt).toLocaleString();
}

export function SchedulesPage({
  state,
  act,
  open,
}: {
  state: Snapshot;
  act: Act;
  open: (scheduleId: string, name: string, chatId?: string, messageId?: string) => void;
}) {
  const [selected, setSelected] = useState('');
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const job = state.schedules.find((item) => item.id === selected) ?? state.schedules[0];
  const retained = new Map<string, string>();
  const liveIds = new Set(state.schedules.map(item => item.id));
  for (const chat of state.conversations) {
    if (chat.scheduleId && !liveIds.has(chat.scheduleId) && !chat.archivedAt && !retained.has(chat.scheduleId))
      retained.set(chat.scheduleId, chat.name.replace(/ · 第 \d+ 次$/, ''));
  }
  return (
    <section className="workbench" aria-label="定时任务工作台">
      <aside className="workbench-list">
        <header>
          <h2>定时任务</h2>
          <IconButton title="创建定时任务" onClick={() => setCreating(true)}>
            <Plus size={18} />
          </IconButton>
        </header>
        <div className="workbench-items">
          {state.schedules.map((item) => (
            <div className="schedule-list-row" key={item.id}>
            <button
              className={'workbench-item' + (item === job ? ' selected' : '')}
              onClick={() => open(item.id, item.name)}
            >
              <CalendarClock size={18} />
              <span>
                <strong>{item.name}</strong>
                <small>{nextRun(item)}</small>
              </span>
            </button>
            <IconButton title={`查看「${item.name}」任务详情`} onClick={() => setSelected(item.id)}><List size={16}/></IconButton>
            </div>
          ))}
          {retained.size > 0 && <div className="section-label">已删除任务的会话</div>}
          {[...retained].map(([id, name]) => <button key={id} className="workbench-item" onClick={() => open(id, name)}>
            <CalendarClock size={18}/><span><strong>{name}</strong></span>
          </button>)}
        </div>
      </aside>
      <section className="workbench-main">
        {job ? (
          <>
            <header className="workbench-header">
              <div>
                <strong>{job.name}</strong>
                <small>{nextRun(job)}</small>
              </div>
              {job.history.length < job.maxRuns && (
                <button onClick={() => void act('schedule.pause', { id: job.id, paused: !job.paused })}>
                  {job.paused ? '恢复定时任务' : '暂停定时任务'}
                </button>
              )}
              <button onClick={() => setDeleting(true)}>删除</button>
            </header>
            <div className="schedule-detail">
              <dl>
                <dt>执行联系人</dt>
                <dd>{state.agents.find((a) => a.id === job.agentId)?.name ?? '已删除'}</dd>
                <dt>执行频率</dt>
                <dd>{job.intervalMinutes ? `每 ${job.intervalMinutes} 分钟` : '仅一次'}</dd>
                <dt>执行次数</dt>
                <dd>
                  {job.history.length} / {job.maxRuns}
                </dd>
                <dt>执行会话</dt>
                <dd>{job.mode === 'separate' ? '每次新建独立会话' : '本任务共用一个会话'}</dd>
                <dt>任务内容</dt>
                <dd>{job.prompt}</dd>
              </dl>
              <h3>历史执行记录</h3>
              {!job.history.length && <p className="muted">暂无执行记录</p>}
              {job.history
                .slice()
                .reverse()
                .map((entry, i) => {
                  const chat = state.conversations.find((c) => c.id === entry.conversationId);
                  return (
                    <div className="schedule-history" key={entry.id}>
                      <div>
                        <strong>第 {job.history.length - i} 次</strong>
                        <small>{new Date(entry.at).toLocaleString()}</small>
                        {entry.error && <small>{entry.error}</small>}
                      </div>
                      <Badge status={entry.status} />
                      {chat ? (
                        <button
                          onClick={async () => {
                            if (chat.archivedAt && !(await act('conversation.restore', chat.id))) return;
                            open(job.id, job.name, chat.id, entry.messageId);
                          }}
                        >
                          {chat.archivedAt ? '恢复并查看会话' : '查看会话'}
                        </button>
                      ) : (
                        entry.conversationId && <small>会话已删除</small>
                      )}
                    </div>
                  );
                })}
            </div>
          </>
        ) : (
          <Empty title="暂无定时任务">
            <button className="primary" onClick={() => setCreating(true)}>
              创建任务
            </button>
          </Empty>
        )}
      </section>
      {creating && (
        <CreateSchedule
          agents={state.agents.filter((a) => !a.deleted)}
          act={act}
          close={() => setCreating(false)}
          created={(id) => {
            setSelected(id);
            setCreating(false);
          }}
        />
      )}
      {deleting && job && (
        <Modal title="删除定时任务" onClose={() => setDeleting(false)}>
          <div className="schedule-form">
            <p>删除「{job.name}」及其执行记录？已创建的会话会保留。</p>
            <footer>
              <button onClick={() => setDeleting(false)}>取消</button>
              <button
                onClick={async () => {
                  if (await act('schedule.delete', job.id)) setDeleting(false);
                }}
              >
                确认删除
              </button>
            </footer>
          </div>
        </Modal>
      )}
    </section>
  );
}
