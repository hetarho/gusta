// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
// @ts-expect-error jsdom ships no types.
import { JSDOM } from 'jsdom';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import contract from '@contract';
import { Messages } from './chat/Messages';
import { Plan } from './chat/Plan';
import { Question } from './chat/Question';
import type { Conversation } from './chat/reduce';
import { AddAccount } from './features/accounts/AddAccount';
import { KitCard } from './features/kit/KitCard';
import { Screen } from './owner/Screen';
import { ExternalEnter } from './screens/ExternalEnter';
import { Home } from './screens/Home';
import { Pair } from './screens/Pair';

// Settings imports sheets that listen on the document when they are read.
vi.stubGlobal('document', new JSDOM('').window.document);
const { Settings } = await import('./screens/Settings');
vi.unstubAllGlobals();

const theme = readFileSync(new URL('./theme.css', import.meta.url), 'utf8');

const block = theme.match(/@theme \{([^}]*)\}/)?.[1] ?? '';
const declared = (body: string) => Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]));
const roles = Object.keys(declared(block)).filter((name) => name.startsWith('color-'));
// The tokens a theme's own block states.
const ofTheme = (name: string) => declared(theme.match(
  new RegExp(`:root\\[data-theme="${name}"\\], \\.theme-sample\\[data-theme="${name}"\\] \\{([^}]*)\\}`),
)?.[1] ?? '');
const { names, default: fallback } = contract.themes;

type Colour = readonly number[];

function colour(tokens: Record<string, string>, name: string): Colour {
  const hex = tokens[`color-${name}`]?.match(/^#([\da-fA-F]{6})$/)?.[1];
  if (!hex) throw new Error(`--color-${name} is not a 6-digit hex token`);
  return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16));
}

// WCAG 2 relative luminance.
function luminance(of: Colour) {
  const [r, g, b] = of.map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const ratio = (a: Colour, b: Colour) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
};
const contrast = (tokens: Record<string, string>, a: string, b: string) => ratio(colour(tokens, a), colour(tokens, b));

const drawnOn = [
  ...['ink', 'muted', 'accent', 'warning', 'positive'].flatMap((text) => ['canvas', 'panel', 'raised'].map((surface) => [text, surface])),
  ['on-accent', 'accent'],
  ['on-accent', 'positive'],
];

it.each(names)('defines every colour role for the %s theme', (name) => {
  expect(roles.length).toBeGreaterThan(0);
  expect(Object.keys(ofTheme(name)).sort()).toEqual([...roles].sort());
});

it('draws the default theme, walnut, with no theme named', () => {
  expect(fallback).toBe('walnut');
  expect(declared(block)).toMatchObject(ofTheme(fallback));
});

it('states a surface and a page of its own for each theme', () => {
  for (const role of ['color-canvas', 'color-panel', 'color-raised']) {
    expect(new Set(names.map((name) => ofTheme(name)[role])).size).toBe(names.length);
  }
});

it.each(names.flatMap((name) => drawnOn.map(([text, surface]) => [name, text, surface])))(
  '%s: keeps %s text readable on %s (WCAG AA)', (name, text, surface) => {
    expect(contrast(ofTheme(name), text, surface)).toBeGreaterThanOrEqual(4.5);
  });

