export interface ToolInfo {
  kind: 'command' | 'files';
  command?: string;
  cwd?: string;
  exitCode?: number | null;
  files?: { path: string; operation: 'add' | 'delete' | 'update'; added: number; removed: number }[];
}

export function displayCommand(command: string) {
  // Remove only a recognizable shell launcher for the label, retaining the actual command.
  const match = /^\s*(?:"[^"\n]*(?:powershell|pwsh|cmd|bash|sh)(?:\.exe)?"|\S*(?:powershell|pwsh|cmd|bash|sh)(?:\.exe)?)\s+(?:(?:-NoProfile|-NonInteractive|-NoLogo)\s+)*(?:-Command|-lc|-c|\/c)\s+([\s\S]+)$/i.exec(command);
  if (!match) return command;
  const body = match[1];
  return body.length >= 2 && ((body.startsWith('"') && body.endsWith('"')) || (body.startsWith("'") && body.endsWith("'"))) ? body.slice(1, -1) : body;
}

export function toolLabel(info: ToolInfo | undefined, status?: string): string | undefined {
  if (!info) return;
  if (info.kind === 'command') {
    const state =
      status === 'started'
        ? '正在运行'
        : status === 'failed'
          ? `退出（状态 ${info.exitCode ?? '失败'}）`
          : '已运行';
    return `${state} ${displayCommand(info.command ?? '')}`;
  }
  const files = info.files ?? [];
  const action =
    status === 'started'
      ? '正在编辑'
      : status === 'failed'
        ? '编辑失败'
        : files.length === 1
          ? { add: '已新增', delete: '已删除', update: '已编辑' }[files[0].operation]
          : '已编辑';
  const target = files.length === 1 ? files[0].path : `${files.length} 个文件`;
  const added = files.reduce((n, f) => n + f.added, 0),
    removed = files.reduce((n, f) => n + f.removed, 0);
  return `${action} ${target} (+${added} -${removed})`;
}
