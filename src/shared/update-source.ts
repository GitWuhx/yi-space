export const updateSources = ['default', 'github'] as const;
export type UpdateSource = (typeof updateSources)[number];
export const GITHUB_RELEASES_URL = 'https://github.com/ccnetcore/yi-space/releases';
export const FEEDBACK_URL = 'https://github.com/ccnetcore/yi-space/issues';
export function normalizeUpdateSource(value: unknown): UpdateSource {
  return value === 'github' ? 'github' : 'default';
}
