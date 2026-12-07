// Download fixed, openly licensed Lorelei illustrations. No service is used at runtime.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = new URL('../src/renderer/public/avatars/', import.meta.url);
mkdirSync(root, { recursive: true });
const common = {
  seed: 'YiSpace',
  size: '384',
  hairColor: '292c35',
  skinColor: 'fae5d5',
  mouth: 'happy04',
  eyes: 'variant13',
  eyebrows: 'variant05',
  nose: 'variant02',
  beardProbability: '0',
  frecklesProbability: '0',
  hairAccessoriesProbability: '0',
  earringsProbability: '0',
  glassesProbability: '0',
  glassesColor: '454a59',
};
const roles = {
  engineer: { hair: 'variant02', backgroundColor: 'dce8ed', glasses: 'variant03', glassesProbability: '100' },
  qa: {
    hair: 'variant29',
    backgroundColor: 'e3eadd',
    eyes: 'variant09',
    glasses: 'variant01',
    glassesProbability: '100',
  },
  product: { hair: 'variant04', backgroundColor: 'f0e5d2' },
  design: {
    hair: 'variant45',
    backgroundColor: 'e7e1ef',
    eyes: 'variant09',
    earringsProbability: '100',
    earrings: 'variant01',
    earringsColor: '9d8261',
  },
  boss: { hair: 'variant01', backgroundColor: 'dfe4ed' },
  companion: { hair: 'variant37', backgroundColor: 'f1e1e4', eyes: 'variant09' },
  finance: {
    hair: 'variant03',
    hairColor: '626268',
    backgroundColor: 'e8e3da',
    glasses: 'variant03',
    glassesProbability: '100',
  },
};
const sources = [];
for (const [role, options] of Object.entries(roles)) {
  const url = 'https://api.dicebear.com/9.x/lorelei/svg?' + new URLSearchParams({ ...common, ...options });
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`${role}: HTTP ${response.status}`);
  const svg = await response.text();
  if (!svg.includes('<svg') || /<(?:script|foreignObject|image)\b|\son\w+\s*=|(?:href|src)\s*=/i.test(svg))
    throw new Error(`${role}: expected a self-contained SVG illustration`);
  writeFileSync(new URL(`${role}.svg`, root), svg);
  sources.push(`| ${role}.svg | [Fixed artwork URL](${url}) |`);
  console.log(`Saved ${fileURLToPath(new URL(`${role}.svg`, root))}`);
}
writeFileSync(
  new URL('../assets/licenses/avatar-credits.md', import.meta.url),
  `# Built-in cartoon avatars

The seven bundled SVG avatars use **Lorelei**, designed by **Lisa Wischofsky**, via DiceBear 9.x.

- Original artwork: https://www.figma.com/community/file/1198749693280469639
- Artist: https://www.instagram.com/lischi_art/
- Artwork license: [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)
- Style metadata: https://github.com/dicebear/dicebear/blob/9.x/packages/%40dicebear/lorelei/src/index.ts
- Retrieved: ${new Date().toISOString().slice(0, 10)}

Fixed hair, facial features, accessories and muted colors were selected for each fictional AI role.
The app loads these bundled images locally and never calls DiceBear at runtime.
Re-download the selected illustrations with \`node scripts/refresh-avatar-assets.mjs\`.

| Local file | Source |
| --- | --- |
${sources.join('\n')}
`,
);
