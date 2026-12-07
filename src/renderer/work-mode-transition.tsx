import { ArrowRight, PanelsTopLeft, SquareTerminal } from 'lucide-react';
import type { WorkMode } from '../shared/workbench';

export function ModeTransition({ to, phase = 'switch', tool = 'Codex' }: { to: WorkMode; tool?: string; phase?: 'create' | 'connect' | 'switch' }) {
  const singleMode = phase !== 'switch';
  const modes: WorkMode[] = singleMode ? [to] : ['terminal', 'acp'];
  const name = to === 'terminal' ? '终端' : '桌面端';
  const label = phase === 'connect' ? '正在连接 ' + tool + ' ACP' : phase === 'create' ? '正在新建' + name
    : to === 'acp' ? '终端正在切换到桌面端' : '桌面端正在切换到终端';
  return (
    <div
      key={to}
      className={'mode-transition to-' + to + (singleMode ? ' creating' : '')}
      role="status"
      aria-label={label}
    >
      {modes.map((mode) => (
        <div key={mode} className={'mode-preview ' + mode + (mode === to ? ' destination' : ' origin')}>
          <div className={'mode-window ' + mode}>
            <i className="mode-titlebar">
              <b />
              <b />
              <b />
            </i>
            {mode === 'terminal' ? <SquareTerminal size={27} /> : <PanelsTopLeft size={27} />}
            <i className="mode-cursor" />
          </div>
          <span>{singleMode ? label : mode === 'terminal' ? '终端' : '桌面端'}</span>
        </div>
      ))}
      {!singleMode && (
        <div className="mode-transfer" aria-hidden="true">
          <i />
          <ArrowRight size={17} />
        </div>
      )}
    </div>
  );
}
