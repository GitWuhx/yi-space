import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { AntigravityTerminalSession } from '../src/main/antigravity-terminal-session';

it('correlates concurrent agy terminals by foreground conversation and reads only its turn status', () => {
  const account = mkdtempSync(join(tmpdir(), 'yispace-agy-'));
  const first = new AntigravityTerminalSession(mkdtempSync(join(account, 'first-')), account);
  const second = new AntigravityTerminalSession(mkdtempSync(join(account, 'second-')), account);
  const firstId = randomUUID();
  const secondId = randomUUID();
  const heading = 'I1206 10:11:12.592000     533 ';
  const active = heading + 'conversation_manager.go:1300] Streaming conversation ';
  appendFileSync(first.log, active + firstId.slice(0, 8));
  appendFileSync(second.log, active + secondId + '\n');
  expect(first.savedId()).toBeUndefined();
  expect(second.savedId()).toBe(secondId);
  appendFileSync(first.log, firstId.slice(8) + '\n' + heading + 'server.go:1270] Created conversation ' + secondId + '\n');
  const db = new DatabaseSync(join(account, 'conversation_summaries.db'));
  try {
    db.exec('CREATE TABLE conversation_summaries(conversation_id TEXT, status TEXT, not_fully_idle INT, step_count INT)');
    const add = db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, 0, ?)');
    add.run(firstId, 'CASCADE_RUN_STATUS_RUNNING', 1);
    add.run(secondId, 'CASCADE_RUN_STATUS_IDLE', 0);
    expect(first.savedId()).toBe(firstId);
    expect(first.turnStatus).toBe('working');
    expect(second.savedId()).toBe(secondId);
    expect(second.turnStatus).toBe('idle');

    mkdirSync(join(account, 'conversations'));
    const steps = new DatabaseSync(join(account, 'conversations', firstId + '.db'));
    try {
      steps.exec('CREATE TABLE steps(idx INT, step_type INT, status INT)');
      steps.exec('INSERT INTO steps VALUES (1, 15, 3)');
      db.prepare('UPDATE conversation_summaries SET status = ? WHERE conversation_id = ?').run('CASCADE_RUN_STATUS_IDLE', firstId);
      first.savedId();
      expect(first.turnStatus).toBe('completed');
      steps.exec('INSERT INTO steps VALUES (2, 17, 3)');
      first.savedId();
      expect(first.turnStatus).toBe('failed');
    } finally { steps.close(); }
  } finally { db.close(); }
});
