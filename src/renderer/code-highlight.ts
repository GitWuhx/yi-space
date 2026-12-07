import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import csharp from 'highlight.js/lib/languages/csharp';
import java from 'highlight.js/lib/languages/java';
import cpp from 'highlight.js/lib/languages/cpp';
import css from 'highlight.js/lib/languages/css';
import xml from 'highlight.js/lib/languages/xml';
import json from 'highlight.js/lib/languages/json';
import sql from 'highlight.js/lib/languages/sql';
import bash from 'highlight.js/lib/languages/bash';
import powershell from 'highlight.js/lib/languages/powershell';
import yaml from 'highlight.js/lib/languages/yaml';
import markdown from 'highlight.js/lib/languages/markdown';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
for (const [name, grammar] of Object.entries({
  javascript,
  typescript,
  python,
  csharp,
  java,
  cpp,
  css,
  xml,
  json,
  sql,
  bash,
  powershell,
  yaml,
  markdown,
  diff,
  go,
  rust,
}))
  hljs.registerLanguage(name, grammar);
const aliases: Record<string, string> = {
  js: 'javascript',
  jsx: 'javascript',
  cjs: 'javascript',
  mjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  cts: 'typescript',
  mts: 'typescript',
  jsonc: 'json',
  cs: 'csharp',
  'c#': 'csharp',
  py: 'python',
  html: 'xml',
  htm: 'xml',
  xhtml: 'xml',
  svg: 'xml',
  vue: 'xml',
  sh: 'bash',
  shell: 'bash',
  ps1: 'powershell',
  pwsh: 'powershell',
  yml: 'yaml',
  md: 'markdown',
  c: 'cpp',
  'c++': 'cpp',
  rs: 'rust',
};
export const synchronousHighlightLimit = 100_000;
export function codeLanguage(label: string) {
  const language = aliases[label.toLowerCase()] ?? label.toLowerCase();
  return language && hljs.getLanguage(language) ? language : undefined;
}

export function highlightCode(text: string, label: string, limit = synchronousHighlightLimit) {
  const language = codeLanguage(label);
  // Avoid expensive automatic language detection on every streaming update.
  if (text.length > limit || !language) return undefined;
  try {
    return hljs.highlight(text, { language, ignoreIllegals: true }).value;
  } catch {
    return undefined;
  }
}
