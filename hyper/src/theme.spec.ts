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
  ...['ink', 'muted', 'accent', 'warning', 'positive'].flatMap((text) => ['canvas', 'panel', 'raised'].map((surface) => [text, surface])),
  ['on-accent', 'accent'],
  ['on-accent', 'positive'],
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

it('names the text, spacing and control sizes as tokens and widens the shell from 768 px', () => {
  const sizes = {
    'text-body': '0.875rem', 'leading-body': '1.5', 'text-small': '0.75rem', 'text-title': '1rem', 'text-heading': '1.25rem',
    spacing: '0.25rem', 'size-header': '2.75rem', 'size-target': '2.25rem', 'size-icon': '1.125rem',
    'space-bubble-y': '0.5rem', 'space-bubble-x': '0.75rem', 'space-tools': '0.25rem', 'input-lines-max': '6', measure: '68ch', 'shell-max': '430px',
  };
  const block = theme.match(/@theme \{([^}]*)\}/)?.[1] ?? '';
  const stated = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]));
  expect(stated).toMatchObject(sizes);
  expect(theme).toMatch(/@media \(width >= 768px\) \{ :root \{ --shell-max: 760px; \} \}/);
  expect(theme).not.toMatch(/(?:html|:root)\s*\{[^}]*font-size:/);
});

const rule = (selector: string) => theme.split('\n').find((line) => line.trimStart().startsWith(`${selector} {`)) ?? '';

it.each([
  ['body', ['text-body', 'leading-body']],
  ['button, input, textarea', ['min-height: var(--size-target);']],
  ['input, textarea, select', ['font-size: var(--text-body);']],
  ['.conversation-heading', ['min-height: var(--size-header);']],
  ['.conversation-heading h1', ['text-title']],
  ['.conversation-heading p', ['text-small']],
  ['.conversation-heading button', ['w-(--size-target)', 'var(--size-icon)']],
  ['.message, .chat-card', ['px-(--space-bubble-x)', 'py-(--space-bubble-y)']],
])('sizes %s from the tokens', (selector, parts) => {
  for (const part of parts) expect(rule(selector)).toContain(part);
});

it('states no text or control size of its own and keeps no px floor', () => {
  expect(theme).not.toMatch(/(?<![\w-])text-(?:xs|sm|base|lg|[2-9]?xl)(?![\w-])/);
  expect(theme).not.toMatch(/(?<![\w-])(?:min-h|w|h|size)-11(?![\w-])/);
  expect(theme).not.toMatch(/(?<![\w-])(?:min-height|height|font-size):[^;}]*\dpx/);
});

it('caps message text by the line length and the shell by its width', () => {
  expect(rule('.message, .chat-card')).toContain('max-width: var(--measure)');
  expect(rule('.owner-message')).toContain('var(--measure)');
  expect(theme).toMatch(/\.shell \{\s*@apply [^;]*max-w-\(--shell-max\)/);
});

it('keeps the empty input box within 6rem and its tools at the token sizes', () => {
  const rem = (name: string) => Number(token(name)!.match(/^([\d.]+)rem$/)![1]);
  const box = rule('.composer');
  expect(box).toMatch(/ border border-edge .* p-\(--space-tools\);/);
  expect(rule('.tool')).toContain(' size-(--size-target) ');
  expect(rule('.tool-row')).toContain('gap-(--space-tools)');
  expect(rule('.icon')).toContain('size-(--size-icon)');
  expect(rule('.attachments button')).toContain('size-(--size-target)');
  const field = theme.match(/\.composer textarea \{([^}]*)\}/)![1];
  expect(field).toContain('border-0');
  expect(field).toContain('padding-block: calc((var(--size-target) - var(--text-body) * var(--leading-body)) / 2);');
  expect(field).toContain('max-height: calc(var(--size-target) + (var(--input-lines-max) - 1) * var(--text-body) * var(--leading-body));');
  // The padding makes one line exactly a tool high, if the text itself fits in that height.
  expect(rem('text-body') * Number(token('leading-body'))).toBeLessThanOrEqual(rem('size-target'));
  const border = 1 / 16;
  expect(2 * rem('size-target') + 2 * rem('space-tools') + 2 * border).toBeLessThanOrEqual(6);
});
