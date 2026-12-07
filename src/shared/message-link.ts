export type MessageLinkTarget = { kind: 'file' | 'web'; value: string };

/** Only explicit web URLs and absolute filesystem paths are actionable. */
export function messageLinkTarget(href: string): MessageLinkTarget | undefined {
  if (!href || href.length > 32768 || /[\u0000-\u001f\u007f]/.test(href)) return;
  let value = href.trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.hostname) return { kind: 'web', value: url.href };
    } catch {
      /* malformed link */
    }
    return;
  }
  // Line references belong to the editor, not the actual filename.
  value = value.replace(/#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i, '');
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.username || url.password || url.port || url.search || url.hash) return;
      value =
        url.hostname && url.hostname !== 'localhost' ? `\\\\${url.hostname}${url.pathname}` : url.pathname;
    } catch {
      return;
    }
  }
  try {
    value = decodeURIComponent(value);
  } catch {
    /* Literal percent signs are valid in paths. */
  }
  value = value.replace(/^\/([a-z]:[\\/])/i, '$1').replace(/:\d+(?::\d+)?$/, '');
  const drive = /^[a-z]:[\\/]/i.test(value);
  const unc = /^\\\\[^\\/?*.]+[\\/][^\\/]+/.test(value);
  if (!drive && !unc) return;
  value = value.replaceAll('/', '\\');
  if (/[\u0000-\u001f\u007f<>"|?*]/.test(value) || (drive ? value.slice(2) : value).includes(':')) return;
  return { kind: 'file', value };
}

export function messageLinkUrl(href: string): string {
  return messageLinkTarget(href) ? href : '';
}
