import { expect, it } from 'vitest';
import {
  migrateTerminalCommand,
  parseTerminalArguments,
  terminalLaunchArguments,
} from '../src/shared/terminal-command';
import type { TerminalRecord } from '../src/shared/workbench';

it('preserves quoted arguments, Windows paths and literal configuration strings', () => {
  expect(
    parseTerminalArguments(
      `--model fixture -c 'model_reasoning_effort="high"' --add-dir "C:\\工作 区" --profile 'it''s me'`,
    ),
  ).toEqual([
    '--model',
    'fixture',
    '-c',
    'model_reasoning_effort="high"',
    '--add-dir',
    'C:\\工作 区',
    '--profile',
    "it's me",
  ]);
  expect(parseTerminalArguments('')).toEqual([]);
  expect(parseTerminalArguments('--model exec')).toEqual(['--model', 'exec']);
});

it('rejects shell commands, mode switches and overrides of managed session settings', () => {
  for (const args of [
    'codex --model x',
    'resume other',
    '--search exec',
    '--search; Write-Output bad',
    '--search | echo',
    '--profile $(Get-Item x)',
    '--model "open',
    '--model',
    '--last',
    '--all',
    '-C C:\\other',
    '--cd=C:\\other',
    '-c sqlite_home=elsewhere',
    '--config=sqlite_home=elsewhere',
    '-csqlite_home=elsewhere',
  ])
    expect(() => parseTerminalArguments(args), args).toThrow();
});

it('generates only the correct start/resume prefix while preserving the same options', () => {
  const sessionId = '00000000-0000-0000-0000-000000000001';
  expect(terminalLaunchArguments({})).toEqual(['--yolo','--no-daemon']);
  expect(terminalLaunchArguments({sessionId})).toEqual(['resume',sessionId,'--yolo','--no-daemon']);
});

it('migrates recognizable legacy Codex commands and leaves arbitrary scripts inactive', () => {
  const legacy = (startupCommand: string): TerminalRecord => ({
    id: 'fixture',
    name: 'fixture',
    engine: 'codex',
    workspace: 'C:\\fixture',
    createdAt: 1,
    updatedAt: 1,
    startupCommand,
  });
  const first = legacy(`& 'C:\\Program Files\\codex.cmd' --model fixture -c 'model_reasoning_effort="high"'`);
  migrateTerminalCommand(first);
  expect(parseTerminalArguments(first.extraArgs!)).toEqual([
    '--model',
    'fixture',
    '-c',
    'model_reasoning_effort="high"',
  ]);
  expect(first.startupCommand).toBeUndefined();
  const resume = legacy('codex resume 00000000-0000-0000-0000-000000000001 --search');
  migrateTerminalCommand(resume);
  expect(resume.sessionId).toBe('00000000-0000-0000-0000-000000000001');
  expect(resume.extraArgs).toBe('--search');
  const script = legacy('Write-Output old');
  migrateTerminalCommand(script);
  expect(script.extraArgs).toBe('');
  expect(script.startupCommand).toBe('Write-Output old');
  expect(script.legacyCommandNeedsReview).toBe(true);
  expect(terminalLaunchArguments(script)).toEqual(['--yolo','--no-daemon']);
});
