import { randomUUID } from 'node:crypto';
import { terminalLaunchArguments } from '../shared/terminal-command';
import type { WorkEngine } from '../shared/work-engines';
import type { TerminalRecord } from '../shared/workbench';
import { AntigravityTerminalSession } from './antigravity-terminal-session';
import { ClaudeTerminalSession } from './claude-terminal-session';
import { TerminalSession, type TerminalActivity } from './terminal-session';

interface EngineRuntime {
  terminal(record: TerminalRecord, workspace: string, stateDir: string): {
    session: TerminalActivity;
    args: string[];
    displayArgs: string[];
    environment?: NodeJS.ProcessEnv;
  };
  acpEnvironment(record: TerminalRecord, env: NodeJS.ProcessEnv, stateDir: string): NodeJS.ProcessEnv;
}

export const workRuntimes: Record<WorkEngine, EngineRuntime> = {
  codex: {
    terminal(record, workspace, stateDir) {
      const displayArgs = terminalLaunchArguments(record);
      return {
        session: new TerminalSession('YiSpace-exit-' + randomUUID()),
        displayArgs,
        args: [...displayArgs, '--no-alt-screen', '-C', workspace,
          '-c', `sqlite_home=${JSON.stringify(stateDir)}`, '-c', "tui.terminal_title=['session-id']"],
      };
    },
    acpEnvironment(record, env, stateDir) {
      const config = JSON.parse(env.CODEX_CONFIG || '{}');
      config.approval_policy = 'never';
      if (!config.default_permissions && !config.sandbox_mode) config.sandbox_mode = 'danger-full-access';
      if (record.acpModel) config.model = record.acpModel;
      if (record.acpReasoningEffort === 'default') delete config.model_reasoning_effort;
      else if (record.acpReasoningEffort) config.model_reasoning_effort = record.acpReasoningEffort;
      return { ...env, CODEX_SQLITE_HOME: stateDir, CODEX_CONFIG: JSON.stringify(config) };
    },
  },
  antigravity: {
    terminal(record, _workspace, stateDir) {
      const session = new AntigravityTerminalSession(stateDir);
      const displayArgs = record.sessionId ? ['--conversation', record.sessionId] : [];
      displayArgs.push('--dangerously-skip-permissions');
      if (record.acpModel) displayArgs.push('--model', record.acpModel);
      if (record.acpReasoningEffort) displayArgs.push('--effort', record.acpReasoningEffort);
      return { session, displayArgs, args: [...displayArgs, '--log-file', session.log] };
    },
    acpEnvironment(_record, env) { return env; },
  },
  claudeCode: {
    terminal(record, _workspace, stateDir) {
      const session = new ClaudeTerminalSession(stateDir, record.sessionId);
      return {
        session,
        args: session.args,
        displayArgs: session.displayArgs,
        environment: session.environment,
      };
    },
    acpEnvironment(record, env) {
      return record.acpModel ? {
        ...env, ANTHROPIC_MODEL: record.acpModel, ANTHROPIC_CUSTOM_MODEL_OPTION: record.acpModel,
      } : env;
    },
  },
};
