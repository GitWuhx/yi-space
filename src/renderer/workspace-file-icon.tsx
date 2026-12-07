import {
  Braces,
  FileCode2,
  FileText,
  FileImage,
  Folder,
  FolderOpen,
  FolderCode,
  FolderGit2,
  FolderCog,
  FolderArchive,
  FileArchive,
  FileSpreadsheet,
  FileTerminal,
  File,
  Settings2,
  Palette,
  Film,
  FlaskConical,
} from 'lucide-react';
import type { TreeEntry } from '../shared/workbench';

export function WorkspaceFileIcon({ entry, open }: { entry: TreeEntry; open: boolean }) {
  const name = entry.name.toLowerCase();
  const ext = name.split('.').at(-1) ?? '';
  const types = entry.directory
    ? ([
        [/^(src|lib|components|app|packages)$/, FolderCode, 'code'],
        [/^\.git$/, FolderGit2, 'config'],
        [/^(\.github|\.vscode|config|scripts)$/, FolderCog, 'config'],
        [/^(dist|out|build|node_modules)$/, FolderArchive, 'archive'],
        [/^(test|tests|__tests__)$/, FlaskConical, 'test'],
      ] as const)
    : ([
        [/^(ts|tsx|js|jsx|rs|cs|py|vue|go|html|cpp|java)$/, FileCode2, 'code'],
        [/^(json|jsonl|toml|ya?ml|xml)$/, Braces, 'config'],
        [/^(png|jpg|jpeg|svg|webp|gif|ico|bmp)$/, FileImage, 'media'],
        [/^(md|txt|pdf|docx?)$/, FileText, 'doc'],
        [/^(css|scss|less)$/, Palette, 'media'],
        [/^(zip|gz|tar|rar|7z)$/, FileArchive, 'archive'],
        [/^(cmd|sh|ps1|bat)$/, FileTerminal, 'test'],
        [/^(xlsx?|csv)$/, FileSpreadsheet, 'test'],
        [/^(mp4|mov|wav|mp3)$/, Film, 'media'],
      ] as const);
  const match = types.find(([regex]) => regex.test(entry.directory ? name : ext));
  const Icon =
    match?.[1] ?? (entry.directory ? (open ? FolderOpen : Folder) : name.startsWith('.') ? Settings2 : File);
  return (
    <Icon size={15} className={'file-icon ' + (match?.[2] ?? (entry.directory ? 'directory' : 'plain'))} />
  );
}
