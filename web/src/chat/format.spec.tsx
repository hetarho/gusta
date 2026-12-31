// @vitest-environment node
import { readFileSync } from 'node:fs';
// @ts-expect-error jsdom ships no types.
import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { formatText } from './format';
import { Messages } from './Messages';
import { emptyConversation, type Message } from './reduce';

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

const html = (text: string) => renderToStaticMarkup(<>{formatText(text)}</>);
const drawn = (text: string) => html(text)
  .replace(/^.*?<table>/, '').replace(/<\/table>.*$/, '').replace(/ scope="col"/g, '');

it('gives a code block a copy button in the language of the client, and only with a copy action (ARCH-11)', () => {
  const draw = (lang: 'en' | 'ko') => new JSDOM(renderToStaticMarkup(<>{formatText('```sh\nnpm te', { copy: async () => true, lang })}</>)).window.document;
  const frame = draw('en').querySelector('.code-frame')!;
  expect([...frame.children].map(({ tagName }) => tagName)).toEqual(['PRE', 'BUTTON', 'SPAN']);
  expect(frame.querySelector('pre')!.innerHTML).toBe('<code>npm te</code>');
  expect(frame.querySelector('button')!.getAttribute('aria-label')).toBe('Copy code');
  expect(draw('ko').querySelector('button')!.getAttribute('aria-label')).toBe('코드 복사');
  expect(renderToStaticMarkup(<>{formatText('```sh\nnpm te', { fill: () => {} })}</>)).toBe('<pre><code>npm te</code></pre>');
});

it('nests a list by its indent, of either kind and also after an empty line', () => {
  expect(html('- a\n  - b\n    1. c\n    2. d\n  - e\n- f')).toBe(
    '<ul><li>a<ul><li>b<ol><li>c</li><li>d</li></ol></li><li>e</li></ul></li><li>f</li></ul>');
  expect(html('1. One\n\n   - x\n   - y\n2. Two')).toBe('<ol><li>One<ul><li>x</li><li>y</li></ul></li><li>Two</li></ol>');
  expect(html('- a\n\t- b\n\nAfter')).toBe('<ul><li>a<ul><li>b</li></ul></li></ul><p>After</p>');
  // A change of the mark at one depth begins another list, and one column alone is no depth.
  expect(html('- a\n1. b\n - c')).toBe('<ul><li>a</li></ul><ol><li>b</li></ol><ul><li>c</li></ul>');
});

it('steps the headings by their marks and keeps a quotation together, with its own inline marks', () => {
  expect(html('# One\n## Two\n### Three\n##### Five')).toBe('<h3>One</h3><h4>Two</h4><h5>Three</h5><h5>Five</h5>');
  expect(html('Said:\n> Keep the **wall**.\n>\n> Drop the rest.\n\nDone')).toBe(
    '<p>Said:</p><blockquote>Keep the <strong>wall</strong>.\n\nDrop the rest.</blockquote><p>Done</p>');
  expect(html('a > b')).toBe('<p>a &gt; b</p>');
});

it('draws a table as header and body cells, apart from the text around it and a plain dash line', () => {
  const output = html('Files:\n| Name |  Note  |\n|---|---|\n|  a  | **big** `x` |\n\nDone\n---');
  expect(output).toMatch(/^<p>Files:<\/p><div class="table-frame" role="group" aria-label="Name, Note" tabindex="0"><table>/);
  expect(output).toContain('<thead><tr><th scope="col">Name</th><th scope="col">Note</th></tr></thead>');
  expect(output).toContain('<tbody><tr><td>a</td><td><strong>big</strong> <code class="code-chip">x</code></td></tr></tbody>');
  expect(output).toMatch(/<\/table><\/div><p>Done\n---<\/p>$/);
});

it('draws rows of any length, filled with empty cells, and keeps every cell', () => {
  expect(drawn('a | b\n--|--\n1 |\n| 2 | 3 | 4 |\n||5|')).toBe(
    '<thead><tr><th>a</th><th>b</th><th></th></tr></thead><tbody><tr><td>1</td><td></td><td></td></tr>' +
    '<tr><td>2</td><td>3</td><td>4</td></tr><tr><td></td><td>5</td><td></td></tr></tbody>');
});

it('does not split a cell at an escaped pipe or a pipe in inline code', () => {
  expect(drawn('| a \\| b | `c|d` |\n|---|---|\n| `e\\|f` | g\\|')).toBe(
    '<thead><tr><th>a | b</th><th><code class="code-chip">c|d</code></th></tr></thead>' +
    '<tbody><tr><td><code class="code-chip">e|f</code></td><td>g|</td></tr></tbody>');
});

it('aligns a column as the rule line marks it', () => {
  expect(drawn('|a|b|c|d|\n|:--|:-:|--:|---|')).toBe('<thead><tr><th style="text-align:left">a</th>' +
    '<th style="text-align:center">b</th><th style="text-align:right">c</th><th>d</th></tr></thead><tbody></tbody>');
});

it('keeps a line with pipes and no rule line under it as a paragraph', () => {
  expect(html('| a | b |\n| 1 | 2 |')).toBe('<p>| a | b |\n| 1 | 2 |</p>');
});

