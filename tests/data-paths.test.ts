import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, existsSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databasePath, resolveDataRoot } from '../src/main/data-paths';
import { Store } from '../src/main/store';

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'yispace-rename-'));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('uses the new data root for a fresh user and preserves legacy configuration in place', () => {
  const userHome = fixture();
  expect(resolveDataRoot(userHome, {})).toBe(join(userHome, 'yispace'));
  const legacy = join(userHome, 'yibot');
  mkdirSync(join(legacy, 'config', 'electron'), { recursive: true });
  expect(resolveDataRoot(userHome, {})).toBe(legacy);
  mkdirSync(join(userHome, 'yispace', 'config'), { recursive: true });
  expect(resolveDataRoot(userHome, {})).toBe(join(userHome, 'yispace'));
});

it('honors isolated paths with the new variable taking precedence over the legacy alias', () => {
  const userHome = fixture();
  const current = join(userHome, 'new isolated');
  const legacy = join(userHome, 'old isolated');
  expect(resolveDataRoot(userHome, { YIBOT_DATA_DIR: legacy })).toBe(legacy);
  expect(resolveDataRoot(userHome, { YISPACE_DATA_DIR: current, YIBOT_DATA_DIR: legacy })).toBe(current);
});

it('reopens and backs up the old database without creating an empty replacement', () => {
  const userHome = fixture();
  const root = join(userHome, 'yibot');
  const original = new Store(root);
  original.mutate((s) => {
    s.settings.onboarded = true;
    s.settings.workspaceRoot = join(root, 'original workspace');
  });
  original.close();
  const legacyFile = join(root, 'config', 'yibot.sqlite');
  renameSync(join(root, 'config', 'yispace.sqlite'), legacyFile);
  expect(databasePath(resolveDataRoot(userHome, {}))).toBe(legacyFile);
  const reopened = new Store(root);
  try {
    expect(reopened.state.settings.onboarded).toBe(true);
    expect(reopened.state.settings.workspaceRoot).toBe(join(root, 'original workspace'));
    expect(existsSync(reopened.backup())).toBe(true);
    expect(existsSync(join(root, 'config', 'yispace.sqlite'))).toBe(false);
  } finally {
    reopened.close();
  }
});