// The staging (HYPER-15). The spots are read from the decoded images: of the tile its lightest and darkest, and of the cornice, for each
// stretch of it, the one that is lightest over the shaded wall, with its alpha. `LIT_FROM` is where the stretches begin, in CSS px from
// the top. A changed image has a new name and needs new values.
const LIT_FROM = [0, 4, 8, 12, 16, 24, 40, 64, 96];
const IMAGES: Record<string, { tile: string; lightest: Colour; darkest: Colour; cornice: string; lit: Colour[] }> = {
  walnut: { tile: 'wall-walnut.a19a9420.webp', lightest: [54, 37, 27], darkest: [12, 4, 0], cornice: 'cornice-walnut.caeffea7.webp',
    lit: [[178, 141, 115, 1], [138, 107, 77, 1], [105, 78, 58, 1], [85, 63, 43, 1], [75, 58, 38, 1], [59, 43, 32, 1], [53, 41, 29, 1], [52, 39, 30, 0.945], [43, 33, 23, 0.525]] },
  midnight: { tile: 'wall-midnight.273751b7.webp', lightest: [30, 42, 65], darkest: [0, 10, 24], cornice: 'cornice-midnight.4aa567c8.webp',
    lit: [[122, 154, 184, 1], [86, 113, 143, 1], [58, 84, 109, 1], [44, 66, 86, 1], [36, 56, 75, 1], [28, 44, 59, 1], [23, 35, 47, 1], [15, 27, 37, 0.929], [4, 5, 12, 0]] },
  forest: { tile: 'wall-forest.791917ed.webp', lightest: [33, 45, 29], darkest: [4, 15, 2], cornice: 'cornice-forest.2c67a926.webp',
    lit: [[142, 150, 115, 1], [104, 114, 81, 1], [78, 87, 59, 1], [59, 68, 40, 1], [52, 60, 37, 1], [40, 48, 27, 1], [37, 42, 24, 1], [35, 40, 22, 0.945], [28, 32, 19, 0.525]] },
  ebony: { tile: 'wall-ebony.354943fb.webp', lightest: [34, 34, 34], darkest: [5, 5, 5], cornice: 'cornice-ebony.f37a1b3d.webp',
    lit: [[139, 139, 139, 1], [112, 112, 112, 1], [84, 84, 84, 1], [71, 71, 71, 1], [65, 65, 65, 1], [56, 56, 56, 1], [48, 48, 48, 1], [42, 42, 42, 0.91], [35, 35, 35, 0.49]] },
};
// The grain is black and white in a low alpha.
const PAPER = { file: 'paper-grain.7d8e9c31.webp', lightest: [255, 255, 255, 8 / 255], darkest: [0, 0, 0, 36 / 255] };

