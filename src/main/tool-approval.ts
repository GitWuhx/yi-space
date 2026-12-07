import { parse } from 'acorn';
import { resolve } from 'node:path';

type CommandCall = { tool: string; args: Record<string, unknown> };
const commandTools = new Set(['exec_command', 'shell_command']);
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// Parse data only. Never evaluate code from a model, including computed keys or templates.
function literal(node: any, depth = 0): unknown {
  if (!node || depth > 24) throw new Error('Not literal data');
  if (node.type === 'Literal' && !node.regex && !node.bigint) return node.value;
  if (node.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0].value.cooked;
  if (node.type === 'ArrayExpression') return node.elements.map((n: any) => literal(n, depth + 1));
  if (node.type === 'ObjectExpression') {
    const result: Record<string, unknown> = Object.create(null);
    for (const p of node.properties) {
      if (p.type !== 'Property' || p.computed || p.method || p.shorthand || p.kind !== 'init')
        throw new Error('Not a literal property');
      const key = p.key.type === 'Identifier' ? p.key.name : p.key.value;
      if (typeof key !== 'string' || key === '__proto__' || Object.hasOwn(result, key))
        throw new Error('Ambiguous property');
      result[key] = literal(p.value, depth + 1);
    }
    return result;
  }
  throw new Error('Not literal data');
}

function commandCall(tool: string, args: unknown): CommandCall | undefined {
  if (!commandTools.has(tool) || !object(args)) return;
  if (typeof (args.cmd ?? args.command) !== 'string') return;
  return { tool, args };
}

// Only straight-line, awaited shell calls have a command identity. Arbitrary scripts retain exact matching.
export function approvalToolCalls(tool: string, args: unknown): CommandCall[] | undefined {
  if (tool !== 'exec') return object(args) ? [{ tool, args }] : undefined;
  if (tool !== 'exec' || !object(args) || typeof args.input !== 'string' || args.input.length > 128000)
    return;
  try {
    const program = parse(args.input, { ecmaVersion: 'latest', sourceType: 'module' });
    const calls: CommandCall[] = [];
    for (const statement of program.body as any[]) {
      if (statement.type === 'EmptyStatement') continue;
      if (statement.type !== 'ExpressionStatement') return;
      let expression = statement.expression;
      if (
        expression.type === 'CallExpression' &&
        !expression.optional &&
        expression.callee.type === 'Identifier' &&
        expression.callee.name === 'text' &&
        expression.arguments.length === 1
      )
        expression = expression.arguments[0];
      if (expression.type !== 'AwaitExpression') return;
      const call = expression.argument;
      if (call.type !== 'CallExpression' || call.optional || call.arguments.length !== 1) return;
      const callee = call.callee;
      if (
        callee.type !== 'MemberExpression' ||
        callee.computed ||
        callee.optional ||
        callee.object.type !== 'Identifier' ||
        callee.object.name !== 'tools' ||
        callee.property.type !== 'Identifier'
      )
        return;
      const values = literal(call.arguments[0]);
      if (!object(values)) return;
      calls.push({ tool: callee.property.name, args: values });
    }
    return calls.length ? calls : undefined;
  } catch {
    return;
  }
}

export function applicationCall(tool: string, args: unknown) {
  if (tool === 'exec' && object(args) && Object.keys(args).some((k) => k !== 'input')) return;
  const calls = approvalToolCalls(tool, args);
  return calls?.length === 1 && calls[0].tool === 'yibot_action' ? calls[0] : undefined;
}
export function approvalCommands(tool: string, args: unknown): CommandCall[] | undefined {
  const calls = approvalToolCalls(tool, args);
  return calls?.every((c) => commandCall(c.tool, c.args)) ? calls : undefined;
}

export function normalizedCommandArguments(
  tool: string,
  args: unknown,
  workspace: string,
): unknown | undefined {
  const calls = approvalCommands(tool, args);
  if (!calls) return;
  const normalized = calls.map((call) => {
    const values = { ...call.args };
    // These control how much/when output is returned, not what executes. All other options remain exact.
    for (const key of ['max_output_tokens', 'yield_time_ms']) {
      if (typeof values[key] === 'number' && Number.isFinite(values[key]) && values[key] >= 0)
        delete values[key];
    }
    if (values.workdir === undefined || typeof values.workdir === 'string')
      values.workdir = resolve(workspace, String(values.workdir ?? ''));
    return { tool: call.tool, arguments: values };
  });
  if (tool === 'exec') {
    const { input, ...other } = args as Record<string, unknown>;
    if (Object.keys(other).length) return { otherArguments: other, commands: normalized };
  }
  return normalized;
}

export function approvalDisplay(payload: Record<string, unknown>) {
  const tool = String(payload.tool ?? '');
  const calls = approvalCommands(tool, payload.arguments);
  const command =
    calls?.map((c) => String(c.args.cmd ?? c.args.command)).join('\n\n') || String(payload.command ?? '');
  const script =
    !calls && tool === 'exec' && object(payload.arguments) && typeof payload.arguments.input === 'string'
      ? payload.arguments.input
      : '';
  return {
    command,
    script,
    label: (command || script || String(payload.reason || tool)).slice(0, 4000),
    rememberRule: calls
      ? '只记住这些命令及其目录、权限参数；输出长度、返回等待时间和外层代码排版变化不会重复审批。换命令仍需确认。'
      : script
        ? '此调用包含脚本，按完整脚本记住权限；脚本改变时需重新审批。不会放行所有 exec 调用。'
        : '只记住此操作及其完整参数；更换操作、文件内容或权限范围时需重新审批。',
  };
}
