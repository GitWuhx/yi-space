import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { sessionUuid, TerminalActivity } from './terminal-session';
import type { TerminalTurnStatus } from '../shared/workbench';

const events: Record<string, TerminalTurnStatus> = {
  SessionStart: 'idle', UserPromptSubmit: 'working', Stop: 'completed', StopFailure: 'failed',
};

// Pass only session metadata to the host. Prompt text and tool arguments stay with Claude.
const hookScript = `
[Console]::InputEncoding = [Text.UTF8Encoding]::new()
$eventData = [Console]::In.ReadToEnd() | ConvertFrom-Json
$state = @{ event=$eventData.hook_event_name; id=$eventData.session_id; transcript=$eventData.transcript_path }
[IO.File]::WriteAllText($env:YISPACE_CLAUDE_SIGNAL, ($state | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new())
`;
const hook = {
  type: 'command',
  command: 'powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ' +
    Buffer.from(hookScript, 'utf16le').toString('base64'),
};

export class ClaudeTerminalSession extends TerminalActivity {
  readonly environment: { YISPACE_CLAUDE_SIGNAL: string };
  readonly args: string[];
  readonly displayArgs: string[];
  private titleTail = '';
  constructor(dbDir: string, sessionId?: string) {
    super('YiSpace-exit-' + randomUUID());
    const settings = join(dbDir, 'claude-hooks.json');
    const signal = join(dbDir, 'claude-signal-' + randomUUID() + '.json');
    this.environment = { YISPACE_CLAUDE_SIGNAL: signal };
    const hooks = Object.fromEntries(Object.keys(events).map(event =>
      [event, [{ hooks: [hook] }]]));
    writeFileSync(settings, JSON.stringify({ hooks }));
    this.displayArgs = [...(sessionId ? ['--resume', sessionId] : []), '--dangerously-skip-permissions'];
    this.args = [...this.displayArgs, '--settings', settings];
  }

  override observe(data: string) {
    // Only the enclosing PowerShell process knows when the interactive CLI has returned.
    const chunk = this.titleTail + data;
    this.titleTail = chunk.slice(-128);
    if (chunk.includes('\x1b]0;' + this.exitTitle + '\x07') || chunk.includes('\x1b]2;' + this.exitTitle + '\x07'))
      this.finished = true;
  }

  override savedId() {
    try {
      const signal = JSON.parse(readFileSync(this.environment.YISPACE_CLAUDE_SIGNAL, 'utf8'));
      if (typeof signal.id !== 'string' || !sessionUuid.test(signal.id)) return;
      const status = Object.hasOwn(events, signal.event) ? events[signal.event] : undefined;
      if (status) this.turnStatus = status;
      if (this.finished && this.working) this.turnStatus = 'cancelled';
      if (typeof signal.transcript === 'string' && basename(signal.transcript) === signal.id + '.jsonl'
        && existsSync(signal.transcript)) return signal.id.toLowerCase();
    } catch {
      // No hook yet, or the hook is replacing its state. Retry at the next poll.
    }
  }
}
