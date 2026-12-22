// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('does not use raw HTML rendering in application source', () => {
  const root = new URL('./', import.meta.url);
  const forbidden = ['dangerously', 'SetInnerHTML'].join('');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' });
  const matches = files.filter((file) =>
    /\.[jt]sx?$/.test(file) && readFileSync(new URL(file, root), 'utf8').includes(forbidden),
  );
  expect(matches).toEqual([]);
});
