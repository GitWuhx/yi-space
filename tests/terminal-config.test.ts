import { expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TerminalConfig } from '../src/main/terminal-config';

function fixture() {
  const root = join(mkdtempSync(join(tmpdir(), 'yispace-codex-config-')), 'codex-settings');
  return { root, config: new TerminalConfig(() => ({ CODEX_HOME: root })) };
}

it('lists missing files without creating directories, then creates only after explicit confirmation', () => {
  const { root, config } = fixture();
  expect(config.list().map((file) => [file.name, file.exists])).toEqual([
    ['config.toml', false],
    ['auth.json', false],
  ]);
  expect(existsSync(root)).toBe(false);
  const document = config.read('config.toml');
  expect(document).toMatchObject({ content: '', revision: 'missing', exists: false });
  expect(() => config.save('config.toml', 'model = "fixture"\n', document.revision, false)).toThrow(
    '确认创建',
  );
  const saved = config.save('config.toml', 'model = "fixture"\n', document.revision, true);
  expect(saved.exists).toBe(true);
  expect(readFileSync(join(root, 'config.toml'), 'utf8')).toBe('model = "fixture"\n');
  expect(readdirSync(root)).toEqual(['config.toml']);
});

it('edits empty files and rejects stale revisions for updates or file creation', () => {
  const { root, config } = fixture();
  mkdirSync(root);
  writeFileSync(join(root, 'config.toml'), '');
  const original = config.read('config.toml');
  expect(original.exists).toBe(true);
  expect(original.content).toBe('');
  const saved = config.save('config.toml', '# fixture', original.revision, false);
  writeFileSync(join(root, 'config.toml'), '# changed externally');
  expect(() => config.save('config.toml', '# stale', saved.revision, false)).toThrow('其他程序修改');
  expect(readFileSync(join(root, 'config.toml'), 'utf8')).toBe('# changed externally');
  const missing = config.read('auth.json');
  writeFileSync(join(root, 'auth.json'), '{}');
  expect(() => config.save('auth.json', '{}', missing.revision, true)).toThrow('其他程序修改');
});

it('validates auth JSON without revealing input in errors and never lists credential contents', () => {
  const { config } = fixture();
  expect(() => config.save('auth.json', '{"fixture-secret":', 'missing', true)).toThrow('有效的 JSON 对象');
  expect(() => config.save('auth.json', '[]', 'missing', true)).toThrow('JSON 对象');
  const saved = config.save('auth.json', '{"OPENAI_API_KEY":"fixture-secret"}', 'missing', true);
  expect(saved.content).toContain('fixture-secret');
  expect(JSON.stringify(config.list())).not.toContain('fixture-secret');
  expect(() => config.read('../other' as 'auth.json')).toThrow('不支持');
});
