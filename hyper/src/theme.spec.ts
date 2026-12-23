// @vitest-environment node
import { readFileSync } from 'node:fs';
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
