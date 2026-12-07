import {
  ArrowRight,
  CheckCircle2,
  ListChecks,
  Users,
  CircleHelp,
  MessageSquare,
  LoaderCircle,
} from 'lucide-react';
import type { TaskAction } from '../shared/types';

export function TaskActionHeader({ action, status }: { action: TaskAction; status?: string }) {
  const labels: Record<string, string> = {
    handoff: (action.targets?.length ?? 0) > 1 ? '下发任务' : '移交任务',
    report_result: '提交任务结果',
    create_task: '安排任务',
    update_plan: '更新任务计划',
    confirm_goal: '登记任务目标',
    request_plan_approval: '安排执行计划',
    ask_user: '请求用户回复',
    mention: '通知成员',
    propose_memory: '保存会话记忆',
    pat_user: '提醒用户',
  };
  const Icon =
    action.action === 'report_result'
      ? CheckCircle2
      : action.action === 'handoff'
        ? (action.targets?.length ?? 0) > 1
          ? Users
          : ArrowRight
        : action.action.includes('plan')
          ? ListChecks
          : action.action === 'mention'
            ? MessageSquare
            : CircleHelp;
  return (
    <div className={`task-action-heading ${status === 'failed' ? 'failed' : ''}`}>
      {status === 'started' ? <LoaderCircle size={17} className="spin" /> : <Icon size={17} />}
      <strong>{labels[action.action] ?? '任务操作'}</strong>
      {action.executionMode && (
        <span className="task-action-mode">{action.executionMode === 'serial' ? '串行' : '并行'}</span>
      )}
      {status && (
        <small>{status === 'started' ? '进行中' : status === 'failed' ? '未执行成功' : '已处理'}</small>
      )}
    </div>
  );
}

export function TaskActionCard({
  action,
  status,
  detail,
}: {
  action: TaskAction;
  status?: string;
  detail?: string;
}) {
  return (
    <section className="task-action-card">
      <TaskActionHeader action={action} status={status} />
      <p>{action.text}</p>
      {detail && (
        <details>
          <summary>调用详情</summary>
          <pre>{detail}</pre>
        </details>
      )}
    </section>
  );
}
