import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';

// Explorer copies a native file-drop list; it is not ordinary text or a browser FileList.
export async function clipboardFiles(): Promise<string[]> {
  if (process.platform !== 'win32') return [];
  const script =
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Windows.Forms; $files = @([System.Windows.Forms.Clipboard]::GetFileDropList()); ConvertTo-Json -InputObject $files -Compress';
  const { stdout } = await promisify(execFile)(
    join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-WindowStyle',
      'Hidden',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    { windowsHide: true, timeout: 5000, encoding: 'utf8', maxBuffer: 1024 * 1024 },
  );
  const paths = JSON.parse(stdout.trim() || '[]');
  return Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [];
}
