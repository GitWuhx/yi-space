import { build } from 'esbuild';
await build({
  entryPoints: ['src/main/index.ts', 'src/main/preload.ts', 'src/main/document-worker.ts'],
  outdir: 'dist/main',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  external: ['electron', 'electron-updater', 'pdf-parse', 'pdf-parse/*', 'pdfjs-dist/*', 'node-pty', 'imapflow', 'mailparser', 'nodemailer'],
  sourcemap: true,
});
