import { toolLabel } from '../shared/tool-info';
import { TaskActionCard } from './task-action';
import { ToolOutput } from './tool-output';
import { Brain, CircleAlert, LoaderCircle, Terminal } from 'lucide-react';
import { MessageMarkdown as Markdown } from './message-markdown';
import remarkGfm from 'remark-gfm';
import type { Agent, Run, Trace } from '../shared/types';
import { liveStatuses } from '../shared/types';
import { Avatar } from './ui';
import type { OpenAgentCard } from './agent-card';
import { CopyButton, CopyableCode } from './copy-button';

export function AnimatedDots() {
  return (
    <span className="animated-dots" aria-hidden="true">
      <span>.</span>
      <span>.</span>
      <span>.</span>
    </span>
  );
}

export function RunActivity({
  run,
  agent,
  showAgentCard,
}: {
  run: Run;
  agent?: Agent;
  showAgentCard: OpenAgentCard;
}) {
  const waiting = run.status === 'waiting_user';
  const label = waiting
    ? '等待你回复'
    : run.status === 'stopping'
      ? '正在停止'
      : run.status === 'working'
        ? '正在调用工具'
        : run.status === 'streaming'
          ? '正在输出'
          : run.status === 'queued'
            ? '正在排队'
            : '正在思考';
  return (
    <div className="message run-activity" data-run-id={run.id}>
      <button
        className="avatar-button"
        aria-label={`${agent?.name ?? 'AI'}头像`}
        onClick={(e) => showAgentCard(run.agentId, e.currentTarget)}
      >
        <Avatar value={agent?.avatar} />
      </button>
      <div className="message-body">
        <small className="sender-name">{agent?.name ?? 'AI'}</small>
        <div className="run-activity-label" role="status">
          {waiting ? <CircleAlert size={16} /> : <LoaderCircle size={16} className="spin" />}
          <span>
            {label}
            {!waiting && <AnimatedDots />}
          </span>
        </div>
      </div>
    </div>
  );
}

const toolNames: Record<string, string> = {
  commandExecution: '运行命令',
  fileChange: '修改文件',
  mcpToolCall: '调用工具',
  dynamicToolCall: '调用工具',
  collabAgentToolCall: '协作调用',
  webSearch: '搜索',
  imageView: '查看图片',
  functionCallOutput: '工具结果',
  contextCompaction: '整理上下文',
  plan: '计划',
};
export function ChatTrace({
  trace,
  summaries,
  run,
  agent,
  showAgentCard,
}: {
  trace: Trace;
  summaries?: Trace[];
  run: Run;
  agent?: Agent;
  showAgentCard: OpenAgentCard;
}) {
  const reasoning = !!summaries;
  const active = summaries
    ? run.status === 'thinking' && summaries.some((summary) => summary.status === 'started')
    : liveStatuses.includes(run.status) && trace.status === 'started';
  const status =
    trace.status === 'failed' ? '失败' : trace.status === 'completed' ? '完成' : active ? '进行中' : '已结束';
  return (
    <div
      className={`message trace-message ${reasoning ? 'reasoning-message' : 'tool-message'}`}
      data-trace-id={trace.id}
      data-timeline-row
    >
      <button
        className="avatar-button"
        aria-label={`${agent?.name ?? 'AI'}头像`}
        onClick={(e) => showAgentCard(run.agentId, e.currentTarget)}
      >
        <Avatar value={agent?.avatar} />
      </button>
      <div className="message-body">
        <small className="sender-name">{agent?.name ?? 'AI'}</small>
        {trace.taskAction ? (
          <TaskActionCard action={trace.taskAction} status={trace.status} detail={trace.detail} />
        ) : summaries ? (
          <section className="reasoning-content">
            <div className="trace-caption">
              <Brain size={15} />
              <span>思考摘要</span>
              {active && <AnimatedDots />}
              <CopyButton
                value={summaries.map((summary) => summary.detail).join('\n')}
                label="复制思考摘要"
              />
            </div>
            {summaries.map((summary) => (
              <div className="reasoning-row" key={summary.id}>
                <Markdown
                  remarkPlugins={[remarkGfm]}
                  components={{ img: () => <span>[图片]</span>, pre: CopyableCode }}
                >
                  {summary.detail}
                </Markdown>
              </div>
            ))}
          </section>
        ) : (
          <details className={`chat-tool ${trace.status ?? ''}`} open={!trace.imported}>
            <summary>
              {active ? <LoaderCircle size={15} className="spin" /> : <Terminal size={15} />}
              <span title={toolLabel(trace.toolInfo, trace.status)}>
                {toolLabel(trace.toolInfo, trace.status) ?? toolNames[trace.title] ?? trace.title}
              </span>
              <small>{status}</small>
              <CopyButton value={trace.detail} label="复制工具输出" />
            </summary>
            <ToolOutput text={trace.detail} active={active} />
          </details>
        )}
      </div>
    </div>
  );
}
