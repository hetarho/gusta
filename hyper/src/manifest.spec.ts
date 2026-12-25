// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import contract from '@contract';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, expect, it } from 'vitest';
import type { Room } from './api/transport';
import { ExternalEnter } from './screens/ExternalEnter';
import { Home } from './screens/Home';
import { Lobby } from './screens/Lobby';
import { Pair } from './screens/Pair';

const built = (name: string) => readFileSync(new URL(`../dist/${name}`, import.meta.url));
const theme = readFileSync(new URL('./theme.css', import.meta.url), 'utf8');
const token = (name: string) => theme.match(new RegExp(`--color-${name}:\\s*([^;]+);`))?.[1];

// `npm run check` runs the specs before its own build, so this one builds first.
beforeAll(() => {
  execFileSync(process.execPath, [fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url)), 'build'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), env: { ...process.env, NODE_ENV: 'production' }, stdio: 'pipe',
  });
}, 120_000);

it('ships a web app manifest that installs to the home screen', () => {
  const manifest = JSON.parse(built('manifest.webmanifest').toString('utf8'));
  expect(manifest).toMatchObject({ name: 'GUSTA Hyper', short_name: 'GUSTA', start_url: './', display: 'standalone' });
  // The phone reads these outside the stylesheet, so they are copies of the surface tokens.
  expect(manifest.background_color).toBe(token('canvas'));
  expect(manifest.theme_color).toBe(token('panel'));
  expect(manifest.icons.map(({ sizes }: { sizes: string }) => sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
  for (const { src, sizes, type } of manifest.icons) {
    const png = built(src);
    expect(type).toBe('image/png');
    // Width and height of the PNG header.
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(sizes);
  }
  const html = built('index.html').toString('utf8');
  expect(html).toContain('<link rel="manifest" href="./manifest.webmanifest" />');
  expect(html).toContain(`<meta name="theme-color" content="${token('panel')}" />`);
});

it('lets the text size setting of the device and the browser scale the page', () => {
  const html = built('index.html').toString('utf8');
  expect(html).toContain('<meta name="text-scale" content="scale" />');
  expect(html).toContain('interactive-widget=resizes-content');
});

const none = () => {};
const home = (rooms: Room[]) => createElement(Home, {
  lang: 'en', rooms, screens: [], unread: {}, latestNotice: '', navigate: none, external: null, logout: async () => true,
});

it.each([
  ['the pairing page', 'photo-entry', createElement(Pair, { lang: 'en', error: null, busy: false, onPair: none })],
  ['the external page', 'photo-entry', createElement(ExternalEnter, { lang: 'en', mode: { state: 'none', notice: null, error: null, entering: false } as never, onEnter: none })],
  ['an empty room list', 'photo-empty', home([])],
])('puts a photograph on %s, in an empty box of its own', (_, name, screen) => {
  const html = renderToStaticMarkup(screen);
  // Nothing is drawn inside or over it, and no <img> can break.
  expect(html).toContain(`<div class="photo ${name}" aria-hidden="true"></div>`);
  expect(html).not.toContain('<img');
});

it('shows no photograph at the top of the lobby', () => {
  const lobby = createElement(Lobby, { lang: 'en', notices: [], unread: [], read: none, open: none });
  expect(renderToStaticMarkup(lobby)).toBe('');
});

it('shows no photograph under the rows of a room list that has rooms', () => {
  expect(renderToStaticMarkup(home([{ id: 'a', name: 'A', state: 'idle', status: 'idle' } as unknown as Room]))).not.toContain('photo');
});

const walls = () => readdirSync(new URL('../dist/walls/', import.meta.url));

it('ships the photographs, the wall tile and the cornice of each theme, one paper grain and the pieces, named by content and in a phone size', () => {
  const stylesheet = readdirSync(new URL('../dist/assets/', import.meta.url)).find((file) => file.endsWith('.css'))!;
  const css = built(`assets/${stylesheet}`).toString('utf8');
  const named = [...css.matchAll(/--(photo-[a-z]+|tile-[a-z]+|cornice|piece-[a-z-]+):\s*url\(["']?([^"')]+)["']?\)/g)];
  // Two photographs, a tile and a cornice for each theme, the grain and six pieces for all, and every one a different file.
  expect(named).toHaveLength(4 * contract.themes.names.length + 1 + 6);
  expect(named.map(([, , url]) => url.split('/').pop()).sort()).toEqual(walls().sort());
  for (const name of contract.themes.names) {
    expect(walls().filter((file) => file.includes(`-${name}.`)).map((file) => file.split('-')[0]).sort())
      .toEqual(['cornice', 'hall', 'start', 'wall']);
  }
  for (const file of walls()) {
    const bytes = built(`walls/${file}`);
    // The server caches these for good, so a changed image must change its name.
    expect(file.split('.')[1]).toBe(createHash('sha256').update(bytes).digest('hex').slice(0, 8));
    const piece = /^(?:frame|plate|ticket(?:-lit|-dim)?|gilt-cap)\./.test(file);
    if (piece) expect(bytes.length).toBeLessThan(4 * 1024);
    if (piece && file.endsWith('.svg')) {
      // An image in border-image reads nothing of the page and fetches nothing: a drawing holds its own colours.
      expect(bytes.toString('utf8')).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="120" height="120"/);
      expect(bytes.toString('utf8')).not.toMatch(/currentColor|var\(|href|<style|<script/);
      continue;
    }
    expect(file).toMatch(/\.webp$/);
    expect(bytes.toString('latin1', 8, 12)).toBe('WEBP');
    expect(bytes.length).toBeLessThan((/^(?:hall|start)-/.test(file) ? 64 : 40) * 1024);
  }
  // The outset of the lamp comes out of the build as it was written: it is what keeps the light out of the scroll length.
  expect(css).toMatch(/\.chat-scroll:{1,2}before\{[^}]*border-image:var\(--light-air\) 0 fill \/ 0 \/ 0 0 12rem 0;/);
  // Neither do the pieces lose their widths, or a part that must have no frame its `none`.
  expect(css).toMatch(/border-image:var\(--piece-frame\) 24 ?\/ ?8px[;}]/);
  for (const piece of ['plate', 'ticket']) expect(css).toMatch(new RegExp(`border-image:var\\(--piece-${piece}\\) 24 fill ?/ ?8px[;}]`));
  expect(css).not.toMatch(/border-image(?:-source)?:\s*[;}]/);
  // The client has no offline mode: the service worker keeps none of them.
  expect(built('sw.js').toString('utf8')).not.toMatch(/walls|webp|caches\./);
});

// jsdom applies no stylesheet: the rules are read as they are built from.
it('draws a photograph only in the box of the entry pages and of an empty list, none in an empty conversation', () => {
  const uses = [...theme.matchAll(/^ *([^\n{]+?) \{[^}]*var\(--photo-([a-z]+)\)/gm)].map(([, selector, name]) => `${selector} ${name}`);
  expect(uses).toEqual(['.photo-entry entry', '.photo-empty empty']);
});
