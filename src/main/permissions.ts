import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { AppState, CommandPattern } from '../shared/types';
import { approvalCommands, approvalDisplay, normalizedCommandArguments } from './tool-approval';

const stable = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
export function commandPatternCandidate(method: string, payload: Record<string, unknown>, workspace: string) {
  let command: string, context: unknown;
  if (method === 'yibot/tool/requestApproval') {
    const normalized = normalizedCommandArguments(String(payload.tool), payload.arguments, workspace);
    if (!Array.isArray(normalized) || normalized.length !== 1) return;
    const call = normalized[0];
    const { cmd, command: alternate, ...options } = call.arguments;
    command = String(cmd ?? alternate);
    context = [method, call.tool, options];
  } else if (method === 'item/commandExecution/requestApproval' && typeof payload.command === 'string') {
    command = payload.command;
    context = [
      method,
      payload.cwd ?? workspace,
      payload.additionalPermissions,
      payload.networkApprovalContext,
      payload.kind,
      payload.environmentId,
    ];
  } else return;
  return {
    command,
    workspace,
    contextKey: createHash('sha256')
      .update(stable([workspace.toLowerCase(), context]))
      .digest('hex'),
  };
}
// Wildcards replace plain argument/path text, never shell syntax, quoting, expansion or a new command.
export function commandPatternMatches(pattern: string, command: string) {
  const ordinary = (c: string) => !/[\r\n;&|<>`$(){}'"]/.test(c);
  const p = [...pattern],
    value = [...command];
  let i = 0,
    j = 0,
    star = -1,
    consumed = 0;
  while (j < value.length) {
    if (p[i] === '*') {
      star = i++;
      consumed = j;
    } else if (p[i] === value[j] || (p[i] === '?' && ordinary(value[j]))) {
      i++;
      j++;
    } else if (star >= 0 && consumed < value.length && ordinary(value[consumed])) {
      j = ++consumed;
      i = star + 1;
    } else return false;
  }
  while (p[i] === '*') i++;
  return i === p.length;
}
export function createCommandPattern(
  method: string,
  payload: Record<string, unknown>,
  workspace: string,
  pattern: string,
): CommandPattern {
  const candidate = commandPatternCandidate(method, payload, workspace);
  if (!candidate || !pattern.trim() || pattern.length > 8000) throw new Error('此调用不支持命令通配规则');
  if (!commandPatternMatches(pattern, candidate.command))
    throw new Error('规则必须匹配当前完整命令；通配符不能覆盖引号、换行、命令连接符或表达式');
  return { pattern, contextKey: candidate.contextKey, workspace };
}
export function matchesCommandPattern(
  grant: CommandPattern,
  method: string,
  payload: Record<string, unknown>,
  workspace: string,
) {
  const candidate = commandPatternCandidate(method, payload, workspace);
  return (
    !!candidate &&
    candidate.contextKey === grant.contextKey &&
    commandPatternMatches(grant.pattern, candidate.command)
  );
}
export function commandGrantKey(
  method: string,
  payload: Record<string, unknown>,
  workspace: string,
): string | undefined {
  if (method === 'yibot/tool/requestApproval') {
    if (typeof payload.tool !== 'string' || !payload.tool || payload.arguments === undefined) return;
    const commands = normalizedCommandArguments(payload.tool, payload.arguments, workspace);
    if (commands !== undefined)
      return (
        'command-v3:' +
        createHash('sha256')
          .update(stable([method, workspace.toLowerCase(), commands]))
          .digest('hex')
      );
    return createHash('sha256')
      .update(stable([method, payload.tool, workspace, payload.arguments]))
      .digest('hex');
  }
  if (method === 'item/fileChange/requestApproval') {
    if (!Array.isArray(payload.changes) || !payload.changes.length) return;
    return createHash('sha256')
      .update(stable([method, workspace, payload.changes, payload.grantRoot ?? null]))
      .digest('hex');
  }
  if (method === 'item/permissions/requestApproval') {
    if (!payload.permissions || typeof payload.permissions !== 'object') return;
    return createHash('sha256')
      .update(
        stable([
          method,
          workspace,
          payload.cwd ?? workspace,
          payload.environmentId ?? null,
          payload.permissions,
        ]),
      )
      .digest('hex');
  }
  if (method !== 'item/commandExecution/requestApproval' || typeof payload.command !== 'string') return;
  // Native escalation is a distinct grant, including the exact permissions requested.
  return createHash('sha256')
    .update(
      stable([
        method,
        workspace,
        payload.command,
        payload.cwd,
        payload.additionalPermissions,
        payload.networkApprovalContext,
        payload.commandActions,
        ...(payload.kind && payload.kind !== 'command' ? [payload.kind] : []),
        ...(payload.environmentId ? [payload.environmentId] : []),
      ]),
    )
    .digest('hex');
}
// Reuse the original approved payload, never infer grants from a displayed label or tool name.
export function refreshRememberedGrants(state: AppState) {
  const runs = new Map(state.runs.map((r) => [r.id, r]));
  for (const c of state.conversations) {
    for (const grant of c.commandGrants ?? []) {
      if (grant.commandPattern) continue;
      const request = state.interactions.find((i) => {
        const run = runs.get(i.runId);
        return (
          i.kind === 'permission' &&
          i.state === 'answered' &&
          i.payload.grantKey === grant.key &&
          run?.conversationId === c.id &&
          run.agentId === grant.agentId
        );
      });
      if (!request) continue;
      const key = commandGrantKey(request.method, request.payload, runs.get(request.runId)!.workspace);
      if (key) grant.key = key;
      grant.tool = typeof request.payload.tool === 'string' ? request.payload.tool : request.method;
      grant.label = approvalDisplay(request.payload).label || grant.label;
    }
    if (c.commandGrants)
      c.commandGrants = c.commandGrants.filter(
        (g, index, all) => all.findIndex((x) => x.agentId === g.agentId && x.key === g.key) === index,
      );
  }
}
export function isReadOnlyTool(tool: string, args: unknown, workspace: string): boolean {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  const a = args as Record<string, unknown>;
  if (tool === 'exec') {
    if (Object.keys(a).some((key) => key !== 'input')) return false;
    const commands = approvalCommands(tool, args);
    return !!commands?.every((call) => isReadOnlyTool(call.tool, call.args, workspace));
  }
  if (tool === 'yibot_action')
    return [
      'ask_user',
      'request_plan_approval',
      'update_plan',
      'report_result',
      'mention',
      'pat_user',
      'propose_memory',
    ].includes(String(a.action));
  if (['view_image', 'read_file', 'list_dir', 'list_directory'].includes(tool)) return true;
  if (!['exec_command', 'shell_command'].includes(tool)) return false;
  if (a.sandbox_permissions || a.prefix_rule || a.tty || a.login !== false) return false;
  if (a.workdir && resolve(String(a.workdir)).toLowerCase() !== resolve(workspace).toLowerCase())
    return false;
  if (a.shell && !/^(powershell(?:\.exe)?|pwsh(?:\.exe)?)$/i.test(String(a.shell))) return false;
  const command = String(a.cmd ?? a.command ?? '').trim();
  // Deliberately small literal grammar: no expressions, pipelines, redirection, profiles or arbitrary flags.
  if (/[\r\n;&|><`$(){}\[\]*?]/.test(command)) return false;
  if (/^(pwd|Get-Location|Get-Date)$/i.test(command)) return true;
  if (/^Get-ChildItem(?:\s+-(?:Force|Name|File|Directory))?$/i.test(command)) return true;
  return /^Get-(?:Content|Item|ChildItem)\s+-LiteralPath\s+'[^']+'(?:\s+-TotalCount\s+\d{1,4})?$/i.test(
    command,
  );
}
