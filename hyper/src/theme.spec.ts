// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const theme = readFileSync(new URL('./theme.css', import.meta.url), 'utf8');

// WCAG 2 relative luminance of a 6-digit hex token.
function luminance(name: string) {
  const hex = theme.match(new RegExp(`--color-${name}:\\s*#([\\da-fA-F]{6});`))?.[1];
  if (!hex) throw new Error(`--color-${name} is not a 6-digit hex token`);
  const [r, g, b] = [0, 2, 4].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (a: string, b: string) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};

const drawnOn = [
  ...['ink', 'muted', 'accent', 'warning'].flatMap((text) => ['canvas', 'panel', 'raised'].map((surface) => [text, surface])),
  ['on-accent', 'accent'],
];

it.each(drawnOn)('keeps %s text readable on %s (WCAG AA)', (text, surface) => {
  expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5);
});

const token = (name: string) => theme.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1];
const faces = [...theme.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => ({
  family: body.match(/font-family:\s*'([^']+)'/)?.[1],
  file: body.match(/url\('([^']+)'\)/)?.[1] ?? '',
  swaps: /font-display:\s*swap;/.test(body),
}));

it.each([['font-sans', 'pretendard'], ['font-mono', 'jetbrains-mono']])('draws --%s with the bundled %s first', (name, licence) => {
  const family = token(name)?.match(/^"([^"]+)"/)?.[1];
  const own = faces.filter((face) => face.family === family);
  expect(own.length).toBeGreaterThan(0);
  for (const face of own) {
    expect(face.swaps).toBe(true);
    expect(face.file).toMatch(/^\.\.\/node_modules\/.+\.woff2$/);
    expect(existsSync(new URL(face.file, import.meta.url))).toBe(true);
  }
  const text = readFileSync(new URL(`../public/fonts/${licence}-OFL.txt`, import.meta.url), 'utf8');
  expect(text).toContain('SIL OPEN FONT LICENSE Version 1.1');
});

it('sets the reading sizes as tokens and widens the shell from 768 px', () => {
  expect(['text-body', 'leading-body', 'measure', 'shell-max'].map(token)).toEqual(['1rem', '1.6', '68ch', '430px']);
  expect(theme).toMatch(/@media \(width >= 768px\) \{ :root \{ --shell-max: 760px; \} \}/);
  expect(theme).toMatch(/body \{ @apply [^;]*\btext-body leading-body\b/);
});

it('caps message text by the line length and the shell by its width', () => {
  const rule = (selector: string) => theme.split('\n').find((line) => line.trimStart().startsWith(`${selector} {`)) ?? '';
  expect(rule('.message, .chat-card')).toContain('max-width: var(--measure)');
  expect(rule('.owner-message')).toContain('var(--measure)');
  expect(theme).toMatch(/\.shell \{\s*@apply [^;]*max-w-\(--shell-max\)/);
});
