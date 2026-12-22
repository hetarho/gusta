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

it('retains source numbering across blocks and reads indented fences', () => {
  const text = ['1. First', '', '2. Second', '   ```txt', '   body', '   ```', '3. Third', '7. Seventh'].join('\n');
  const html = renderToStaticMarkup(<>{formatText(text)}</>);
  expect(html).toContain('<ol start="2"><li>Second</li></ol>');
  expect(html).toContain('<pre><code>   body</code></pre>');
  expect(html).toContain('<ol start="3"><li>Third</li><li value="7">Seventh</li></ol>');
});

it('lets repeated Markdown markers count sequentially', () => {
  const html = renderToStaticMarkup(<>{formatText('1. First\n1. Second\n1. Third')}</>);
  expect(html).toBe('<ol><li>First</li><li>Second</li><li>Third</li></ol>');
});

it('keeps a table as written in its own paragraph, apart from a plain dash line', () => {
  const html = renderToStaticMarkup(<>{formatText('Files:\n| a | b |\n|---|---|\n| 1 | 2 |\n\nDone\n---')}</>);
  expect(html).toBe('<p>Files:</p><p>| a | b |\n|---|---|\n| 1 | 2 |</p><p>Done\n---</p>');
});
