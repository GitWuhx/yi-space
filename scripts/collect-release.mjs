import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const source = resolve(root, pkg.build.directories.output.replaceAll('${version}', pkg.version));
const destination = join(root, 'release', pkg.version);
const installer = `YiSpace-${pkg.version}-x64-setup.exe`;
// Copy the manifest last, after both download files are ready.
const files = [installer, `${installer}.blockmap`, 'latest.yml'];

for (const name of files) {
  const file = await stat(join(source, name));
  if (!file.isFile() || file.size === 0) throw new Error(`Missing or empty release artifact: ${name}`);
}

await mkdir(destination, { recursive: true });
for (const name of files) {
  await copyFile(join(source, name), join(destination, name));
}

console.log(`\nRelease files: ${destination}`);
for (const name of files) console.log(`  ${name}`);
