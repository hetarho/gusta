import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

// The main places in tab order, each with the one picture it may hang.
const pictures = { agent: 'gusta-skills.png', vps: 'gusta-vps.png' };
const places = Object.keys(pictures);
const radios = places.map((id) => `place-${id}`);

const docs = 'https://github.com/hetarho/gusta/blob/main/';
const marketplace = 'https://marketplace.visualstudio.com/items?itemName=hetarho.gusta';

const pages = [
  {
    file: '../site/index.html',
    readme: '../README.md',
    nav: ['#philosophy', '#see', '#name', '#start'],
    rooms: ['Room I —', 'Room II —', 'Room III —', 'Room IV —'],
    // The places in tab order, then the secondary line.
    labels: ['GUSTA in your agent', 'GUSTA on your VPS', 'GUSTA for VS Code'],
    guides: {
      agent: 'docs/install.md',
      vps: 'docs/vps-setup.md',
      terminal: 'docs/terminal.md',
      workflow: 'docs/workflow.md',
    },
    needs: {
      agent: ['Git', 'Node.js 20+'],
      vps: ['Linux server with systemd', 'Node.js 20+'],
    },
  },
  {
    file: '../site/ko/index.html',
    readme: '../README.ko.md',
    nav: ['#philosophy', '#see', '#name', '#start'],
    rooms: ['제1전시실', '제2전시실', '제3전시실', '제4전시실'],
    labels: ['에이전트에서 쓰는 GUSTA', 'VPS에서 쓰는 GUSTA', 'VS Code용 GUSTA'],
    guides: {
      agent: 'docs/install.ko.md',
      vps: 'docs/vps-setup.md#한국어',
      terminal: 'docs/cli.md#터미널-화면',
      workflow: 'docs/workflow.ko.md',
    },
    needs: {
      agent: ['Git', 'Node.js 20 이상'],
      vps: ['systemd가 있는 Linux 서버', 'Node.js 20 이상'],
    },
  },
];

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const all = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]);
const rows = (text, pattern) => [...text.matchAll(pattern)].map((match) => match.slice(1));
const inOrder = (text, marks) => {
  const at = marks.map((mark) => text.indexOf(mark));
  assert.ok(at.every((index) => index >= 0), `${marks}: ${at}`);
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
};

test('no file name and no text of the site carries the old product name', () => {
  const old = /hyper|하이퍼/i;
  const files = readdirSync(new URL('../site', import.meta.url), { recursive: true });
  assert.deepEqual(files.filter((name) => old.test(name)), []);
  for (const name of files.filter((name) => /\.(html|css|js|svg|txt|xml)$/.test(name))) {
    assert.deepEqual(read(`../site/${name}`).split('\n').filter((line) => old.test(line)), [], name);
  }
});

test('the styles and the script know the same places as the pages', () => {
  // Without scripts the checked radio alone shows its panel.
  assert.deepEqual(all(read('../site/assets/style.css'), /#place-([a-z]+):checked ~ \.places-panels #\1\b/g), places);
  assert.deepEqual(all(read('../site/assets/main.js'), /\['#([a-z]+)', 'place-\1'\]/g), places);
});

for (const { file, nav, rooms } of pages) {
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
    assert.equal(numbered.length, rooms.length);
    numbered.forEach((label, index) => assert.ok(label.startsWith(rooms[index]), label));
  });

  test(`${file}: navigation links follow the rooms`, () => {
    const links = /<span class="sections">([\s\S]*?)<\/span>/.exec(html)[1];
    assert.deepEqual(all(links, /href="([^"]+)"/g), nav);
  });

  test(`${file}: nothing about places to use GUSTA comes before the start room`, () => {
    const hero = /<section class="hero">([\s\S]*?)<\/section>/.exec(main)[1];
    assert.deepEqual(all(hero, /href="([^"]+)"/g), ['#start', '#philosophy']);
    assert.doesNotMatch(before, /marketplace\.visualstudio|npmjs\.com|\bnpm\b|Marketplace|VS Code|VPS|vps-setup|docs\/cli\.md|README|<code\b|Yammy/);
  });

  test(`${file}: the start room lists the places, then the entry skills, then the permission note`, () => {
    inOrder(start, ['class="places"', 'class="skills"', 'class="note"']);
    assert.deepEqual(all(start.slice(start.indexOf('class="skills"')), /<h3>([^<]+)<\/h3>/g), ['GUSTA', 'Yammy']);
    assert.match(start.slice(start.indexOf('class="note"')), /^class="note"(?:(?!<\/p>)[\s\S])*<\/p>\s*<\/div>\s*<\/section>\s*$/);
  });
}

