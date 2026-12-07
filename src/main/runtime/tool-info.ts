import type { ThreadItem } from './protocol/v2/ThreadItem';
import type { ToolInfo } from '../../shared/tool-info';
import { isAbsolute, relative } from 'node:path';

export function toolInfo(item: ThreadItem, workspace?: string): ToolInfo | undefined {
  if (item.type === 'commandExecution')
    return { kind: 'command', command: item.command, cwd: item.cwd, exitCode: item.exitCode };
  if (item.type !== 'fileChange') return;
  return {
    kind: 'files',
    files: item.changes.map((change) => {
      const path = workspace && isAbsolute(change.path) ? relative(workspace, change.path) : change.path;
      const visiblePath = path.startsWith('..') || isAbsolute(path) ? change.path : path;
      const lines = change.diff.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
      const unified = lines.some(
        (line) => line.startsWith('@@') || line.startsWith('--- ') || line.startsWith('+++ '),
      );
      const count = change.diff ? lines.length : 0;
      const raw = !unified && !lines.some((line) => /^[+-]/.test(line));
      return {
        path:
          change.kind.type === 'update' && change.kind.move_path
            ? `${change.path} → ${change.kind.move_path}`
            : visiblePath,
        operation: change.kind.type,
        added:
          raw && change.kind.type === 'add'
            ? count
            : lines.filter((line) => line.startsWith('+') && !line.startsWith('+++ ')).length,
        removed:
          raw && change.kind.type === 'delete'
            ? count
            : lines.filter((line) => line.startsWith('-') && !line.startsWith('--- ')).length,
      };
    }),
  };
}

export function fileChangeDetail(item: Extract<ThreadItem, { type: 'fileChange' }>) {
  return item.changes
    .map(
      (change) =>
        `${{ add: '新增', delete: '删除', update: '编辑' }[change.kind.type]} ${change.path}\n${change.diff}`,
    )
    .join('\n\n');
}
