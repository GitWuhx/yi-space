import { toolLabel } from '../shared/tool-info';
import { reasoningLabel } from '../shared/reasoning';
import { ToolOutput } from './tool-output';
import { TaskActionCard } from './task-action';
import { executionMode } from '../shared/task-execution';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleAlert,
  ListChecks,
  LoaderCircle,
  MessageSquare,
  Square,
  Terminal,
  Trash2,
  Users,
} from 'lucide-react';
import { MessageMarkdown as Markdown } from './message-markdown';
import remarkGfm from 'remark-gfm';
import type { Snapshot } from '../shared/types';
import { liveStatuses, statusLabels } from '../shared/types';
import { taskHasWork, taskTree } from '../shared/task-state';
import { AttachmentView, Avatar, Badge, InteractionView, type Act } from './ui';
import { CopyButton, CopyableCode } from './copy-button';

type Tab = 'overview' | 'execution' | 'members' | 'attention';
const time = (at: number) =>
  new Date(at).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
const traceNames: Record<string, string> = {
  commandExecution: '运行命令',
  fileChange: '修改文件',
  mcpToolCall: '调用工具',
  dynamicToolCall: '协作与工具',
  collabAgentToolCall: '协作调用',
  webSearch: '搜索',
  imageView: '查看图片',
  functionCallOutput: '工具结果',
  contextCompaction: '整理上下文',
  plan: '计划',
  reasoning: '思考摘要',
};
function Prose({ text }: { text: string }) {
  return (
    <div className="task-prose">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          img: () => <span>[图片]</span>,
          pre: CopyableCode,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
function Section({ title, children, extra }: { title: string; children: ReactNode; extra?: ReactNode }) {
  return (
    <section className="task-section">
      <div className="task-section-heading">
        <h4>{title}</h4>
        {extra}
      </div>
      {children}
    </section>
  );
}

export function TaskDetail({
  state,
  taskId,
  runId,
  onDelete,
  act,
}: {
  state: Snapshot;
  taskId?: string;
  runId?: string;
  onDelete: (taskId: string) => void;
  act: Act;
}) {
  const initialTaskId = taskId ?? state.runs.find((r) => r.id === runId)?.taskId;
  const [navigation, setNavigation] = useState<string[]>([]);
  const [tab, setTab] = useState<Tab>(runId || !initialTaskId ? 'execution' : 'overview');
  const [selectedRun, setSelectedRun] = useState<string>();
  const [resuming, setResuming] = useState(false);
  const [resumePoint, setResumePoint] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const task = state.tasks.find((t) => t.id === (navigation.at(-1) ?? initialTaskId));
  const scope = task ? taskTree(state, task.id) : new Set<string>();
  const rootTask = state.tasks.find((t) => t.id === task?.rootId) ?? task;
  const memberName = (id: string) => state.agents.find((a) => a.id === id)?.name ?? '已移除成员';
  const runs = state.runs
    .filter((r) => (task ? !!r.taskId && scope.has(r.taskId) : r.id === runId))
    .slice()
    .reverse();
  const run =
    runs.find((r) => r.id === selectedRun) ??
    (!navigation.length ? runs.find((r) => r.id === runId) : undefined) ??
    runs.find((r) => liveStatuses.includes(r.status)) ??
    runs[0];
  const interactions = state.interactions.filter(
    (i) => i.state === 'pending' && runs.some((r) => r.id === i.runId),
  );
  const children = state.tasks.filter((t) => t.parentId === task?.id && !!task);
  const busy = task ? taskHasWork(state, scope) : !!run && liveStatuses.includes(run.status);
  const canResume =
    task?.agentId &&
    !busy &&
    ['completed', 'review', 'failed', 'cancelled', 'interrupted', 'blocked', 'waiting_children'].includes(
      task.status,
    );
  const agent = state.agents.find((a) => a.id === (task?.agentId ?? run?.agentId));
  const conversation = state.conversations.find(
    (c) => c.id === (task?.conversationId ?? run?.conversationId),
  );
  const tabs: { id: Tab; name: string; count?: number }[] = [
    ...(task ? [{ id: 'overview' as const, name: '任务概览' }] : []),
    { id: 'execution', name: '执行记录', count: runs.length },
    ...(task ? [{ id: 'members' as const, name: '成员任务', count: children.length }] : []),
    ...(interactions.length || tab === 'attention'
      ? [{ id: 'attention' as const, name: '待你处理', count: interactions.length }]
      : []),
  ];
  const navigate = (ids: string[]) => {
    setNavigation(ids);
    setSelectedRun(undefined);
    setTab('overview');
    setResuming(false);
    setResumePoint('');
  };
  useEffect(() => {
    scroll.current?.scrollTo(0, 0);
  }, [tab, task?.id, run?.id]);
  useEffect(() => {
    if (!canResume) setResuming(false);
  }, [canResume]);

  if (!task && !run) return <div className="task-empty">未找到这项任务或执行记录。</div>;
  const events = run
    ? [
        ...state.traces
          .filter((t) => t.runId === run.id && t.kind !== 'usage')
          .map((trace) => ({ id: trace.id, at: trace.at, trace, message: undefined })),
        ...state.messages
          .filter((m) => m.runId === run.id && m.runtimeItemId && m.sender === 'agent')
          .map((message) => ({ id: message.id, at: message.createdAt, message, trace: undefined })),
      ].sort((a, b) => a.at - b.at)
    : [];

  return (
    <div className="task-detail">
      <div className="task-heading">
        {navigation.length > 0 && (
          <button className="task-back" onClick={() => navigate(navigation.slice(0, -1))}>
            <ArrowLeft size={14} />
            {navigation.length === 1 ? '返回原任务' : '返回上级任务'}
          </button>
        )}
        <div className="task-heading-title">
          <h3>{task ? '任务目标' : '成员执行'}</h3>
          <Badge status={task?.status ?? run!.status} />
        </div>
        {task && (
          <div className="task-goal">
            {task.goal.length > 180 ? (
              <details>
                <summary>
                  {task.goal.slice(0, 140)}…<span>展开完整目标</span>
                </summary>
                <p>{task.goal}</p>
              </details>
            ) : (
              task.goal
            )}
          </div>
        )}
        <div className="task-meta">
          <Avatar value={agent?.avatar} size={22} />
          <span>{agent?.name ?? '群成员协作'}</span>
          <span className="task-meta-divider">·</span>
          <span>{conversation?.name}</span>
          <time>{time(task?.updatedAt ?? run!.startedAt)}</time>
        </div>
      </div>
      {interactions.length > 0 && (
        <button
          className="task-attention"
          onClick={() => {
            setTab('attention');
            setResuming(false);
          }}
        >
          <CircleAlert size={17} />
          <span>
            等待你回答问题 <b>{interactions.length} 项</b>
          </span>
          <span>去处理</span>
          <ArrowRight size={15} />
        </button>
      )}
      <div
        className="task-tabs"
        role="tablist"
        aria-label="任务详情内容"
        onKeyDown={(e) => {
          const index = tabs.findIndex((t) => t.id === tab);
          const next =
            e.key === 'ArrowRight'
              ? (index + 1) % tabs.length
              : e.key === 'ArrowLeft'
                ? (index + tabs.length - 1) % tabs.length
                : e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? tabs.length - 1
                    : -1;
          if (next < 0) return;
          e.preventDefault();
          setTab(tabs[next].id);
          e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
        }}
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            id={`task-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="task-tab-content"
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
          >
            {t.name}
            {t.count !== undefined && <span>{t.count}</span>}
          </button>
        ))}
      </div>
      <div
        className="task-scroll"
        ref={scroll}
        role="tabpanel"
        id="task-tab-content"
        aria-labelledby={`task-tab-${tab}`}
        tabIndex={0}
      >
        {tab === 'overview' && task && (
          <>
            {task.waitReason && (
              <p className="task-notice" role="status">
                <CircleAlert size={17} />
                {task.waitReason}
              </p>
            )}
            <div className="task-overview-stats">
              {task.plan.length > 0 && (
                <span>
                  <ListChecks size={16} />
                  计划 {task.plan.filter((s) => s.status === 'completed').length}/{task.plan.length}
                </span>
              )}
              <button onClick={() => setTab('members')}>
                <Users size={16} />
                成员任务 {children.length}
                <ChevronRight size={14} />
              </button>
              <button onClick={() => setTab('execution')}>
                <Terminal size={16} />
                执行 {runs.length} 次<ChevronRight size={14} />
              </button>
            </div>
            <Section
              title="交付结果"
              extra={task.result ? <CopyButton value={task.result} label="复制交付结果" /> : undefined}
            >
              {task.result ? (
                <Prose text={task.result} />
              ) : (
                <div className="task-placeholder">
                  {busy ? (
                    <>
                      <LoaderCircle size={18} className="spin" />
                      任务正在进行，结果会在这里更新。
                    </>
                  ) : (
                    '尚未提交交付结果，可查看执行记录了解进展。'
                  )}
                </div>
              )}
            </Section>
            {task.unresolved && (
              <Section title="待解决问题">
                <div className="task-unresolved">
                  <Prose text={task.unresolved} />
                </div>
              </Section>
            )}
            {(task.result || task.verification) && (
              <Section title="验证记录">
                <Prose text={task.verification || '尚未提交验证记录，请核对实际结果。'} />
              </Section>
            )}
            {task.artifacts.length > 0 && (
              <Section title="交付文件">
                <div className="task-files">
                  {task.artifacts.map((id) => {
                    const a = state.attachments.find((a) => a.id === id);
                    return a ? <AttachmentView key={id} attachment={a} act={act} /> : null;
                  })}
                </div>
              </Section>
            )}
            {task.plan.length > 0 && (
              <Section title="执行计划">
                <ol className="task-plan">
                  {task.plan.map((s, i) => (
                    <li key={i} className={s.status}>
                      {s.status === 'completed' ? (
                        <CheckCircle2 size={17} />
                      ) : s.status === 'inProgress' && busy ? (
                        <LoaderCircle size={17} className="spin" />
                      ) : (
                        <Circle size={17} />
                      )}
                      <span>{s.step}</span>
                      <small>
                        {s.status === 'completed'
                          ? '已完成'
                          : s.status === 'inProgress'
                            ? busy
                              ? '进行中'
                              : '未完成'
                            : '待执行'}
                      </small>
                    </li>
                  ))}
                </ol>
              </Section>
            )}
            {rootTask?.collaboration && (
              <Section title="协作范围">
                <p className="execution-mode-summary">
                  Agent 安排：
                  {executionMode(rootTask) === 'serial' ? '串行 · 按顺序执行' : '并行 · 独立工作同时执行'}
                </p>
                <p>任务目标：{rootTask.collaboration.scope}</p>
                <p>
                  负责人：{memberName(rootTask.collaboration.leaderId)} · 参与成员：
                  {rootTask.collaboration.members.map(memberName).join('、')}
                </p>
              </Section>
            )}
            {task.changes.length > 0 && (
              <details className="task-changes">
                <summary>需求与计划变更记录（{task.changes.length}）</summary>
                {task.changes
                  .slice()
                  .reverse()
                  .map((change, i) => (
                    <div key={i}>
                      <time>{time(change.at)}</time>
                      <p>{change.text}</p>
                    </div>
                  ))}
              </details>
            )}
          </>
        )}
        {tab === 'members' && (
          <>
            <p className="task-help">查看每位成员实际执行的任务、结果和记录；点击可进入子任务。</p>
            {!children.length && (
              <div className="task-empty">
                <Users size={26} />
                <p>尚未分配成员任务</p>
              </div>
            )}
            <div className="task-members">
              {children.map((child) => {
                const member = state.agents.find((a) => a.id === child.agentId);
                const count = state.runs.filter((r) => r.taskId === child.id).length;
                return (
                  <article key={child.id} className="task-member">
                    <Avatar value={member?.avatar} size={32} />
                    <div className="task-member-body">
                      <div>
                        <strong>{member?.name ?? '已移除成员'}</strong>
                        <Badge status={child.status} />
                      </div>
                      <p>{child.goal}</p>
                      <small>
                        {count} 次执行 · {time(child.updatedAt)}
                      </small>
                      {child.waitReason && <p className="task-member-warning">{child.waitReason}</p>}
                    </div>
                    <button onClick={() => navigate([...navigation, child.id])}>
                      查看子任务
                      <ChevronRight size={14} />
                    </button>
                  </article>
                );
              })}
            </div>
          </>
        )}
        {tab === 'execution' && (
          <>
            {run ? (
              <>
                <div className="task-run-picker">
                  <label htmlFor="task-run">执行批次</label>
                  <select id="task-run" value={run.id} onChange={(e) => setSelectedRun(e.target.value)}>
                    {runs.map((r, i) => (
                      <option key={r.id} value={r.id}>
                        第 {runs.length - i} 次 ·{' '}
                        {state.agents.find((a) => a.id === r.agentId)?.name ?? '成员'} · {time(r.startedAt)} ·{' '}
                        {statusLabels[r.status] ?? r.status}
                      </option>
                    ))}
                  </select>
                </div>
                <details className="task-run-info">
                  <summary>
                    <span>{state.agents.find((a) => a.id === run.agentId)?.name}</span>
                    <Badge status={run.status} />
                    <span>执行信息</span>
                  </summary>
                  <dl>
                    <dt>模型</dt>
                    <dd>{run.model || '未记录'}</dd>
                    <dt>思考等级</dt>
                    <dd>{run.reasoningEffort ? reasoningLabel(run.reasoningEffort) : '未记录'}</dd>
                    <dt>工作目录</dt>
                    <dd>{run.workspace}</dd>
                    <dt>开始时间</dt>
                    <dd>{time(run.startedAt)}</dd>
                  </dl>
                </details>
                {run.error && <p className="task-notice error-inline">{run.error}</p>}
                <div className="task-events">
                  {events.map(({ id, at, trace, message }) =>
                    message ? (
                      <section key={id} className="task-event task-output">
                        <div className="task-event-caption">
                          <MessageSquare size={15} />
                          <strong>回复</strong>
                          <time>{time(at)}</time>
                          <CopyButton value={message.text} label="复制回复内容" />
                        </div>
                        <Prose text={message.text} />
                      </section>
                    ) : (
                      trace &&
                      (trace.taskAction ? (
                        <TaskActionCard
                          key={id}
                          action={trace.taskAction}
                          status={trace.status}
                          detail={trace.detail}
                        />
                      ) : (
                        <details key={id} className="task-event" open={trace.kind !== 'reasoning'}>
                          <summary>
                            <ChevronRight className="task-disclosure" size={14} />
                            <span>
                              {toolLabel(trace.toolInfo, trace.status) ??
                                traceNames[trace.title] ??
                                traceNames[trace.kind] ??
                                trace.title}
                            </span>
                            <small className={trace.status === 'failed' ? 'task-member-warning' : ''}>
                              {trace.status === 'failed'
                                ? '失败'
                                : trace.status === 'completed'
                                  ? '完成'
                                  : liveStatuses.includes(run.status) && trace.status === 'started'
                                    ? '进行中'
                                    : '已结束'}
                            </small>
                            <time>{time(at)}</time>
                            <CopyButton value={trace.detail} label="复制执行内容" />
                          </summary>
                          {trace.kind === 'reasoning' ? (
                            <Prose text={trace.detail || '等待思考摘要…'} />
                          ) : (
                            <ToolOutput
                              text={trace.detail}
                              active={liveStatuses.includes(run.status) && trace.status === 'started'}
                            />
                          )}
                        </details>
                      ))
                    ),
                  )}
                </div>
                {!events.length && (
                  <div className="task-empty">
                    {liveStatuses.includes(run.status) ? (
                      <>
                        <LoaderCircle size={24} className="spin" />
                        <p>正在等待执行输出…</p>
                      </>
                    ) : (
                      '本次执行没有可展示的记录。'
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="task-empty">任务尚未开始执行。</div>
            )}
          </>
        )}
        {tab === 'attention' && (
          <>
            {!interactions.length ? (
              <div className="task-empty">
                <CheckCircle2 size={26} />
                <p>当前没有需要你处理的请求</p>
              </div>
            ) : (
              interactions.map((i) => {
                const r = runs.find((r) => r.id === i.runId);
                const a = state.agents.find((a) => a.id === r?.agentId);
                return (
                  <section key={i.id} className="task-request">
                    <div className="task-request-heading">
                      <Avatar value={a?.avatar} size={26} />
                      <strong>{a?.name ?? '成员'}</strong>
                      <span>正在等待你</span>
                    </div>
                    <InteractionView interaction={i} act={act} />
                  </section>
                );
              })
            )}
          </>
        )}
      </div>
      {resuming && canResume && (
        <form
          className="task-resume"
          onSubmit={(e) => {
            e.preventDefault();
            if (resumePoint.trim())
              void act('task.retry', { id: task!.id, text: resumePoint }).then((ok) => {
                if (ok) {
                  setResuming(false);
                  setResumePoint('');
                }
              });
          }}
        >
          <label htmlFor="task-resume-point">任务恢复点</label>
          <p>检查已有结果后，说明从哪一步继续。</p>
          <textarea
            autoFocus
            id="task-resume-point"
            rows={2}
            value={resumePoint}
            onChange={(e) => setResumePoint(e.target.value)}
            placeholder="例如：保留当前手牌，由老板继续出下一手，三位成员各自决策。"
          />
          <div>
            <CopyButton value={resumePoint} label="复制任务恢复点" />
            <button type="button" onClick={() => setResuming(false)}>
              取消
            </button>
            <button className="primary" type="submit" disabled={!resumePoint.trim()}>
              按指定恢复点继续
            </button>
          </div>
        </form>
      )}
      {!resuming && (
        <footer className="task-footer">
          <span>
            {interactions.length
              ? `${interactions.length} 项等待你处理`
              : busy
                ? '执行记录实时更新'
                : task?.status === 'completed'
                  ? '任务已完成'
                  : task?.status === 'review'
                    ? '任务已完成'
                    : '查看记录与结果'}
          </span>
          <div>
            {tab === 'execution' && run && liveStatuses.includes(run.status) && (
              <button
                className="danger"
                onClick={() =>
                  void act('run.stop', { conversationId: run.conversationId, agentId: run.agentId })
                }
              >
                <Square size={13} />
                停止此成员
              </button>
            )}
            {task && busy && (
              <button
                className="danger"
                onClick={() => void act('run.stop', { conversationId: task.conversationId, taskId: task.id })}
              >
                停止整个任务及子任务
              </button>
            )}
            {canResume && (
              <button aria-expanded={resuming} onClick={() => setResuming(!resuming)}>
                继续这个任务
              </button>
            )}
            {task && !task.parentId && !busy && (
              <button className="danger" onClick={() => onDelete(task.id)}>
                <Trash2 size={14} /> 删除任务
              </button>
            )}
          </div>
        </footer>
      )}
    </div>
  );
}