const rules = theme.replace(/\/\*[^]*?\*\//g, '');
/** The value of a token that every theme shares. */
const shared = (name: string) => {
  const found = [...rules.matchAll(new RegExp(`--${name}:\\s*([^;]+);`, 'g'))];
  expect(found, name).toHaveLength(1);
  return found[0][1];
};
/** The bodies of the rules with this selector list. */
const staged = (selectors: string) => {
  const found = rules.split(`\n  ${selectors} {`).slice(1).map((after) => after.split('}')[0]);
  expect(found, selectors).not.toEqual([]);
  return found.join('\n');
};

const files = (name: string) => {
  const own = `\\.theme-sample\\[data-theme="${name}"\\] \\{\\s*--tile-wall:[^}]*\\}`;
  const root = theme.match(new RegExp(`${name === fallback ? ':root' : `:root\\[data-theme="${name}"\\]`}, ${own}`))?.[0] ?? '';
  return ['tile-wall', 'cornice'].map((of) => root.match(new RegExp(`--${of}: url\\('/walls/([^']+)'\\);`))?.[1]);
};

it.each(names)('draws a wall tile and a cornice of its own for %s, named by their content', (name) => {
  expect(files(name)).toEqual([IMAGES[name].tile, IMAGES[name].cornice]);
  for (const [at, file] of [IMAGES[name].tile, IMAGES[name].cornice].entries()) {
    expect(file).toMatch(new RegExp(`^${['wall', 'cornice'][at]}-${name}\\.[\\da-f]{8}\\.webp$`));
    const bytes = readFileSync(new URL(`../public/walls/${file}`, import.meta.url));
    expect(file.split('.')[1]).toBe(createHash('sha256').update(bytes).digest('hex').slice(0, 8));
    expect(bytes.toString('latin1', 8, 12)).toBe('WEBP');
    expect(bytes.length).toBeLessThan(40 * 1024);
  }
});

it('stands every view before the same wall, in the same light', () => {
  // The room list is in the shell. The lobby, a room with its views and Settings are each a conversation with one scrolling list.
  const wall = staged('.shell, .conversation, .chat-input');
  for (const layer of ['wall-shade', 'tile-wall']) expect(wall).toContain(`var(--${layer})`);
  const band = staged('.shell::before, .conversation::before');
  for (const layer of ['band-visor', 'cornice']) expect(band).toContain(`var(--${layer})`);
  expect(staged('.chat-scroll')).toContain('var(--light-pool)');
  expect(staged('.chat-scroll::before')).toContain('var(--light-air)');
  // No view changes them for itself. A theme sample draws the wall and the band again, and the two pages without a list the pool.
  for (const [layer, uses] of [['tile-wall', 2], ['cornice', 2], ['light-pool', 2], ['light-air', 1]] as const) {
    expect(rules.split(`var(--${layer})`), layer).toHaveLength(uses + 1);
  }
});

it('gives the light no space, lets it rise once and keeps the staging still', () => {
  const band = staged('.shell::before, .conversation::before');
  const lamp = staged('.chat-scroll::before');
  for (const light of [band, lamp]) expect(light).toContain('pointer-events-none');
  expect(band).toContain(' absolute ');
  // One px that the margin takes back. An outset is no overflow, so it does not lengthen what scrolls.
  expect(lamp).toMatch(/ sticky top-0 .*-mb-px .*h-px;/);
  expect(lamp).toMatch(/border-image: var\(--light-air\) 0 fill \/ 0 \/ 0 0 [\d.]+rem 0;/);
  const rising = rules.match(/@media not \(prefers-reduced-motion: reduce\) \{\s*([^{}]*) \{ animation: lights-up ([\d.]+)s ease-out; \}\s*\}/)!;
  expect(rising[1]).toBe(`.shell::before, .conversation::before, .chat-scroll::before, ${PAGE_LAMP}`);
  expect(Number(rising[2])).toBeLessThanOrEqual(0.6);
  // Named there and where its frames are, so nowhere outside the query.
  expect(rules.match(/lights-up/g)).toHaveLength(2);
  expect(rules).not.toMatch(/background-attachment|background:[^;]*\b(?:fixed|local)\b|bg-(?:fixed|local)\b|(?<![\w-])(?:backdrop-)?(?:filter|blur)(?![\w])/);
  const staging = rules.slice(rules.indexOf('.shell, .conversation, .chat-input {'));
  expect(staging).toContain('--tile-paper');
  // Only the mark of a working conversation repeats (HYPER-39). The other marks of work move once and then stand.
  expect(rules.match(/infinite/g)).toHaveLength(1);
  expect(rules).toContain('.tab-mark[data-state="working"] { animation: pending-spin 1s linear infinite; }');
  expect(rules.match(/animation: (?:pending-spin|progress-run) 0\.6s ease-out;/g)).toHaveLength(2);
});

it('leaves the surface colour where a tile or a cornice has not loaded', () => {
  const papers = ['.message', '.chat-card', '.lobby-row', '.screen-card', '.notice-card', '.sheet', '.notice-panel'];
  // The cornice lies on the first two, whose wall is under it.
  for (const selector of ['.shell', '.conversation', '.chat-input', ...papers]) {
    expect(rules.split(`\n  ${selector} {`)[1]?.split('}')[0], selector).toMatch(/(?<![\w:-])bg-(?:panel|canvas)(?![\w/-])/);
  }
  const paper = staged(papers.join(', ').replace('.message', '.message:not(.owner-message)'));
  expect(paper).toContain('background-image: var(--tile-paper);');
  expect(shared('tile-paper')).toBe(`url('/walls/${PAPER.file}')`);
  // A `background` there would take the colour away.
  expect(paper + staged('.shell, .conversation, .chat-input')).not.toMatch(/background:/);
});

it('lays code and tables flat, over the light and with a scroll of their own', () => {
  for (const selector of ['.message pre', '.table-frame']) {
    const flat = staged(selector);
    expect(flat).toMatch(/ relative z-2 /);
    expect(flat).toMatch(/ overflow-x-auto /);
    expect(flat).toMatch(/ bg-canvas /);
    expect(flat).not.toMatch(/background|border|shadow/);
  }
  expect(staged('.chat-scroll::before')).toContain(' z-1 ');
});

const over = (top: Colour, alpha: number, under: Colour): Colour => under.map((value, at) => top[at] * alpha + value * (1 - alpha));
/** The colour and the alpha that a light or a shade is strongest with. Its fall-off is not counted. */
const strength = (name: string): [Colour, number] => {
  const [, r, g, b, alpha] = /rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/.exec(shared(name))!;
  return [[r, g, b].map(Number), Number(alpha)];
};
const BLACK = [0, 0, 0];
const PX = 16;
/** How dark the visor is at a height, in CSS px from the top. */
const visor = (at: number) => {
  const stops = [...shared('band-visor').matchAll(/(?:rgb\(0 0 0 \/ ([\d.]+)\)|transparent)(?: ([\d.]+)rem)?/g)]
    .map(([, alpha = '0', rem = '0']) => [Number(rem) * PX, Number(alpha)]);
  const next = stops.findIndex(([from]) => from > at);
  if (next < 0) return stops.at(-1)![1];
  const [[from, a], [to, b]] = [stops[next - 1], stops[next]];
  return a + (b - a) * (at - from) / (to - from);
};

const drawing = (piece: string) =>
  readFileSync(new URL(`../public${shared(`piece-${piece}`).slice(5, -2)}`, import.meta.url), 'utf8');
const hex = (value: string): Colour => [...value.length === 3 ? value.replace(/./g, '$&$&') : value]
  .join('').match(/../g)!.map((channel) => parseInt(channel, 16));
/** The fill of a ticket. */
const fillOf = (piece: string): [Colour, number] => {
  const [, fill, alpha] = drawing(piece).match(/fill="#(\w+)" fill-opacity="([\d.]+)"/)!;
  return [hex(fill), Number(alpha)];
};
/** What the plate lays over the accent. */
const sheen = () => [...drawing('plate').matchAll(/stop-color="#(\w+)" stop-opacity="([\d.]+)"/g)]
  .map(([, tone, alpha]): [Colour, number] => [hex(tone), Number(alpha)]);

/** Every ratio of a theme with its place, the least first. */
function measured(name: string) {
  const tokens = ofTheme(name);
  const of = (role: string) => colour(tokens, role);
  const image = IMAGES[name];
  const [, shade] = strength('wall-shade');
  const [pool, poolAlpha] = strength('light-pool');
  const [air, airAlpha] = strength('light-air');
  const press = theme.match(/:active \{ opacity: ([\d.]+); box-shadow: inset 0 0 0 100vmax rgb\(0 0 0 \/ ([\d.]+)\); \}/)!;
  const [pressed, dark] = press.slice(1).map(Number);
  const found: [number, string][] = [];

  // `lamp` is the reflection over the text, `tint` what a pressed control lays over its label, and `fill` its own surface.
  const see = (place: string, text: string, ground: Colour, { lamp = true, tint = 0, fill }: { lamp?: boolean; tint?: number; fill?: Colour } = {}) => {
    const lit = (seen: Colour) => lamp ? over(air, airAlpha, seen) : seen;
    const label = over(of('ink'), tint, of(text));
    if (!tint) found.push([ratio(lit(label), lit(fill ?? ground)), `${text} on ${place}`]);
    const under = over(of('ink'), tint, over(BLACK, dark, fill ?? ground));
    found.push([ratio(lit(over(label, pressed, ground)), lit(over(under, pressed, ground))), `pressed ${text} on ${place}`]);
  };

  const texts = ['ink', 'muted', 'accent', 'warning', 'positive'];
  // The cornice at each height, and the wall below it.
  const shaded = (spot: Colour) => over(BLACK, shade, spot);
  const band = (at: number) => {
    const spot = image.lit[LIT_FROM.findLastIndex((from) => from <= at)];
    return over(BLACK, visor(at), over(spot, spot[3], shaded(image.lightest)));
  };
  const heights = Array.from({ length: parseFloat(shared('band-height')) * PX }, (_, at) => at);
  const walls: [string, Colour][] = [
    ['the lightest wall', shaded(image.lightest)], ['the darkest wall', shaded(image.darkest)],
  ];
  // Rows scroll up to the top edge of the room list, so any text can be at any height of the cornice.
  for (const at of heights) for (const text of texts) see(`the cornice at ${at} px`, text, band(at), { lamp: false });
  // The lamp hangs under the header, where the cornice is weaker.
  const header = 2.75 * PX;
  for (const at of heights.filter((height) => height >= header)) walls.push([`the lamp over the cornice at ${at} px`, band(at)]);
  for (const [place, wall] of walls) {
    for (const text of texts) see(place, text, over(pool, poolAlpha, wall));
    see(place, 'on-accent', over(pool, poolAlpha, wall), { fill: of('accent') });
  }
  // The line under a conversation's title is a button that also lays a tenth of ink over itself (ModelChoice.tsx).
  const titleLine = (2.75 - 2.25) / 2 * PX + 1.25 * PX;
  for (const at of heights.filter((height) => height >= titleLine)) see(`the title's line at ${at} px`, 'muted', band(at), { lamp: false, tint: 0.1 });

  // A ticket has the drawing's fill over what it lies on. The plate has the accent, and white or black of the drawing over it.
  const tickets = (place: string, ground: Colour, lamp: boolean) => {
    for (const [piece, labels] of [['ticket', ['ink', 'accent', 'warning']], ['ticket-lit', ['accent']], ['ticket-dim', ['muted']]] as const) {
      const [fill, alpha] = fillOf(piece);
      for (const text of labels) see(`a ${piece} on ${place}`, text, ground, { lamp, fill: over(fill, alpha, ground) });
    }
  };
  for (const [place, wall] of walls) tickets(place, over(pool, poolAlpha, wall), true);
  for (const at of heights) tickets(`the cornice at ${at} px`, band(at), false);
  for (const [tone, alpha] of sheen()) see('the plate', 'on-accent', of('panel'), { fill: over(tone, alpha, of('accent')) });
  const [well, wellAlpha] = strength('light-well');
  for (const text of ['ink', 'muted', 'accent', 'warning']) see('the input box', text, over(well, wellAlpha, of('canvas')), { lamp: false });

  const [work, workAlpha] = strength('light-work');
  const lit = (ground: Colour) => over(work, workAlpha, ground);
  for (const [paper, surface, light] of [['paper', 'panel', (ground: Colour) => ground], ['the latest answer', 'panel', lit], ['a notice card', 'canvas', (ground: Colour) => ground]] as const) {
    for (const [spot, [r, g, b, alpha]] of [['lightest', PAPER.lightest], ['darkest', PAPER.darkest]] as const) {
      const ground = light(over([r, g, b], alpha, of(surface)));
      tickets(`the ${spot} grain of ${paper}`, ground, true);
      for (const text of texts) see(`the ${spot} grain of ${paper}`, text, ground);
      for (const fill of ['accent', 'positive']) see(`the ${spot} grain of ${paper}`, 'on-accent', ground, { fill: of(fill) });
      for (const text of texts) see(`a raised part of ${paper}`, text, ground, { fill: of('raised') });
    }
  }
  for (const text of texts) {
    see('a raised surface', text, of('raised'));
    see('a flat surface', text, of('canvas'), { lamp: false });
  }
  return found.sort(([a], [b]) => a - b);
}

it.each(names)('%s: keeps every text readable on the wall, the light and the paper (WCAG AA)', (name) => {
  const [[least, place]] = measured(name);
  expect(least, place).toBeGreaterThanOrEqual(4.5);
});

// What is made of image pieces (HYPER-15). jsdom applies no stylesheet: the rules are read, and their selectors are tried on the components.
const PIECES = { frame: 'svg', plate: 'svg', ticket: 'svg', 'ticket-lit': 'svg', 'ticket-dim': 'svg', gilt: 'webp' };
const FRAMED = '.message:not(.owner-message), .chat-card, .lobby-row, .screen-card, .notice-card, .theme-sample, .photo';
const UNFRAMED = '.chat-card .message, .sheet .message, .screen-card .screen-card, .chat-card:has(> .theme-samples)';
const TICKETS = '.choices > *, .chat-actions button:not(.primary, .theme-sample, .setting-back, .underline), .home-actions button, .notice-next button, .yammy-button';
/** The selector lists of the rules that name a token. */
const users = (name: string) => [...rules.matchAll(/^ {2}([^\s{][^{]*) \{([^}]*)\}/gm)]
  .filter(([, , body]) => body.includes(`var(--${name})`)).map(([, selectors]) => selectors);

it.each(Object.entries(PIECES))('names the %s piece by its content, under 4 KB', (piece, type) => {
  const [, file, hash] = shared(`piece-${piece}`).match(/^url\('\/walls\/([\w-]+\.([\da-f]{8})\.\w+)'\)$/)!;
  expect(file.endsWith(`.${type}`)).toBe(true);
  const bytes = readFileSync(new URL(`../public/walls/${file}`, import.meta.url));
  expect(hash).toBe(createHash('sha256').update(bytes).digest('hex').slice(0, 8));
  expect(bytes.length).toBeLessThan(4 * 1024);
});

it('draws one frame around answers and cards, and shows the latest answer by light only', () => {
  expect(users('piece-frame')).toEqual([FRAMED]);
  const frame = staged(FRAMED);
  // Three units of the drawing are one px, so 24 of them are 8 whole px. The frame is over the hairline, not in place of it.
  expect(frame).toContain('border-image: var(--piece-frame) 24 / 8px;');
  expect(frame).toContain('border-radius: 0;');
  expect(FRAMED).toContain('.message:not(.owner-message)');
  // The frame is 3px wide and 1px of it was the border before. The text gives up the other 2px and no more.
  expect(shared('frame-reach')).toBe('2px');
  expect(staged('.message:not(.owner-message), .chat-card'))
    .toContain('padding: calc(var(--space-bubble-y) + var(--frame-reach)) calc(var(--space-bubble-x) + var(--frame-reach));');
  const latest = staged('.message-list > :nth-last-child(1 of .message:not(.owner-message))');
  expect([...latest.matchAll(/^\s*([\w-]+):/gm)].map(([, property]) => property).filter((property) => !property.startsWith('background-'))).toEqual(['box-shadow']);
});

it('leaves a hairline, the surface and the same size where a piece has not loaded', () => {
  const bodies = (selector: string) => rules.split(`\n  ${selector} {`).slice(1).map((after) => after.split('}')[0]).join('\n');
  for (const selector of ['.message, .chat-card', '.lobby-row', '.screen-card', '.notice-card', '.chat-actions .theme-sample', '.photo', '.primary', '.sheet', TICKETS]) {
    expect(bodies(selector), selector).toMatch(/ border border-edge[ ;]/);
  }
  expect(bodies('.primary')).toMatch(/ bg-accent /);
  // The width of a border image takes no space. A border that is as wide as the piece would be a thick line without it.
  for (const piece of ['frame', 'plate', 'ticket']) for (const user of users(`piece-${piece}`)) {
    expect(bodies(user), user).not.toMatch(/border(?:-\w+)?-width|border: /);
  }
  // The other uses change the source only.
  for (const piece of ['ticket-lit', 'ticket-dim']) {
    expect(users(`piece-${piece}`)).toHaveLength(1);
    expect(bodies(users(`piece-${piece}`)[0])).toContain(`border-image-source: var(--piece-${piece});`);
  }
  const rail = staged('.sheet::before, .notice-panel::before');
  expect(rail).toContain('height: var(--gilt-height);');
  expect(rail).toContain('0 1px var(--color-edge)');
});

it('hangs no framed box inside a framed box', () => {
  expect(staged(UNFRAMED)).toContain('border-image-source: none;');
  const none = () => {};
  const conversation = { messages: [
    { who: 'user', text: 'Ask' }, { who: 'agent', text: 'One\n\n| a |\n|---|\n| 1 |', choices: ['Yes', 'No'] },
  ], partial: 'More' } as unknown as Conversation;
  const screen = { format: 1, catalog: 1, id: 'sample', title: 'Sample', parts: [
    { id: 'root', part: 'card', children: ['inner'] }, { id: 'inner', part: 'card', children: ['text'] }, { id: 'text', part: 'text', text: 'Body' },
  ] };
  const drawn: Record<string, ReactElement> = {
    Messages: createElement(Messages, { lang: 'en', conversation, actions: {}, online: true, withdraw: none, choose: none }),
    Question: createElement(Question, { lang: 'en', approval: { id: 'a', action: 'Run' } as never, questions: [{ text: 'Which?', options: [{ label: 'One' }] }] as never,
      disabled: false, decide: async () => true, fill: none }),
    Plan: createElement(Plan, { lang: 'en', snapshot: { plan: { steps: ['a', 'b'], completed: 1 } } as never }),
    KitCard: createElement(KitCard, { lang: 'en', kit: { state: 'missing' } as never, starting: true, working: false, online: true, external: false, press: none, dismiss: none }),
    AddAccount: createElement(AddAccount, { lang: 'en', tools: ['claude'], online: true, add: none as never }),
    Home: createElement(Home, { lang: 'en', rooms: [], screens: [], unread: {}, latestNotice: '', navigate: none, external: null, logout: async () => true }),
    Screen: createElement(Screen, { lang: 'en', definition: screen, sources: { rooms: [] }, onAction: none, onLink: none, disabled: false } as never),
    Settings: settings('walnut'),
    Pair: pairing,
    ExternalEnter: external,
  };
  for (const [name, element] of Object.entries(drawn)) {
    const { document } = new JSDOM(renderToStaticMarkup(element)).window;
    const framed = ([...document.querySelectorAll(FRAMED)] as Element[]).filter((box) => !box.matches(UNFRAMED));
    expect(framed.length, name).toBeGreaterThan(0);
    for (const box of framed) expect(framed.filter((outer) => outer !== box && outer.contains(box)), name).toEqual([]);
    for (const owner of document.querySelectorAll('.owner-message')) expect(owner.matches(FRAMED)).toBe(false);
  }
});

it('makes the main action a plate, and choices and secondary buttons tickets', () => {
  expect(users('piece-plate')).toEqual(['.primary']);
  expect(users('piece-ticket')).toEqual([TICKETS]);
  expect(users('piece-ticket-lit')).toEqual(['.chat-actions.choices > .chosen, .chat-actions button[aria-pressed="true"]:not(.theme-sample)']);
  // What cannot be chosen is quieter by its ink and its ticket. The faint tone of a disabled button would take the contrast away.
  expect(staged('.chat-actions.choices > :not(button:enabled, .chosen)')).toMatch(/text-muted opacity-100;[^]*var\(--piece-ticket-dim\)/);
});

it('recesses the input box over a gold line that is brighter on focus, and underlines the chosen tab in gold', () => {
  const composer = staged('.composer');
  expect(composer).toMatch(/--lip: color-mix\(in srgb, var\(--color-accent\) \d\d%, transparent\);/);
  expect(composer).toMatch(/box-shadow: inset 0 \d/);
  expect(staged('.composer:has(textarea:focus)')).toContain('--lip: var(--color-accent);');
  expect(staged('.room-tabs button[aria-pressed="true"], .conversation-tab[data-shown="true"], .notice-tabs button[aria-selected="true"]'))
    .toMatch(/var\(--color-accent\)[^;]* 0 100% \/ 100% 2px no-repeat;/);
});

it('gilds one rail at the top of a sheet and of the notice panel and nothing else', () => {
  expect(users('piece-gilt')).toEqual(['.sheet::before, .notice-panel::before']);
  expect(rules.split('var(--piece-gilt)')).toHaveLength(2);
  expect(rules.split('gilt-cap')).toHaveLength(2);
  expect(staged('.sheet > h2::before, .sheet > h2::after, .notice-bar h2::before, .notice-bar h2::after'))
    .toMatch(/linear-gradient\(90deg, color-mix\(in srgb, var\(--color-accent\) 60%, transparent\), transparent\)/);
});

it('draws progress as a groove that the accent fills smoothly', () => {
  expect(staged('.progress-bar')).toMatch(/ bg-canvas;\s*box-shadow: inset /);
  expect(staged('.progress-bar > span')).toMatch(/ bg-accent;/);
  expect(rules).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*\.progress-bar > span \{ transition: width 0\.2s ease-out; \}/);
});

// Theme samples and the two pages outside a conversation (HYPER-15).
const PAGE_LAMP = '.shell:has(> .pair-panel)::after';
function settings(current: string) {
  const none = () => {};
  return createElement(Settings, { lang: 'en', secure: false, setLanguage: none, online: true, pairCode: none as never,
    domain: { domain: null, progress: null, failed: false, actions: {} } as never,
    external: { external: null, failed: false, hostName: null, hostFailed: false, rooms: [], actions: {} } as never,
    theme: { current: current as never, pending: false, error: null, choose: none } });
}
const pairing = createElement(Pair, { lang: 'en', error: null, busy: false, onPair: () => {} });
const external = createElement(ExternalEnter, {
  lang: 'en', mode: { state: 'none', notice: null, error: null, entering: false } as never, onEnter: () => {},
});

it.each(names)('draws each sample with its own wall, band and frame while %s is chosen', (chosen) => {
  const { document } = new JSDOM(`<html data-theme="${chosen}"><body>${renderToStaticMarkup(settings(chosen))}</body></html>`).window;
  const samples = [...document.querySelectorAll('.theme-sample')] as Element[];
  expect(samples.map((sample) => sample.getAttribute('data-theme'))).toEqual([...names]);
  for (const [at, token] of ['tile-wall', 'cornice'].entries()) {
    const stated = [...rules.matchAll(/^ {2}([^\s{][^{]*) \{([^}]*)\}/gm)]
      .flatMap(([, selectors, body]) => [...body.matchAll(new RegExp(`--${token}: url\\('/walls/([^']+)'\\);`, 'g'))].map(([, file]) => [selectors, file]));
    for (const [index, sample] of samples.entries()) {
      // What the sample states for itself wins over what it would inherit from the chosen theme.
      expect(stated.filter(([selectors]) => sample.matches(selectors)).map(([, file]) => file), names[index])
        .toEqual([[IMAGES[names[index]].tile, IMAGES[names[index]].cornice][at]]);
    }
  }
  for (const sample of samples) expect(sample.matches(FRAMED)).toBe(true);
  // The card of the samples has no frame around theirs.
  expect(samples[0].closest('.chat-card')!.matches(UNFRAMED)).toBe(true);
});

it('lights a sample as the top of a view is lit, so that its text is measured with the view', () => {
  const sample = staged('.chat-actions .theme-sample');
  expect(sample).toContain('background-image: var(--band-visor), var(--cornice), var(--wall-shade), var(--tile-wall);');
  expect(sample).toContain('background-size: 100% var(--band-height), 100% var(--band-height), 100% 100%, var(--tile-size) auto;');
  expect(sample).toContain(' bg-panel ');
});

it('hangs a lamp over the pairing page and the external page, where a room has it', () => {
  for (const page of [pairing, external]) {
    const { document } = new JSDOM(`<main class="shell">${renderToStaticMarkup(page)}</main>`).window;
    expect(document.querySelector('.shell')!.matches(PAGE_LAMP.replace('::after', ''))).toBe(true);
  }
  const lamp = staged(PAGE_LAMP);
  expect(lamp).toMatch(/pointer-events-none absolute inset-x-0 -z-1;/);
  // Below the header's height the measurement has the pool over every spot of the band.
  expect(lamp).toContain('top: calc(env(safe-area-inset-top) + var(--size-header));');
  expect(lamp).toContain('var(--light-pool)');
});

it('leaves every token and colour to the owner\'s own stylesheet, which is in no layer', () => {
  // What is left after the layers, the theme block and the faces states no token, and nothing is important, which would turn the order round.
  let rest = '', depth = 0, skipped = 0;
  for (const part of rules.split(/([{}])/)) {
    if (part === '{') {
      if (!skipped && /(?:@layer [\w-]+|@theme)\s*$/.test(rest)) skipped = depth + 1;
      depth++;
    } else if (part === '}') {
      if (depth-- === skipped) skipped = 0;
    } else if (!skipped) rest += part;
  }
  expect(rest).not.toMatch(/--[\w-]+\s*:/);
  expect(rules).not.toContain('!important');
  // `none` in the owner's stylesheet switches the tile or the lit band off: each is one image layer and nothing else.
  for (const layer of ['tile-wall', 'cornice']) {
    const uses = rules.split(';').filter((declaration) => declaration.includes(`var(--${layer})`));
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) expect(use).toMatch(/(?:^|[{\s])background(?:-image)?:/);
  }
  expect(readFileSync(new URL('./tailwind.css', import.meta.url), 'utf8')).toContain('@import "./theme.css";');
  expect(readFileSync(new URL('../index.html', import.meta.url), 'utf8')).toContain(`href="${contract.assets.ownerTheme}"`);
});

const token = (name: string) => theme.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1];
const faces = [...theme.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => ({
  family: body.match(/font-family:\s*'([^']+)'/)?.[1],
  file: body.match(/url\('([^']+)'\)/)?.[1] ?? '',
  swaps: /font-display:\s*swap;/.test(body),
}));

it.each([
  ['font-sans', 0, 'pretendard'], ['font-mono', 0, 'jetbrains-mono'],
  ['font-display', 0, 'cormorant-garamond'], ['font-display', 1, 'noto-serif-kr'],
] as const)('draws --%s with the bundled face %i, %s', (name, at, licence) => {
  const family = token(name)?.split(', ')[at].replaceAll('"', '');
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
  const stated = declared(block);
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

it('draws titles of --text-heading and larger in the display face and the rest in the text face', () => {
  for (const selector of ['h1', '.sheet h2', '.empty-line, .notice-empty']) {
    expect(rule(selector)).toContain('font-display');
    expect(rule(selector)).toContain('text-heading');
  }
  // The header's title is 16 px: it keeps the text face.
  expect(rule('.conversation-heading h1')).toContain('font-sans');
  expect(theme.match(/(?<![\w-])font-display(?![\w:-])/g)).toHaveLength(3);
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
