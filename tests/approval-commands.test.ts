import { describe, expect, it } from 'vitest';
import {
  commandGrantKey,
  refreshRememberedGrants,
  isReadOnlyTool,
  createCommandPattern,
  matchesCommandPattern,
  commandPatternMatches,
} from '../src/main/permissions';
import { approvalDisplay, approvalCommands, applicationCall } from '../src/main/tool-approval';
import { emptyState } from '../src/main/store';
import { createHash } from 'node:crypto';

const workspace = 'C:\\work';
const payload = (input: string) => ({ tool: 'exec', arguments: { input } });
const key = (input: string) => commandGrantKey('yibot/tool/requestApproval', payload(input), workspace);
describe('exec approval identity and visible operations', () => {
  it('recognizes only completely read-only literal exec scripts in read-only mode', () => {
    const read = 'text(await tools.exec_command({cmd:"Get-Location",login:false}));';
    expect(isReadOnlyTool('exec', { input: read }, workspace)).toBe(true);
    for (const input of [
      read + ' other();',
      read.replace('Get-Location', 'Set-Content x y'),
      read.replace('false', 'true'),
    ])
      expect(isReadOnlyTool('exec', { input }, workspace)).toBe(false);
  });
  it('remembers the same command across wrapper formatting, output size and yield timing', () => {
    const first = `text(await tools.exec_command({cmd:"Get-Location",login:false,max_output_tokens:1000}));`;
    const second = `// output formatting\ntext( await tools.exec_command({ 'yield_time_ms': 2000, 'login': false, 'cmd': 'Get-Location', 'max_output_tokens': 5000, workdir: 'C:\\\\work' }) );\n`;
    expect(key(first)).toBe(key(second));
    expect(approvalDisplay(payload(first)).command).toBe('Get-Location');
    expect(approvalDisplay(payload(first)).script).toBe('');
  });
  it('retains command literals, directories, permissions, shells and additional operations', () => {
    const first = `text(await tools.exec_command({cmd:"Get-Location",login:false}));`;
    for (const change of [
      `text(await tools.exec_command({cmd:"Get-Date",login:false}));`,
      `text(await tools.exec_command({cmd:"Get-Location",login:false,workdir:"C:\\\\other"}));`,
      `text(await tools.exec_command({cmd:"Get-Location",login:false,sandbox_permissions:"require_escalated"}));`,
      `text(await tools.exec_command({cmd:"Get-Location",login:true}));`,
      `text(await tools.exec_command({cmd:"Get-Location",login:false,shell:"cmd"}));`,
      first + ` text(await tools.exec_command({cmd:"Remove-Item foo",login:false}));`,
      first + ` dangerous();`,
    ])
      expect(key(change)).not.toBe(key(first));
    expect(key(`await tools.exec_command({cmd:"Write-Output 'a  b'"});`)).not.toBe(
      key(`await tools.exec_command({cmd:"Write-Output 'a b'"});`),
    );
  });
  it('never evaluates arbitrary code or treats a partial parse as the whole operation', () => {
    for (const input of [
      `text(await tools.exec_command({cmd: getCommand()}));`,
      `text(await tools.exec_command({cmd: "safe", ...more}));`,
      `text(await tools.exec_command({cmd: "safe", cmd: "changed"}));`,
      `text(await tools.exec_command({get cmd() { throw 'executed'; }}));`,
      'text(await tools.exec_command({cmd: `bad ${getCommand()}`}));',
      `const command = "Get-Location"; text(await tools.exec_command({cmd:command}));`,
      `text(await tools.apply_patch("patch"));`,
    ]) {
      expect(approvalCommands('exec', { input })).toBeUndefined();
      expect(approvalDisplay(payload(input)).script).toBe(input);
      expect(key(input)).not.toBe(key(input + ' /* different script */'));
    }
  });
  it('upgrades only existing approved grants from their original payload and keeps the scope', () => {
    const p = payload(`text(await tools.exec_command({cmd:"Get-Location",max_output_tokens:1000}));`);
    const stable = JSON.stringify(['yibot/tool/requestApproval', 'exec', workspace, p.arguments], (_k, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
        : v,
    );
    const oldKey = createHash('sha256').update(stable).digest('hex');
    const state = emptyState(workspace);
    state.runs.push({ id: 'run', conversationId: 'c', agentId: 'a', workspace } as any);
    state.interactions.push({
      id: 'i',
      runId: 'run',
      state: 'answered',
      kind: 'permission',
      method: 'yibot/tool/requestApproval',
      payload: { ...p, grantKey: oldKey },
    } as any);
    state.conversations.push(
      { id: 'c', commandGrants: [{ agentId: 'a', key: oldKey, label: 'exec', createdAt: 1 }] } as any,
      { id: 'other', commandGrants: [] } as any,
    );
    refreshRememberedGrants(state);
    expect(state.conversations[0].commandGrants?.[0]).toMatchObject({
      key: key(p.arguments.input),
      label: 'Get-Location',
      tool: 'exec',
    });
    expect(state.conversations[1].commandGrants).toEqual([]);
    state.conversations[0].commandGrants = [];
    refreshRememberedGrants(state);
    expect(state.conversations[0].commandGrants).toEqual([]);
  });
});

it('only unwraps a complete literal single application call', () => {
  expect(
    applicationCall('exec', {
      input: 'text(await tools.yibot_action({action:"report_result",text:"done"}));',
    }),
  ).toMatchObject({ tool: 'yibot_action' });
  for (const input of [
    'await tools.yibot_action({action:"report_result",text:"done"}); other();',
    'await tools.yibot_action({text: getText()});',
    'const x = await tools.yibot_action({text:"x"});',
  ])
    expect(applicationCall('exec', { input })).toBeUndefined();
});
it('normalizes direct and wrapped command identity without changing execution options', () => {
  expect(key('await tools.exec_command({cmd:"Get-Date",login:false});')).toBe(
    commandGrantKey(
      'yibot/tool/requestApproval',
      { tool: 'exec_command', arguments: { cmd: 'Get-Date', login: false, max_output_tokens: 50 } },
      workspace,
    ),
  );
});
it('matches complete wildcard commands but cannot absorb shell syntax or different context', () => {
  const method = 'yibot/tool/requestApproval';
  const cmd = (value: string, login = false) => ({ tool: 'exec_command', arguments: { cmd: value, login } });
  const pattern = "Get-Content -LiteralPath 'report-*.txt'";
  const grant = createCommandPattern(
    method,
    cmd("Get-Content -LiteralPath 'report-1.txt'"),
    workspace,
    pattern,
  );
  expect(
    matchesCommandPattern(grant, method, cmd("Get-Content -LiteralPath 'report-22.txt'"), workspace),
  ).toBe(true);
  expect(
    matchesCommandPattern(grant, method, cmd("Get-Content -LiteralPath 'report-22.txt'", true), workspace),
  ).toBe(false);
  expect(
    matchesCommandPattern(grant, method, cmd("Get-Content -LiteralPath 'report-22.txt'"), 'C:/other'),
  ).toBe(false);
  for (const suffix of [
    'file; Remove-Item x',
    'file | iex',
    '$(Get-Date)',
    '`n',
    '"quoted"',
    'file\nRemove-Item x',
  ])
    expect(commandPatternMatches('Get-Content *', 'Get-Content ' + suffix)).toBe(false);
  expect(commandPatternMatches('Get-Content ??.txt', 'Get-Content 中文.txt')).toBe(true);
  expect(commandPatternMatches('*a'.repeat(50) + 'Z', 'a'.repeat(2000))).toBe(false);
});
