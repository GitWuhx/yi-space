import { devDependencies, version } from '../../package.json';

export const CLIENT_NAME = 'YiSpace';
export const CLIENT_VERSION = version;
export const CODEX_RUNTIME_VERSION = devDependencies['@openai/codex'];
export const CLIENT_PRODUCT = `${CLIENT_NAME}/${CLIENT_VERSION}`;
export let CLIENT_USER_AGENT = CLIENT_PRODUCT;

/** Preserve Chromium and Electron tokens, then append the current application identity once. */
export function configureClientUserAgent(browserUserAgent: string): string {
  const browser = browserUserAgent.replace(/\sYiSpace\/[^\s]+/gi, '').trim();
  CLIENT_USER_AGENT = `${browser} ${CLIENT_PRODUCT}`.trim();
  return CLIENT_USER_AGENT;
}

/** Merge application identity without dropping authentication or protocol headers. */
export function clientRequestHeaders(headers: HeadersInit = {}): Record<string, string> {
  const merged = new Headers(headers);
  merged.delete('user-agent');
  merged.delete('x-yispace-version');
  return {
    ...Object.fromEntries(merged),
    // electron-updater checks this exact casing before adding its own default User-Agent.
    'User-Agent': CLIENT_USER_AGENT,
    'X-YiSpace-Version': CLIENT_VERSION,
  };
}
