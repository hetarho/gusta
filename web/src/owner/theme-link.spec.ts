// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import contract from '@contract';

it('loads the owner theme first in the body, after everything the head loads', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const [head, body] = html.split(/<body>\s*/);
  expect(head).not.toContain(contract.assets.ownerTheme);
  // `vite-ignore` keeps the build from bundling a file that only the server has.
  expect(body!.startsWith(`<link rel="stylesheet" href="${contract.assets.ownerTheme}" vite-ignore />`)).toBe(true);
});