for (const { file, readme, labels, guides, needs } of pages) {
  const html = read(file);
  const start = html.slice(html.indexOf('id="start"'), html.indexOf('</main>'));
  const panels = rows(start, /<section class="place" id="([^"]+)">([\s\S]*?)<\/section>/g);

  test(`${file}: the footer links to the workflow in the page language`, () => {
    const footer = html.slice(html.indexOf('<footer'));
    assert.deepEqual(all(footer, /href="([^"]+\/workflow[^"]*)"/g), [docs + guides.workflow]);
    assert.doesNotMatch(footer, /Guides \(Korean\)/);
  });

  test(`${file}: the places are one radio group with a tab and a panel each, the first chosen`, () => {
    const inputs = all(start, /<input ([^>]*)>/g);
    assert.deepEqual(inputs, radios.map((id, index) => `type="radio" name="place" id="${id}"${index ? '' : ' checked'}`));
    assert.deepEqual(all(start, /<label for="([^"]+)"/g), radios);
    assert.deepEqual(panels.map(([id]) => id), places);
    // The CSS picks tab and panel as later siblings of the radios.
    inOrder(start, [`id="${radios.at(-1)}"`, 'class="places-tabs"', 'class="places-panels"']);
  });

  test(`${file}: each tab, its floating number and its panel carry the place's number and label`, () => {
    const numbered = places.map((id, index) => [id, String(index + 1), labels[index]]);
    assert.deepEqual(rows(start, /<label for="place-([^"]+)"><span class="no">([^<]+)<\/span> <b>([^<]+)<\/b>/g), numbered);
    assert.deepEqual(
      rows(start, /<button\b([^>]*)>([^<]*)<\/button>/g),
      numbered.map(([id, number, label]) => [` type="button" data-place="#${id}" title="${label}" aria-label="${number}. ${label}"`, number]),
    );
    assert.deepEqual(panels.map(([id, panel]) => [id, ...all(panel, /<h3>([^<]+)<\/h3>/g)]), numbered.map(([id, , label]) => [id, label]));
  });

  test(`${file}: VS Code is one line without a picture under the tabs, and the terminal chat one link`, () => {
    inOrder(start, ['class="places-tabs"', 'id="vscode"', 'class="places-panels"']);
    const lines = all(html, /<p\b[^>]*\bid="vscode"[^>]*>([\s\S]*?)<\/p>/g);
    assert.equal(lines.length, 1);
    assert.deepEqual(rows(lines[0], /<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g), [[marketplace, labels.at(-1)]]);
    assert.doesNotMatch(lines[0], /<img\b|class="frame"/);
    assert.deepEqual(all(start, /href="([^"]+)"/g).filter((href) => /terminal|터미널/.test(href)), [docs + guides.terminal]);
  });

  test(`${file} and ${readme}: the start sections name the same places in the same order`, () => {
    const section = read(readme).split(/^## /m)[1];
    assert.match(section, /^(Get started|시작하기)\n/);
    assert.deepEqual(all(section, /^- \[\*\*([^*]+)\*\*\]\(/gm), all(start, /<label\b[^>]*>[\s\S]*?<b>([^<]+)<\/b>/g));
    // The secondary line comes after the places.
    assert.deepEqual(all(section, /\[\*\*([^*]+)\*\*\]\(/g), labels);
  });

  test(`${file}: each panel holds its picture, unless vps hangs none, and its heading, line, steps, ticket and requirements`, () => {
    for (const [id, panel] of panels) {
      // The frame's link enlarges the picture in it. Only the vps place may hang none.
      const hung = (panel.match(/<a class="frame"[^>]*>|<img\b[^>]*>/g) ?? []).map((tag) => /\b(?:href|src)="(?:[^"?]*\/)?([^"?/]*)/.exec(tag)?.[1]);
      assert.deepEqual(hung, id === 'vps' && !hung.length ? [] : [pictures[id], pictures[id]], id);
      const parts = all(panel, /(<div class="place-work">|<a class="frame"|<h3>|<p class="adds">|<ol class="steps">|<a class="ticket"|<p class="needs">)/g);
      const wall = hung.length ? ['<div class="place-work">', '<a class="frame"'] : [];
      assert.deepEqual(parts, [...wall, '<h3>', '<p class="adds">', '<ol class="steps">', '<a class="ticket"', '<p class="needs">'], id);
      if (hung.length) {
        const png = readFileSync(new URL(`../site/assets/img/${pictures[id]}`, import.meta.url));
        assert.equal(png.toString('latin1', 1, 4), 'PNG');
        // The IHDR chunk comes first: width and height follow the signature, its length and its name.
        assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1920, 1080], id);
      }
      const steps = all(panel, /<li>([\s\S]*?)<\/li>/g).length;
      assert.ok(steps === 2 || steps === 3, `${id}: ${steps} steps`);
      assert.deepEqual(all(panel, /href="(https:[^"]+)"/g), [docs + guides[id]], id);
      const requirements = /<p class="needs">([\s\S]*?)<\/p>/.exec(panel)[1];
      for (const need of needs[id]) assert.ok(requirements.includes(need), `${id}: ${need}`);
    }
    assert.doesNotMatch(html, /class="requirements"/);
  });
}
