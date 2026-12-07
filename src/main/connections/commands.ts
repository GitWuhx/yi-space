import type { AppState, Interaction } from '../../shared/types';
import { liveStatuses } from '../../shared/types';
import { userName } from '../../shared/conversation';
import type { Scheduler } from '../scheduler';
import { systemMessage, type Store } from '../store';

export type ConnectionCommand =
  | { kind: 'answer'; interactionId: string; text: string }
  // Legacy commands are retained only for safely retiring persisted activities.
  | { kind: 'reply'; interactionId: string; text: string }
  // Kept only to safely retire commands already persisted by older versions.
  | { kind: 'approve' | 'reject'; interactionId: string }
  | { kind: 'stop' }
  | { kind: 'help'; text: string };
export const questionNumber = (i: Interaction) => i.id.replace(/-/g, '').slice(0, 8);
export function pendingQuestions(s: Readonly<AppState>, conversationId: string) {
  return s.interactions.filter(
    (i) =>
      i.kind === 'questions' &&
      i.state === 'pending' &&
      s.runs.some(
        (r) =>
          r.id === i.runId &&
          r.conversationId === conversationId &&
          liveStatuses.includes(r.status) &&
          r.status !== 'stopping',
      ),
  );
}
export function bindConnectionCommand(
  s: Readonly<AppState>,
  conversationId: string,
  text: string,
): ConnectionCommand | undefined {
  text = text.trim();
  if (text.toLowerCase() === '/stop') return { kind: 'stop' };
  if (!text || text.startsWith('/')) return;
  const pending = pendingQuestions(s, conversationId);
  if (!pending.length) return;
  if (pending.length > 1)
    return {
      kind: 'help',
      text: '当前有多条待回答问题，请在 YiSpace 桌面端逐项回复。发送 /stop 可立即停止。',
    };
  return { kind: 'answer', interactionId: pending[0].id, text };
}
export async function executeConnectionCommand(
  store: Store,
  scheduler: Pick<Scheduler, 'respond' | 'stop'>,
  conversationId: string,
  command: ConnectionCommand,
) {
  if (command.kind === 'help') return command.text;
  if (command.kind === 'stop') {
    await scheduler.stop(conversationId);
    store.mutate((s) => systemMessage(s, conversationId, '用户通过微信 /stop，请求停止本会话全部执行。'));
    return '已请求停止本会话全部执行，并暂停待处理投递。已完成的操作不会撤销。';
  }
  if (command.kind !== 'answer') return '旧指令已取消，未执行。发送 /stop 可立即停止。';
  const interaction = pendingQuestions(store.state, conversationId).find(
    (i) => i.id === command.interactionId,
  );
  if (!interaction) return '该问题已处理或执行已停止，本指令没有回复其他问题。';
  const questions = (interaction.payload.questions ?? []) as { isSecret?: boolean }[];
  if (
    questions.some((q) => q.isSecret) ||
    (interaction.method !== 'item/tool/call' && questions.length !== 1)
  )
    return '该问题需要逐项或私密填写，请在 YiSpace 桌面端回复。';
  scheduler.respond(interaction.id, { text: command.text });
  return '已提交回复：' + questionNumber(interaction) + ' · ' + interaction.title.slice(0, 200);
}
export function questionNotification(
  s: Readonly<AppState>,
  conversationId: string,
  interaction: Interaction,
  sender: string,
) {
  const conversation = s.conversations.find((c) => c.id === conversationId)!;
  const questions = (interaction.payload.questions ?? []) as { question?: string; isSecret?: boolean }[];
  const detail = [...new Set([interaction.title, ...questions.map((q) => q.question).filter(Boolean)])]
    .join('\n')
    .slice(0, 10000);
  const help =
    questions.some((q) => q.isSecret) || (interaction.method !== 'item/tool/call' && questions.length !== 1)
      ? '请在 YiSpace「' + conversation.name + '」逐项回复。'
      : pendingQuestions(s, conversationId).length > 1
        ? '当前有多条问题，请在 YiSpace 桌面端逐项回复。'
        : '直接发送文字即可回答这个问题。';
  return (
    '@' +
    userName(conversation, s.settings.userProfile) +
    ' · ' +
    sender +
    '正在等待你的回答\n' +
    detail +
    '\n\n' +
    help +
    '\n/stop 可立即停止执行。'
  );
}
