import type { TerminalRecord } from './workbench';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const subcommands = new Set([
  'exec',
  'e',
  'review',
  'login',
  'logout',
  'mcp',
  'mcp-server',
  'app-server',
  'app',
  'completion',
  'sandbox',
  'debug',
  'apply',
  'a',
  'resume',
  'fork',
  'cloud',
  'features',
  'help',
]);
const valueOptions = new Set([
  '--model',
  '-m',
  '--profile',
  '-p',
  '--config',
  '-c',
  '--sandbox',
  '-s',
  '--ask-for-approval',
  '-a',
  '--image',
  '-i',
  '--add-dir',
  '--enable',
  '--disable',
]);

/** Split argument text without evaluating PowerShell, preserving Windows path backslashes. */
function splitArguments(text: string) {
  if (text.length > 8000 || /[\r\n\0]/.test(text)) throw new Error('运行参数仅支持单行，最多 8000 个字符');
  const args: string[] = [];
  let value = '';
  let quote = '';
  let started = false;
  for (let i = 0; i < text.length; i++) {
    const character = text[i];
    if (quote) {
      if (character === quote) {
        if (text[i + 1] === quote) {
          value += quote;
          i++;
        } else quote = '';
      } else value += character;
    } else if (character === '"' || character === "'") {
      quote = character;
      started = true;
    } else if (/\s/.test(character)) {
      if (started) {
        args.push(value);
        value = '';
        started = false;
      }
    } else {
      if (/[;&|<>`]/.test(character) || (character === '$' && text[i + 1] === '('))
        throw new Error('这里只能追加运行参数，不能填写 PowerShell 命令');
      value += character;
      started = true;
    }
  }
  if (quote) throw new Error('运行参数的引号未闭合');
  if (started) args.push(value);
  return args;
}

export function parseTerminalArguments(text: string) {
  const args = splitArguments(text.trim());
  for (let i = 0; i < args.length; i++) {
    const argument = args[i];
    if (i === 0 && !argument.startsWith('-')) throw new Error('只需填写参数，例如 --model gpt-6.2-sol');
    if (subcommands.has(argument) || argument === '--')
      throw new Error('启动和恢复命令由系统生成，请只追加参数');
    if (/^(?:--cd(?:=|$)|-C|--last(?:=|$)|--all(?:=|$))/.test(argument))
      throw new Error('工作区和恢复会话由系统管理，请在对应字段中修改');
    const config =
      argument === '-c' || argument === '--config'
        ? args[i + 1]
        : argument.startsWith('--config=')
          ? argument.slice(9)
          : argument.startsWith('-c') && argument.length > 2
            ? argument.slice(2)
            : undefined;
    if (config && /^\s*["']?(?:sqlite_home|cwd)["']?\s*=/.test(config))
      throw new Error('会话记录目录和工作区由系统管理');
    if (valueOptions.has(argument)) {
      if (args[i + 1] === undefined || args[i + 1].startsWith('-'))
        throw new Error(`参数 ${argument} 缺少值`);
      i++;
    }
  }
  return args;
}

export function terminalResumeArguments(record?: Pick<TerminalRecord, 'sessionId' | 'resumePicker'> | null) {
  if (record?.sessionId) return ['resume', record.sessionId];
  return record?.resumePicker ? ['resume', '--all'] : [];
}

export function terminalLaunchArguments(record: Pick<TerminalRecord, 'sessionId' | 'resumePicker'>) {
  return [...terminalResumeArguments(record), '--yolo', '--no-daemon'];
}

/** Retain only recognizable Codex options from the old unrestricted command field. */
export function migrateTerminalCommand(record: TerminalRecord) {
  if (record.extraArgs !== undefined) return;
  record.extraArgs = '';
  if (!record.startupCommand?.trim()) return;
  try {
    const args = splitArguments(record.startupCommand.trim().replace(/^&\s+/, ''));
    const executable = args.shift()?.split(/[\\/]/).at(-1);
    if (!executable || !/^codex(?:\.(?:exe|cmd|ps1))?$/i.test(executable)) throw new Error('Legacy command');
    let sessionId: string | undefined;
    if (args[0] === 'resume') {
      args.shift();
      if (args[0] && UUID.test(args[0])) sessionId = args.shift();
      else if (!record.sessionId) throw new Error('Missing resume session');
    }
    const extraArgs = args
      .map((value) => (/^[\w./:=@,+\\-]+$/.test(value) ? value : `'${value.replaceAll("'", "''")}'`))
      .join(' ');
    parseTerminalArguments(extraArgs);
    record.extraArgs = extraArgs;
    record.sessionId ||= sessionId;
    delete record.startupCommand;
  } catch {
    // Keep the old value for recovery, but never execute it as a shell command again.
    record.legacyCommandNeedsReview = true;
  }
}
