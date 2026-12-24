import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const pages = [
  {
    file: '../site/index.html',
    nav: ['#philosophy', '#see', '#name', '#start'],
    labels: ['Room I —', 'Room II —', 'Room III —', 'Room IV —'],
    needs: {
      'cli-skills': ['Git', 'Node.js 20+'],
      vscode: ['VS Code 1.106+', '#remote-ssh-wsl-and-dev-containers'],
      terminal: ['Git', 'Node.js 20+'],
      hyper: ['Linux server with systemd', 'Node.js 20+'],
    },
  },
  {
    file: '../site/ko/index.html',
    nav: ['#philosophy', '#see', '#name', '#start'],
    labels: ['제1전시실', '제2전시실', '제3전시실', '제4전시실'],
    needs: {
      'cli-skills': ['Git', 'Node.js 20 이상'],
      vscode: ['VS Code 1.106 이상', '#remote-ssh-wsl-and-dev-containers'],
      terminal: ['Git', 'Node.js 20 이상'],
      hyper: ['systemd가 있는 Linux 서버', 'Node.js 20 이상'],
    },
  },
];

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const all = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]);

const places = ['cli-skills', 'vscode', 'terminal', 'hyper'];
const radios = ['place-skills', 'place-vscode', 'place-terminal', 'place-hyper'];

test('the hyper picture is a 1920 by 1080 PNG', () => {
  const png = readFileSync(new URL('../site/assets/img/gusta-hyper.png', import.meta.url));
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  // The IHDR chunk comes first: width and height follow the signature, its length and its name.
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1920, 1080]);
});

for (const { file, nav, labels, needs } of pages) {
  const html = read(file);
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'));
  const startAt = main.indexOf('id="start"');
  const before = html.slice(0, html.indexOf('id="start"'));
  const start = main.slice(startAt);

  test(`${file}: rooms and their order`, () => {
    const sections = all(main, /<section\b([^>]*)>/g)
      // The curating acts and the place panels are nested in a part of the page, not parts themselves.
      .filter((attributes) => !/class="(act|place)"/.test(attributes))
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
    const order = ['class="places"', 'class="skills"', 'class="note"'].map((mark) => start.indexOf(mark));
    assert.ok(order.every((at) => at >= 0), String(order));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    assert.deepEqual(all(start.slice(order[1]), /<h3>([^<]+)<\/h3>/g), ['GUSTA', 'Yammy']);
    assert.match(start.slice(order[2]), /^class="note"(?:(?!<\/p>)[\s\S])*<\/p>\s*<\/div>\s*<\/section>\s*$/);
  });
}

for (const { file, needs } of pages) {
  const html = read(file);
  const start = html.slice(html.indexOf('id="start"'), html.indexOf('</main>'));
  const panels = [...start.matchAll(/<section class="place" id="([^"]+)">([\s\S]*?)<\/section>/g)];

  test(`${file}: the places are one radio group with a tab and a panel each, the first chosen`, () => {
    const inputs = all(start, /<input ([^>]*)>/g);
    assert.deepEqual(inputs, radios.map((id, index) => `type="radio" name="place" id="${id}"${index ? '' : ' checked'}`));
    assert.deepEqual(all(start, /<label for="([^"]+)"/g), radios);
    assert.deepEqual(panels.map((panel) => panel[1]), places);
    // The CSS picks tab and panel as later siblings of the radios.
    const marks = [`id="${radios.at(-1)}"`, 'class="places-tabs"', 'class="places-panels"'].map((mark) => start.indexOf(mark));
    assert.deepEqual(marks, [...marks].sort((a, b) => a - b));
  });

  test(`${file}: each panel holds its picture, heading, line, steps, ticket and requirements`, () => {
    for (const [, id, panel] of panels) {
      const parts = all(panel, /(<a class="frame"|<h3>|<p class="adds">|<ol class="steps">|<a class="ticket"|<p class="needs">)/g);
      assert.deepEqual(parts, ['<a class="frame"', '<h3>', '<p class="adds">', '<ol class="steps">', '<a class="ticket"', '<p class="needs">'], id);
      const steps = all(panel, /<li>([\s\S]*?)<\/li>/g).length;
      assert.ok(steps === 2 || steps === 3, `${id}: ${steps} steps`);
      const requirements = /<p class="needs">([\s\S]*?)<\/p>/.exec(panel)[1];
      for (const need of needs[id]) assert.ok(requirements.includes(need), `${id}: ${need}`);
    }
    assert.doesNotMatch(html, /class="requirements"/);
  });
}
