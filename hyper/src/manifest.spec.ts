// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, expect, it } from 'vitest';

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
