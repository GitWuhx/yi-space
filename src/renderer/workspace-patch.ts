import type { AcpFileEdit } from '../shared/workbench';

export interface PatchLine {
  text: string;
  number: number;
}
export interface PatchRow {
  kind: 'heading' | 'hunk' | 'note' | 'context' | 'edit';
  label?: string;
  left?: PatchLine;
  right?: PatchLine;
}

function lines(text: string) {
  const values = text.split(/\r?\n/);
  if (values.at(-1) === '') values.pop();
  return values;
}

// ACP can supply several independent before/after excerpts for the same file.
export function editPatch(edits: AcpFileEdit[]) {
  return edits
    .map((edit) => {
      if (edit.patch !== undefined) return edit.patch;
      const before = lines(edit.oldText ?? '');
      const after = lines(edit.newText ?? '');
      let start = 0,
        end = 0;
      while (start < before.length && start < after.length && before[start] === after[start]) start++;
      while (
        end < before.length - start &&
        end < after.length - start &&
        before[before.length - 1 - end] === after[after.length - 1 - end]
      )
        end++;
      const a = before.slice(start, before.length - end),
        b = after.slice(start, after.length - end);
      const patch = before.slice(0, start).map((line) => ' ' + line);
      // Keep common lines within a changed excerpt aligned. Bound the alignment table for large replacements.
      if (a.length && b.length && a.length * b.length <= 250000) {
        const width = b.length + 1,
          match = new Uint32Array((a.length + 1) * width);
        for (let i = a.length - 1; i >= 0; i--)
          for (let j = b.length - 1; j >= 0; j--)
            match[i * width + j] =
              a[i] === b[j]
                ? 1 + match[(i + 1) * width + j + 1]
                : Math.max(match[(i + 1) * width + j], match[i * width + j + 1]);
        let i = 0,
          j = 0;
        while (i < a.length || j < b.length) {
          if (i < a.length && j < b.length && a[i] === b[j]) {
            patch.push(' ' + a[i++]);
            j++;
          } else if (
            i < a.length &&
            (j === b.length || match[(i + 1) * width + j] >= match[i * width + j + 1])
          )
            patch.push('-' + a[i++]);
          else patch.push('+' + b[j++]);
        }
      } else {
        for (const line of a) patch.push('-' + line);
        for (const line of b) patch.push('+' + line);
      }
      for (const line of before.slice(before.length - end)) patch.push(' ' + line);
      // The adapter's excerpts do not carry absolute source line numbers.
      return ['@@ 修改片段 @@', ...patch].join('\n');
    })
    .join('\n');
}

export function parsePatch(text: string) {
  const rows: PatchRow[] = [];
  let oldNo = 0,
    newNo = 0,
    inHunk = false;
  let dels: PatchLine[] = [],
    adds: PatchLine[] = [];
  let removed = 0,
    added = 0;
  function flush() {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++)
      rows.push({ kind: 'edit', left: dels[i], right: adds[i] });
    removed += dels.length;
    added += adds.length;
    dels = [];
    adds = [];
  }
  const input = text.startsWith('未跟踪文件\n\n')
    ? ['@@ -0,0 +1 @@', ...lines(text.slice('未跟踪文件\n\n'.length)).map((line) => '+' + line)]
    : lines(text);
  for (const line of input) {
    if (line.startsWith('diff --')) {
      flush();
      inHunk = false;
      rows.push({ kind: 'heading', label: line });
    } else if (line.startsWith('@@')) {
      flush();
      const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      inHunk = !!range || line === '@@ 修改片段 @@';
      oldNo = range ? Number(range[1]) : 1;
      newNo = range ? Number(range[2]) : 1;
      rows.push({ kind: 'hunk', label: line });
    } else if (inHunk && line.startsWith('-')) {
      if (adds.length) flush();
      dels.push({ text: line.slice(1), number: oldNo++ });
    } else if (inHunk && line.startsWith('+')) {
      adds.push({ text: line.slice(1), number: newNo++ });
    } else if (inHunk && line.startsWith(' ')) {
      flush();
      rows.push({
        kind: 'context',
        left: { text: line.slice(1), number: oldNo++ },
        right: { text: line.slice(1), number: newNo++ },
      });
    } else {
      if (line.startsWith('\\ No newline')) continue;
      flush();
      rows.push({ kind: 'note', label: line });
    }
  }
  flush();
  return { rows, added, removed };
}
