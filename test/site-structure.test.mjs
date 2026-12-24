import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const pages = [
  {
    file: '../site/index.html',
    nav: ['#philosophy', '#see', '#name', '#start'],
    labels: ['Room I —', 'Room II —', 'Room III —', 'Room IV —'],
  },
  {
    file: '../site/ko/index.html',
    nav: ['#philosophy', '#see', '#name', '#start'],
    labels: ['제1전시실', '제2전시실', '제3전시실', '제4전시실'],
  },
];

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const all = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]);

for (const { file, nav, labels } of pages) {
  const html = read(file);
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'));
  const startAt = main.indexOf('id="start"');
  const before = html.slice(0, html.indexOf('id="start"'));
  const start = main.slice(startAt);

  test(`${file}: rooms and their order`, () => {
    const sections = all(main, /<section\b([^>]*)>/g)
      // The curating acts are nested in the curating experience, not parts of the page.
      .filter((attributes) => !attributes.includes('class="act"'))
      .map((attributes) => /id="([^"]+)"/.exec(attributes)?.[1] ?? /class="([^"]+)"/.exec(attributes)[1]);
    assert.deepEqual(sections, ['hero', 'philosophy', 'curate', 'show', 'see', 'name', 'start']);

    const numbered = all(main, /class="label"[^>]*>([^<]+)</g)
      .filter((label) => /^(Room |제\d전시실)/.test(label));
    assert.equal(numbered.length, labels.length);
    numbered.forEach((label, index) => assert.ok(label.startsWith(labels[index]), label));
  });

  test(`${file}: navigation links follow the rooms`, () => {
    const links = /<span class="sections">([\s\S]*?)<\/span>/.exec(html)[1];
    assert.deepEqual(all(links, /href="([^"]+)"/g), nav);
  });

  test(`${file}: nothing about places to use GUSTA comes before the start room`, () => {
    const hero = /<section class="hero">([\s\S]*?)<\/section>/.exec(main)[1];
    assert.deepEqual(all(hero, /href="([^"]+)"/g), ['#start', '#philosophy']);
    assert.doesNotMatch(before, /marketplace\.visualstudio|npmjs\.com|\bnpm\b|Marketplace|hyper-setup|docs\/cli\.md|README|<code\b|Yammy/);
  });

  test(`${file}: the start room lists the places, then the entry skills, then the permission note`, () => {
    assert.deepEqual(all(start, /<li id="([^"]+)"/g), ['cli-skills', 'vscode', 'terminal', 'hyper']);
    const order = ['class="exhibits screens"', 'class="skills"', 'class="note"'].map((mark) => start.indexOf(mark));
    assert.ok(order.every((at) => at >= 0), String(order));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    assert.deepEqual(all(start.slice(order[1]), /<h3>([^<]+)<\/h3>/g), ['GUSTA', 'Yammy']);
    assert.match(start.slice(order[2]), /^class="note"(?:(?!<\/p>)[\s\S])*<\/p>\s*<\/div>\s*<\/section>\s*$/);
  });
}
