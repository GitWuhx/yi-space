import { useEffect, useState } from 'react';
import { CopyButton } from './copy-button';
import { cliInstallArgs } from '../shared/cli-install';
import './cli-install.css';

export interface Installation {
  startedAt: number;
  complete: boolean;
}

export function InstallProgress({ installation, label }: { installation: Installation; label: string }) {
  const { startedAt, complete } = installation;
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    if (complete) return;
    const timer = window.setInterval(() => setNow(performance.now()), 250);
    return () => window.clearInterval(timer);
  }, [startedAt, complete]);
  const elapsed = Math.max(0, now - startedAt);
  const percent = complete ? 100 : elapsed < 20000 ? 1 + Math.floor(89 * elapsed / 20000) :
    Math.min(99, 90 + Math.floor(9 * (elapsed - 20000) / 40000));
  return <div className="cli-install-progress">
    <span>{label}{complete ? '已安装' : '安装中（预估）'}</span><span>{percent}%</span>
    <progress aria-label={label + '安装进度'} max={100} value={percent} />
  </div>;
}

export function ManualInstall(props: ({ part: keyof typeof cliInstallArgs } | { args: string[] }) & { failed?: boolean }) {
  const { failed } = props;
  const command = 'npm ' + ('args' in props ? props.args : cliInstallArgs[props.part]).join(' ');
  return <details className="cli-manual" open={failed || undefined}>
    <summary>手动安装命令</summary>
    <p>在能运行 npm 的终端执行，完成后点击「重新检测」。</p>
    <pre>{command}</pre><CopyButton value={command} label="复制安装命令" />
  </details>;
}
