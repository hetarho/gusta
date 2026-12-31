import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FILE_DRAFT_BUILD_SUFFIX } from './src/app/client-build.ts';

// Everything the bundle is made of. The bundle holds its own name, so the name cannot be a hash of the bundle.
const SOURCES = ['index.html', 'package-lock.json', 'vite.config.ts', 'public', 'src', '../src/web-contract.json', '../src/web-catalog.json',
  '../src/yammy-command.mjs'];

function filesOf(name: string): string[] {
  const url = new URL(name, import.meta.url);
  return statSync(url).isDirectory() ? readdirSync(url).sort().flatMap((entry) => filesOf(`${name}/${entry}`)) : [name];
}

/** `gusta <version> <hash>`: another client of the same version has another name. */
export function buildName() {
  const hash = createHash('sha256');
  for (const file of SOURCES.flatMap(filesOf)) {
    const bytes = readFileSync(fileURLToPath(new URL(file, import.meta.url)));
    hash.update(`${file}\0${bytes.length}\0`).update(bytes);
  }
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return `gusta ${version} ${hash.digest('hex').slice(0, 12)}${FILE_DRAFT_BUILD_SUFFIX}`;
}
