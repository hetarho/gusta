// @vitest-environment node
// What a browser already holds keeps its name. WEB-59 lists every key, and a new one starts there. The build before
// this one and the build after it read the same browser in turn, and the text being typed goes from one to the other
// over a reload. A second name would go stale while the other build writes.
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** The last two are followed by the name of a stream. */
const KEPT = [
  'hyper:theme', 'hyper:language', 'hyper:conversations-read', 'hyper:notices-read', 'hyper:upgrade-closed',
  'hyper:reloaded-for', 'hyper:handover', 'hyper:shown:', 'hyper:seen:',
];
/** Keys introduced for Status tabs and drafts with files. */
const ADDED = ['gusta:status-tab', 'gusta:file-drafts'];

const client = new URL('../../', import.meta.url);
const sources = ['src', 'public'].flatMap((folder) =>
  readdirSync(new URL(`${folder}/`, client), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.[jt]sx?$/.test(file) && !/\.spec\./.test(file))
    .map((file) => readFileSync(new URL(`${folder}/${file}`, client), 'utf8')));

// The fixed text a key starts with. A key given by the name of a constant or a function is looked up, in its own module
// first. One that cannot be read stands as it is written, so that it fails the comparison.
function keyOf(argument: string, source: string) {
  const name = /^\w+/.exec(argument)?.[0];
  const given = name
    ? new RegExp(`\\bconst ${name} = (?:\\(.*\\) => )?(.*)`).exec([source, ...sources].join('\n'))?.[1] ?? '' : argument;
  return /^(['"`])(.*?)(?:\1|\$\{)/.exec(given)?.[2] ?? argument;
}

// Every key a module gives to the storage, by itself or through a helper of its own that passes its `key` on.
function keysIn(source: string) {
  const helpers = [...source.matchAll(/^( *)function (\w+)\(key: string[^]*?\n\1\}/gm)]
    .filter(([helper]) => /Item\(key\b/.test(helper));
  const calls = ['getItem', 'setItem', 'removeItem', ...helpers.map(([, , name]) => name)].join('|');
  return [...helpers.reduce((rest, [helper]) => rest.replace(helper, ''), source)
    .matchAll(new RegExp(`\\b(?:${calls})\\(([^,)]+)`, 'g'))].map(([, argument]) => keyOf(argument, source));
}

it('reads and writes the keys a browser already holds, and no other', () => {
  expect([...new Set(sources.flatMap(keysIn))].sort()).toEqual([...KEPT, ...ADDED].sort());
});

it('keeps the view of a history entry in one field', () => {
  const fields = sources.flatMap((source) => [
    ...[...source.matchAll(/\b(?:push|replace)State\(\{([^}]*)\}/g)]
      .flatMap(([, state]) => state.split(',').map((field) => field.split(':')[0].trim())),
    ...[...source.matchAll(/\bhistory\.state\??\.(\w+)/g)].map(([, field]) => field),
  ]);
  expect([...new Set(fields)]).toEqual(['hyperView']);
});
