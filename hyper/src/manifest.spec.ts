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
import { Lobby, LobbyRecord } from './screens/Lobby';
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
  ['the top of the lobby', 'photo-lobby', createElement(Lobby, { lang: 'en', notices: [], unread: [], read: none, open: none })],
  ['an empty room list', 'photo-empty', home([])],
])('puts a photograph on %s, in an empty box of its own', (_, name, screen) => {
  const html = renderToStaticMarkup(screen);
  // Nothing is drawn inside or over it, and no <img> can break.
  expect(html).toContain(`<div class="photo ${name}" aria-hidden="true"></div>`);
  expect(html).not.toContain('<img');
});

it('shows no photograph under the rows of a room list that has rooms', () => {
  expect(renderToStaticMarkup(home([{ id: 'a', name: 'A', state: 'idle', status: 'idle' } as unknown as Room]))).not.toContain('photo');
});

const walls = () => readdirSync(new URL('../dist/walls/', import.meta.url));

it('ships a photograph of each composition and a wall tile for each theme, named by its content and in a phone size', () => {
  const stylesheet = readdirSync(new URL('../dist/assets/', import.meta.url)).find((file) => file.endsWith('.css'))!;
  const css = built(`assets/${stylesheet}`).toString('utf8');
  const named = [...css.matchAll(/--(photo-(?:entry|lobby|empty)|tile-(?:wall|paper)):\s*url\(["']?([^"')]+)["']?\)/g)];
  // Three photographs and the wall tile for each theme, and one paper grain for all: every one a different file.
  expect(named).toHaveLength(4 * contract.themes.names.length + 1);
  expect(named.map(([, , url]) => url.split('/').pop()).sort()).toEqual(walls().sort());
  for (const name of contract.themes.names) {
    expect(walls().filter((file) => file.includes(`-${name}.`))).toHaveLength(4);
  }
  for (const file of walls()) {
    const bytes = built(`walls/${file}`);
    // The server caches these for good, so a changed photograph must change its name.
    expect(file.split('.')[1]).toBe(createHash('sha256').update(bytes).digest('hex').slice(0, 8));
    expect(file).toMatch(/\.webp$/);
    expect(bytes.toString('latin1', 8, 12)).toBe('WEBP');
    expect(bytes.length).toBeLessThan(64 * 1024);
  }
  // The client has no offline mode: the service worker keeps none of them.
  expect(built('sw.js').toString('utf8')).not.toMatch(/walls|webp|caches\./);
});

// jsdom applies no stylesheet: the rules are read as they are built from.
it('draws the photograph of an empty conversation only where there is no message and no card', () => {
  expect(theme).toContain('.chat-scroll:has(> .message-list:empty:only-child)::after { content: ""; }');
  // What that selector reads: a conversation with nothing in it is one empty list.
  expect(renderToStaticMarkup(createElement(LobbyRecord, { lang: 'en', readable: true })))
    .toBe('<div class="chat-scroll"><div class="message-list"></div></div>');
});
