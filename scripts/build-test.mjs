import { build } from 'esbuild';
await build({
  entryPoints: ['src/main/runtime/codex-runtime.ts'],
  outfile: 'dist-test/codex-runtime.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
});
