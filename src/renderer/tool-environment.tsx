import { antigravityInstallUrl, workEngines, workInstallArgs, type WorkEngine } from '../shared/work-engines';
import type { ToolEnvironment } from '../shared/workbench';
import { CopyButton } from './copy-button';
import type { Act } from './ui';

export function EnvironmentGuide({
  environment,
  kind,
  engine = 'codex',
  refresh,
  act,
}: {
  environment?: ToolEnvironment;
  kind: 'terminal' | 'git';
  engine?: WorkEngine;
  refresh: () => void;
  act: Act;
}) {
  if (!environment) return <p className="muted">正在检查本机环境…</p>;
  if (kind === 'terminal' && !environment.windows) return <p className="notice">终端目前仅支持 Windows。</p>;
  const tool = workEngines[engine];
  const install = workInstallArgs(engine, 'cli');
  const command = install ? 'npm ' + install.join(' ') : '';
  const available = kind === 'terminal' ? environment[tool.cliPath] : environment.git;
  if (available) return null;
  if (kind === 'terminal' && !install) return (
    <div className="environment-guide">
      <strong>安装 Antigravity CLI</strong>
      <p>按官方指南安装，在终端运行 agy 完成首次登录。</p>
      <button onClick={() => void act('link.open', antigravityInstallUrl)}>打开安装指南</button>
      <button onClick={refresh}>重新检测环境</button>
    </div>
  );
  return (
    <div className="environment-guide">
      <strong>{kind === 'terminal' ? '安装 ' + tool.name + ' CLI' : '安装 Git for Windows'}</strong>
      <p>
        {kind === 'terminal'
          ? '在 PowerShell 中运行以下命令，安装完成后重新检测。'
          : '安装 Git for Windows，并选择将 Git 添加到 PATH，完成后重新检测。'}
      </p>
      {kind === 'terminal' ? (
        <>
          {!environment.npm && (
            <p>
              尚未找到 npm。请先安装 Node.js LTS（包含 npm）。
              <button onClick={() => void act('link.open', 'https://nodejs.org/en/download')}>
                下载 Node.js
              </button>
            </p>
          )}
          <div className="command-copy">
            <code>{command}</code>
            <CopyButton value={command} label={'复制 ' + tool.name + ' 安装命令'} />
          </div>
          <small>首次运行 {tool.name} 时，按终端中的提示完成登录。</small>
        </>
      ) : (
        <button onClick={() => void act('link.open', 'https://git-scm.com/download/win')}>
          下载 Git for Windows
        </button>
      )}
      <button onClick={refresh}>重新检测环境</button>
    </div>
  );
}
