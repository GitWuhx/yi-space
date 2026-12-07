// Preserve the actual model text and only suppress duplicate addressee badges.
export function missingMentions(text: string, mentions: string[], name: (id: string) => string) {
  // A mention inside code is not a visible addressee in the prose.
  const prose = text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`/g, '');
  return [...new Set(mentions)].filter((id) => {
    const escaped = name(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return !new RegExp(`[@＠]${escaped}(?=$|[\\s，。！？、：:;；,.!?）)\\]】*_~])`, 'u').test(prose);
  });
}

// Only a user's addressed message can fail validation. Model prose may contain unrelated @references.
export function addressedMembers(
  text: string,
  members: { id: string; name: string }[],
  mode: 'reply' | 'user' = 'reply',
) {
  const prose = text.replace(
    /^[ \t]*>[^\n]*|```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|[@＠]?"[^"\n]*"|“[^”]*”|「[^」]*」|'[^'\n]*'/gm,
    ' ',
  );
  const names = new Map<string, string[]>();
  for (const { id, name } of members) {
    const key = name.toLowerCase();
    if (key) names.set(key, [...(names.get(key) ?? []), id]);
  }
  const candidates = [...new Set([...names.keys(), 'everyone', '所有人'])].sort((a, b) => b.length - a.length);
  const targets = new Set<string>();
  let leadingEnd = 0;
  for (const match of prose.matchAll(/[@＠]/gu)) {
    const before = prose[match.index - 1];
    if (before && /[\w.@＠/\\]/u.test(before)) continue;
    const rest = prose.slice(match.index + 1);
    const name = candidates.find(n => rest.slice(0, n.length).toLowerCase() === n &&
      /^(?:$|[\s，。！？、：；,:;!?)）\]】}]|\.(?:\s|$))/u.test(rest.slice(n.length)));
    const leading = /^[\s，、,:：!?！？]*$/u.test(prose.slice(leadingEnd, match.index));
    if (!name) {
      const token = /^[^\s@＠，。！？、：；,!?;]+/u.exec(rest)?.[0] ?? '';
      const file = /^(?:[./\\~]|[a-z]:[\\/])|[\\/]|[\w-]\.[\w-]/i.test(token);
      if (mode === 'user' && leading && !file)
        throw new Error('找不到群成员「@' + token + '」，请从 @ 列表选择。');
      continue;
    }
    if (leading) leadingEnd = match.index + 1 + name.length;
    const ids = names.get(name) ?? [];
    const everyone = name === 'everyone' || name === '所有人';
    if (ids.length > 1 || (everyone && ids.length)) {
      if (mode === 'user') throw new Error('「@' + rest.slice(0, name.length) + '」有重名，请从 @ 列表选择具体成员。');
    } else if (everyone) {
      if (mode === 'user') targets.add('all');
    } else if (ids.length === 1) targets.add(ids[0]);
  }
  return [...targets];
}
