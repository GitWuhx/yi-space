import { clientRequestHeaders } from '../shared/client-identity';
import { GITHUB_RELEASES_URL, type UpdateSource } from '../shared/update-source';

const CNB_REPOSITORY = 'https://cnb.cool/yxai_chat/yi-space';
// Public repository content negotiation works without a login; api.cnb.cool requires a token.
const CNB_API = `${CNB_REPOSITORY}/-/releases/latest`;
export const releasePage = (source: UpdateSource) =>
  source === 'github' ? GITHUB_RELEASES_URL : `${CNB_REPOSITORY}/-/releases`;

export function parseDefaultRelease(raw: unknown) {
  const release = raw as {
    tag_name?: string;
    draft?: boolean;
    prerelease?: boolean;
    body?: string;
    published_at?: string;
    assets?: { name: string; size: number }[];
  };
  if (!release || release.draft || release.prerelease || !/^v?\d+\.\d+\.\d+$/.test(release.tag_name ?? ''))
    throw new Error('正式版本信息无效');
  const version = release.tag_name!.replace(/^v/, '');
  const installer = `YiSpace-${version}-x64-setup.exe`;
  if (
    ![installer, `${installer}.blockmap`, 'latest.yml'].every(
      (name) => Array.isArray(release.assets) && release.assets.some((a) => a.name === name && a.size > 0),
    )
  )
    throw new Error('版本文件尚未就绪');
  return {
    version,
    feedUrl: `${CNB_REPOSITORY}/-/releases/download/${release.tag_name}/`,
    releaseNotes: typeof release.body === 'string' ? release.body : '',
    releaseDate: release.published_at,
  };
}
export async function defaultRelease() {
  const response = await fetch(CNB_API, {
    headers: clientRequestHeaders({ Accept: 'application/vnd.cnb.api+json' }),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`默认线路检查失败（${response.status}）`);
  return parseDefaultRelease(await response.json());
}
