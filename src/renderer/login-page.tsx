import { useState } from 'react';
import { ArrowLeft, LoaderCircle } from 'lucide-react';
import type { Snapshot } from '../shared/types';
import { USER_CONSOLE_URL } from '../shared/provider';
import { ProviderForm } from './panels';
import type { Act } from './ui';
import './login-page.css';

export function LoginPage({ state, act }: { state: Snapshot; act: Act }) {
  const [mode, setMode] = useState<'yxai' | 'key'>('yxai');
  const [starting, setStarting] = useState(false);
  const auth = state.authorization;
  const waiting = auth?.status === 'waiting';
  const completing = auth?.status === 'completing';
  const busy = starting || auth?.status === 'preparing' || completing;
  const changeMode = async (next: typeof mode) => {
    if (next === mode || completing) return;
    if (await act('auth.cancel')) setMode(next);
  };
  const start = async () => {
    if (busy) return;
    setStarting(true);
    try {
      await act(waiting ? 'auth.open' : 'auth.start');
    } finally {
      setStarting(false);
    }
  };
  return (
    <div className="login-entry">
      <div className="login-brand">
        <button
          type="button"
          className="brand-mark big"
          aria-label="打开意心 Ai 用户中心"
          onClick={() => void act('link.open', USER_CONSOLE_URL)}
        >
          <img src="./icon.png" alt="YiSpace" />
        </button>
        <h1>
          YiSpace <span>意空间</span>
        </h1>
        <p>一个 AI 空间，装下所有可能。</p>
      </div>
      {mode === 'key' ? (
        <div className="login-key-entry">
          <button className="text-button login-back" onClick={() => void changeMode('yxai')}>
            <ArrowLeft size={13} />
            返回意心 Ai 登录
          </button>
          <ProviderForm state={state} act={act} first showBrand={false} />
        </div>
      ) : (
        <div className="account-login">
          <button className="primary account-login-button" disabled={busy} onClick={() => void start()}>
            {busy && <LoaderCircle className="login-spinner" size={17} />}
            {completing
              ? '正在登录…'
              : busy
                ? '正在打开…'
                : waiting
                  ? '重新打开授权页面'
                  : '使用意心 Ai 登录'}
          </button>
          {waiting && !busy && (
            <div className="login-waiting" role="status">
              <LoaderCircle className="login-spinner" size={14} />
              <span>等待浏览器授权…</span>
              <button className="text-button" onClick={() => void act('auth.cancel')}>
                取消
              </button>
            </div>
          )}
          {auth?.message && (
            <p className="login-message" role="status">
              {auth.message}
            </p>
          )}
          <div className="login-alternatives">
            <button className="text-button" disabled={busy} onClick={() => void changeMode('key')}>
              使用 API Key 登录
            </button>
            <span aria-hidden="true">·</span>
            <button className="text-button" disabled={busy} onClick={() => void act('onboard.skip')}>
              跳过登录，直接进入
            </button>
          </div>
          {state.settings.signedOut && <small>已退出登录，本地内容保留</small>}
        </div>
      )}
    </div>
  );
}
