// Tarball gate: `npm pack` ships exactly these files, stays small, and installs
// nothing else. Nothing can leak by accident: a new file must be added here.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const expected = [
  'CHANGELOG.md',
  'LICENSE',
  'README.md',
  'index.d.mts',
  'index.d.ts',
  'index.js',
  'index.mjs',
  'package.json',
];
const output = execSync('npm pack --dry-run --json --ignore-scripts', { encoding: 'utf8' });
const [{ files, size, unpackedSize }] = JSON.parse(output);
const paths = files.map((file) => file.path).sort();

const problems = [];
for (const path of paths) if (!expected.includes(path)) problems.push(`unexpected file: ${path}`);
for (const path of expected) if (!paths.includes(path)) problems.push(`missing file: ${path}`);
if (size > 10_000) problems.push(`too large: ${size} bytes packed`);

const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
for (const key of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
  if (manifest[key]) problems.push(`the package must install nothing: ${key}`);
}
for (const script of ['preinstall', 'install', 'postinstall', 'prepare']) {
  if (manifest.scripts[script]) problems.push(`no script may run at install: ${script}`);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`tarball ok: ${paths.length} files, ${size} bytes packed, ${unpackedSize} unpacked`);
