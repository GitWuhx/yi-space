import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Diagnostics } from '../src/main/diagnostics';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'yispace-logs-'));
  roots.push(root);
  return root;
}
it('rotates daily, removes only its old logs and filters credentials and content fields', () => {
  const root = fixture();
  writeFileSync(join(root, 'yispace-2000-01-01.log'), 'old');
  writeFileSync(join(root, 'unrelated.log'), 'keep');
  const logs = new Diagnostics(root, undefined, () => ['raw-secret-value']);
  logs.write('error', 'connection.failed', {
    reason: 'raw-secret-value Bearer other-secret https://host/path?token=hidden',
    token: 'private',
    prompt: 'chat body',
    command: 'dangerous command',
    connectionId: '123',
  });
  expect(existsSync(join(root, 'yispace-2000-01-01.log'))).toBe(false);
  expect(existsSync(join(root, 'unrelated.log'))).toBe(true);
  const text = readFileSync(join(root, logs.snapshot().files[0].name), 'utf8');
  for (const secret of [
    'raw-secret-value',
    'other-secret',
    'hidden',
    'private',
    'chat body',
    'dangerous command',
  ])
    expect(text).not.toContain(secret);
  expect(text).toContain('connection.failed');
  expect(logs.snapshot().retentionDays).toBe(7);
});
it('uses a custom directory and can restore the default', () => {
  const root = fixture();
  const logs = new Diagnostics(join(root, 'default'));
  const custom = join(root, 'custom');
  expect(logs.setDirectory(custom)).toBe(custom);
  logs.write('info', 'app.started');
  expect(logs.snapshot().files).toHaveLength(1);
  logs.setDirectory(logs.defaultDirectory);
  expect(logs.snapshot().directory).toBe(join(root, 'default'));
});