it('scrolls a wide table in its own frame and breaks no word', () => {
  const theme = readFileSync(new URL('../theme.css', import.meta.url), 'utf8');
  const frame = theme.match(/^ *\.table-frame \{([^}]*)\}/m)?.[1] ?? '';
  for (const rule of ['max-w-full', 'overflow-x-auto', 'overflow-wrap: normal;', 'word-break: keep-all;']) {
    expect(frame).toContain(rule);
  }
});

it('draws kept text that ends inside a table or a code block without breaking the messages after it', () => {
  const messages = [
    { who: 'assistant', text: '| Name | State |\n| --- | --- |\n| first | do', ended: 'stopped' as const },
    { who: 'user', text: 'Next' },
    { who: 'assistant', text: 'Run this:\n\n```sh\nnpm te', ended: 'failed' as const },
    { who: 'user', text: 'After' },
    { who: 'assistant', text: '**Done**' },
  ];
  const html = renderToStaticMarkup(<Messages conversation={{ ...emptyConversation, messages }} actions={{}}
    lang="en" online withdraw={() => {}} />);
  const articles = html.split('</article>').slice(0, -1);
  expect(articles).toHaveLength(5);
  expect(articles[0]).toMatch(/<table>.*<td>do<\/td>.*<\/table><\/div><div class="passed-mark ended-mark">Stopped/);
  expect(articles[2]).toMatch(/<pre><code>npm te<\/code><\/pre><div class="passed-mark ended-mark">Failed/);
  expect(articles[1]).toContain('<p>Next</p>');
  expect(articles[4]).toContain('<strong>Done</strong>');
});

it('stands a message of the planning agent on the owner\'s side with its name, and never as the owner\'s answer (ARCH-51)', () => {
  const messages = [
    { who: 'assistant', text: 'Which one?', choices: ['A', 'B'] }, { who: 'user', text: 'A', author: 'planner' as const },
  ];
  const draw = (lang: 'en' | 'ko', more: Message[] = []) => new JSDOM(renderToStaticMarkup(<Messages lang={lang} online actions={{}}
    withdraw={() => {}} choose={() => {}} conversation={{ ...emptyConversation, messages: [...messages, ...more] }} />)).window.document;
  const page = draw('en');
  const planned = page.querySelector('.planner-message')!;
  expect(planned.classList.contains('owner-message')).toBe(true);
  expect(planned.getAttribute('aria-label')).toBe('planning agent');
  expect(planned.firstElementChild!.textContent).toBe('planning agent');
  expect(draw('ko').querySelector('.planner-message')!.getAttribute('aria-label')).toBe('기획 에이전트');
  expect(page.querySelector('.chosen')).toBeNull();
  expect([...page.querySelectorAll('.choices button')].every((button) => !button.hasAttribute('disabled'))).toBe(true);
  // The owner's own answer behind it is the one that is shown.
  const answered = draw('en', [{ who: 'user', text: 'B' }]);
  expect(answered.querySelector('.chosen')!.textContent).toContain('B');
  expect(answered.querySelectorAll('.planner-mark')).toHaveLength(1);
  // A later question with the same options closes the first: the owner's answer is of the later one alone.
  const again = draw('en', [{ who: 'assistant', text: 'And now?', choices: ['A', 'B'] }, { who: 'user', text: 'A' }]);
  expect([...again.querySelectorAll('.choices')].map((list) => list.querySelectorAll('.chosen').length)).toEqual([0, 1]);
  expect(answered.querySelector('.owner-message:not(.planner-message)')!.getAttribute('aria-label')).toBe('You');
});

it('stands a line of the server to the coordinator where its other lines stand, and as nobody\'s message', () => {
  const page = new JSDOM(renderToStaticMarkup(<Messages lang="en" online actions={{}} withdraw={() => {}} choose={() => {}}
    conversation={{ ...emptyConversation, messages: [{ who: 'user', text: 'Write the request', author: 'server' }] }} />)).window.document;
  const line = page.querySelector('.message')!;
  expect([line.className, line.getAttribute('aria-label'), line.querySelector('.planner-mark')]).toEqual(['message', 'Coordinator', null]);
});

it('places known details once below choices, with the time last and no dangling separators', () => {
  const at = '2026-01-01T10:00:00.000Z';
  const answerDetails = { tool: 'claude', model: 'opus 5.6 [1m]', effort: 'high' };
  const messages = [
    { who: 'assistant', text: 'Choose', choices: ['A'], at, answerDetails },
    { who: 'user', text: 'A', answerDetails }, { who: 'assistant', text: 'Notice', server: true as const, answerDetails },
    { who: 'assistant', text: 'Done', answerDetails: { model: 'gpt-5.4' } },
  ];
  const page = new JSDOM(renderToStaticMarkup(<Messages lang="en" online actions={{}} choose={() => {}} withdraw={() => {}}
    conversation={{ ...emptyConversation, messages, partial: 'Writing' }} />)).window.document;
  const rows = page.querySelectorAll('.answer-time');
  expect(rows).toHaveLength(2);
  expect(rows[0].previousElementSibling.classList.contains('choices')).toBe(true);
  const label = 'claude · opus 5.6 [1m] · high';
  expect(rows[0].querySelector('span').title).toBe(label);
  expect(rows[0].textContent).toBe(label + ' · ' + rows[0].querySelector('time').textContent);
  expect(rows[1].textContent).toBe('gpt-5.4');
});
