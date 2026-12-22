// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { formatText } from './format';

it('renders text blocks and link labels while keeping markup inert', () => {
  const input = [
    '# Heading', '', 'A **bold** paragraph with `code` and [label](https://example.test).',
    '', '- first', '- second', '', '1. another', '', '```js', '<script>', '```',
    '', '<script>alert(1)</script>',
  ].join('\n');
  const html = renderToStaticMarkup(<>{formatText(input)}</>);
  for (const token of ['<h3>', '<p>', '<strong>', '<code', '<pre>', '<ul>', '<ol>', 'label', '&lt;script&gt;']) {
    expect(html).toContain(token);
  }
  for (const token of ['<script>', '<a ', 'example.test']) expect(html).not.toContain(token);
});
