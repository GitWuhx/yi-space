import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TerminalTurnStatus } from '../shared/workbench';

export const sessionUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export abstract class TerminalActivity {
  prefix?: string;
  turnStatus: TerminalTurnStatus = 'idle';
  finished = false;

  get working() {
    return this.turnStatus === 'working' || this.turnStatus === 'blocked';
  }

  constructor(readonly exitTitle: string) {}

  abstract observe(data: string): void;
  abstract savedId(dbDir: string, knownId?: string): string | undefined;
}

/** Codex reports the active thread in its OSC window title, including after /new and /resume. */
export class TerminalSession extends TerminalActivity {
  exitId?: string;
  private tail = '';

  observe(data: string) {
    if (this.finished) return;
    const previous = this.tail.length;
    const text = this.tail + data;
    this.tail = text.slice(-2048);
    for (const match of text.matchAll(/\x1b\](0|2|7501);([^\x07\x1b]{0,256})(?:\x07|\x1b\\)/g)) {
      if (match.index + match[0].length <= previous) continue;
      const value = match[2];
      if (match[1] === '7501') {
        const state = /^state=(working|blocked|done|idle):app=codex(?:$|:)/.exec(value)?.[1];
        if (state === 'working' || state === 'blocked') this.turnStatus = state;
        else if (state === 'done' || (state === 'idle' && this.working)) this.turnStatus = 'completed';
      } else if (value === this.exitTitle) {
        this.finished = true;
        if (this.working) this.turnStatus = 'cancelled';
        // Older CLIs only report the ID on exit. Only read the native footer at shell handover.
        const footer = text.slice(Math.max(0, match.index - 1600), match.index)
          .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g, '');
        const id = /To continue this session, run:\s*codex\s+resume\s+([0-9a-f-]{36})\s*(?:Or run codex resume[^\n]*)?\s*$/i.exec(footer)?.[1];
        if (id && sessionUuid.test(id) && (!this.prefix || id.toLowerCase().startsWith(this.prefix)))
          this.exitId = id.toLowerCase();
        break;
      } else {
        // Some CLI versions shorten the title to 29 UUID characters plus "...".
        const title = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-(?:[0-9a-f]{5}\.{3}|[0-9a-f]{12}))$/i.exec(value);
        if (title) this.prefix = title[1].replace(/\.{3}$/, '').toLowerCase();
      }
    }
  }

  savedId(dbDir: string, knownId?: string) {
    if (this.exitId) return this.exitId;
    if (!this.prefix) return;
    if (knownId?.toLowerCase().startsWith(this.prefix)) return knownId.toLowerCase();
    // The index can contain backfilled histories from other terminals. Resolve only our title.
    let indexes: string[];
    try {
      indexes = readdirSync(dbDir)
        .filter(n => /^state(?:_\d+)?\.sqlite$/.test(n))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    } catch {
      return;
    }
    for (const name of indexes) {
      let db: DatabaseSync | undefined;
      try {
        db = new DatabaseSync(join(dbDir, name), { readOnly: true });
        const rows = db.prepare("SELECT id FROM threads WHERE id GLOB ? AND first_user_message != '' LIMIT 2")
          .all(this.prefix + '*');
        if (rows.length === 1 && typeof rows[0].id === 'string' && sessionUuid.test(rows[0].id)) return rows[0].id.toLowerCase();
        return;
      } catch {
        // An index may be migrating or locked. The next poll retries.
      } finally {
        db?.close();
      }
    }
  }
}
