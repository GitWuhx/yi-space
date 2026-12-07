import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { sessionUuid, TerminalActivity } from './terminal-session';

function readRow(file: string, sql: string, ...params: SQLInputValue[]) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare(sql).get(...params); }
  finally { db.close(); }
}

const stepType = { userInput: 14, errorMessage: 17 }; // Native CORTEX_STEP_TYPE values.
const stepStatus = { cancelled: 6, error: 7 };

export function antigravityAccount(profile = homedir()) {
  return join(profile, '.gemini', 'antigravity-cli');
}

export function antigravityFailure(text: string, sessionId: string | undefined, profile?: string) {
  // agy 1.5 emits provider failures as an assistant warning followed by end_turn.
  // Confirm against the native error step so ordinary assistant warnings remain messages.
  const warning = /^\n⚠ (.+)\n$/s.exec(text)?.[1]?.trim();
  if (!warning || !sessionId || !sessionUuid.test(sessionId)) return;
  try {
    const row = readRow(join(antigravityAccount(profile), 'conversations', sessionId + '.db'),
      'SELECT 1 FROM steps WHERE step_type = ? AND instr(step_payload, CAST(? AS BLOB)) > 0 LIMIT 1', stepType.errorMessage, warning);
    if (row) return warning;
  } catch { /* Some CLI versions do not provide a local trajectory. */ }
}

export class AntigravityTerminalSession extends TerminalActivity {
  readonly log: string;
  private offset = 0;
  private partial = '';
  private titleTail = '';
  private id?: string;

  constructor(stateDir: string, private account = antigravityAccount()) {
    super('YiSpace-exit-' + randomUUID());
    this.log = join(stateDir, 'agy-terminal.log');
    writeFileSync(this.log, '');
  }

  observe(data: string) {
    const text = this.titleTail + data;
    this.titleTail = text.slice(-96);
    if (text.includes('\x1b]0;' + this.exitTitle + '\x07') || text.includes('\x1b]2;' + this.exitTitle + '\x07'))
      this.finished = true;
  }

  private readConversation() {
    const fd = openSync(this.log, 'r');
    try {
      const { size } = fstatSync(fd);
      if (size < this.offset) { this.offset = 0; this.partial = ''; }
      if (size === this.offset) return;
      const chunk = Buffer.allocUnsafe(Math.min(size - this.offset, 65536));
      while (this.offset < size) {
        const count = readSync(fd, chunk, 0, Math.min(chunk.length, size - this.offset), this.offset);
        if (!count) break;
        this.offset += count;
        const lines = (this.partial + chunk.toString('latin1', 0, count)).split('\n');
        this.partial = lines.pop()!.slice(-1024);
        for (const line of lines) {
          // Only the CLI's foreground conversation manager owns this terminal. The embedded
          // server can also log updates for subagents and other conversations.
          const match = /^I[\d:.\s]+conversation_manager\.go:\d+\] (?:Streaming conversation|Forwarding user message to conversation) ([\da-f-]{36})\b/i.exec(line);
          if (match && sessionUuid.test(match[1])) this.id = match[1].toLowerCase();
          if (/^I[\d:.\s]+conversation_manager\.go:\d+\] Starting new conversation\b/.test(line))
            this.id = undefined;
        }
      }
    } finally { closeSync(fd); }
  }

  savedId() {
    try {
      this.readConversation();
      if (!this.id) return;
      const row = readRow(join(this.account, 'conversation_summaries.db'),
        'SELECT status, not_fully_idle, step_count FROM conversation_summaries WHERE conversation_id = ?', this.id);
      if (row?.status === 'CASCADE_RUN_STATUS_IDLE' && !row.not_fully_idle) {
        // agy stores CORTEX_STEP_TYPE_ERROR_MESSAGE as a completed step, even when the request failed.
        const step = row.step_count ? readRow(join(this.account, 'conversations', this.id + '.db'),
          'SELECT step_type, status FROM steps ORDER BY idx DESC LIMIT 1') : undefined;
        if (!step || step.step_type === stepType.userInput) this.turnStatus = 'idle';
        else if (step.step_type === stepType.errorMessage || step.status === stepStatus.error) this.turnStatus = 'failed';
        else if (step.status === stepStatus.cancelled) this.turnStatus = 'cancelled';
        else this.turnStatus = 'completed';
      } else if (row && (row.not_fully_idle || ['CASCADE_RUN_STATUS_BUSY', 'CASCADE_RUN_STATUS_RUNNING', 'CASCADE_RUN_STATUS_CANCELING'].includes(String(row.status)))) {
        this.turnStatus = 'working';
      }
    } catch {
      // Native storage may still be opening or migrating. The per-launch ID remains valid.
    }
    if (this.finished && this.working) this.turnStatus = 'cancelled';
    return this.id;
  }
}
