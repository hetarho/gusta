// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
// @ts-expect-error jsdom ships no types.
import { JSDOM } from 'jsdom';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import contract from '@contract';
import { Messages } from './chat/Messages';
import { Question } from './chat/Question';
import type { Conversation } from './chat/reduce';
import { RightsCard, RightsCards } from './features/rights/RightsCards';
import { ExternalEnter } from './screens/ExternalEnter';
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
/** The client's warning colour: one for every theme, and no colour of the owner's catalogue. */
const CAUTION = theme.match(/--tone-caution:\s*([^;]+);/)?.[1] ?? '';

type Colour = readonly number[];

function colour(tokens: Record<string, string>, name: string): Colour {
  const hex = (name === 'caution' ? CAUTION : tokens[`color-${name}`])?.match(/^#([\da-fA-F]{6})$/)?.[1];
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
  ...['ink', 'muted', 'accent', 'warning', 'caution', 'positive'].flatMap((text) => ['canvas', 'panel', 'raised'].map((surface) => [text, surface])),
  ['on-accent', 'accent'],
  ['on-accent', 'caution'],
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

// The staging (WEB-15). The spots are read from the decoded images: of the tile its lightest and darkest, and of the cornice, for each
// stretch of it, the one that is lightest over the shaded wall, with its alpha. The lit wall has one brightest and one darkest spot, for any
// text at any height. `LIT_FROM` is where the stretches begin, in CSS px from
// the top. A changed image has a new name and needs new values.
const LIT_FROM = [0, 4, 8, 12, 16, 24, 40, 64, 96];
const IMAGES: Record<string, { litWall: string; bright: Colour; dark: Colour; tile: string; lightest: Colour; darkest: Colour; cornice: string; lit: Colour[] }> = {
  walnut: { litWall: 'lit-walnut.c6c858a8.webp', bright: [63, 47, 30], dark: [0, 0, 0],
    tile: 'wall-walnut.a19a9420.webp', lightest: [54, 37, 27], darkest: [12, 4, 0], cornice: 'cornice-walnut.caeffea7.webp',
    lit: [[178, 141, 115, 1], [138, 107, 77, 1], [105, 78, 58, 1], [85, 63, 43, 1], [75, 58, 38, 1], [59, 43, 32, 1], [53, 41, 29, 1], [52, 39, 30, 0.945], [43, 33, 23, 0.525]] },
  midnight: { litWall: 'lit-midnight.a139b891.webp', bright: [42, 54, 61], dark: [0, 0, 6],
    tile: 'wall-midnight.273751b7.webp', lightest: [30, 42, 65], darkest: [0, 10, 24], cornice: 'cornice-midnight.4aa567c8.webp',
    lit: [[122, 154, 184, 1], [86, 113, 143, 1], [58, 84, 109, 1], [44, 66, 86, 1], [36, 56, 75, 1], [28, 44, 59, 1], [23, 35, 47, 1], [15, 27, 37, 0.929], [4, 5, 12, 0]] },
  forest: { litWall: 'lit-forest.fc28063b.webp', bright: [47, 53, 33], dark: [0, 0, 0],
    tile: 'wall-forest.791917ed.webp', lightest: [33, 45, 29], darkest: [4, 15, 2], cornice: 'cornice-forest.2c67a926.webp',
    lit: [[142, 150, 115, 1], [104, 114, 81, 1], [78, 87, 59, 1], [59, 68, 40, 1], [52, 60, 37, 1], [40, 48, 27, 1], [37, 42, 24, 1], [35, 40, 22, 0.945], [28, 32, 19, 0.525]] },
  ebony: { litWall: 'lit-ebony.31a298e9.webp', bright: [52, 50, 46], dark: [0, 0, 0],
    tile: 'wall-ebony.354943fb.webp', lightest: [34, 34, 34], darkest: [5, 5, 5], cornice: 'cornice-ebony.f37a1b3d.webp',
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

it.each(names)('hangs %s under the lamp with a photograph of its own wall, named by its content', (name) => {
  const { litWall } = IMAGES[name];
  const own = name === fallback ? /\n  :root \{([^}]*--photo-entry[^}]*)\}/ : new RegExp(`:root\\[data-theme="${name}"\\] \\{([^}]*--photo-entry[^}]*)\\}`);
  expect(own.exec(theme)?.[1]).toContain(`--wall-lit: url('/walls/${litWall}');`);
  const bytes = readFileSync(new URL(`../public/walls/${litWall}`, import.meta.url));
  expect(litWall).toBe(`lit-${name}.${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}.webp`);
});

it('stands every view before the same wall, in the same light', () => {
  // The room list is in the shell. The lobby, a room with its views and Settings are each a conversation with one scrolling list.
  const wall = staged('.shell, .conversation');
  for (const layer of ['wall-shade', 'tile-wall']) expect(wall).toContain(`var(--${layer})`);
  // By the width and from the top: the keyboard does not move it.
  expect(staged('.shell::before, .conversation::before')).toContain('background: var(--wall-lit) 0 var(--band-top, 0px) / 100% auto no-repeat;');
  expect(staged('.chat-scroll::before')).toContain('var(--light-air)');
  // No view changes them for itself. A theme sample draws the tile again, with the cornice as its light.
  for (const [layer, uses] of [['wall-lit', 1], ['tile-wall', 2], ['cornice', 1], ['light-air', 1]] as const) {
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
  expect(rules).not.toMatch(/background-attachment|background:[^;]*\b(?:fixed|local)\b|bg-(?:fixed|local)\b/);
  // The one blur is the glass's own.
  // Besides it only the @supports query names a blur.
  expect(rules.match(/blur\((?!1px)/g)).toHaveLength(1);
  expect(shared('glass-filter')).toMatch(/^blur\(16px\)/);
  for (const [, value] of rules.matchAll(/(?<![(\w-])(?:-webkit-)?backdrop-filter: ([^;)]+\)?);/g)) {
    expect(['var(--glass-filter)', 'none']).toContain(value);
  }
  const staging = rules.slice(rules.indexOf('.shell, .conversation {'));
  expect(staging).toContain('--tile-paper');
  // What repeats is a mark of work, and it does so evenly and without an end (T425).
  const endless = rules.match(/[^\n]*infinite[^\n]*/g)!;
  expect(endless).toHaveLength(5);
  for (const line of endless) expect(line).toMatch(/animation: (?:pending-spin 1s linear|progress-run 1\.6s ease-in-out) infinite;/);
});

it('keeps the marks of a working conversation turning for as long as the work lasts', () => {
  // The spinner of the status, of a run and of the plan turns whatever the device asks for: nothing else says that the work goes on.
  expect(bodies('.status-spinner')).toContain('animation: pending-spin 1s linear infinite;');
  expect(bodies('.sheet li[data-state="current"] .plan-mark::after')).toContain('animation: pending-spin 1s linear infinite;');
  expect(rules).toContain('  .tab-mark[data-state="working"] { animation: pending-spin 1s linear infinite; }');
  // One name, one definition, and nothing that would end or hold it.
  expect(rules.match(/@keyframes pending-spin \{ to \{ transform: rotate\(360deg\); \} \}/g)).toHaveLength(1);
  expect(rules).not.toMatch(/animation-(?:iteration-count|play-state|duration)|animation: none/);
});

it('leaves the surface colour where a tile or a cornice has not loaded', () => {
  const papers = ['.lobby-row', '.screen-card', '.notice-card', '.notice-panel'];
  // The cornice lies on the first two, whose wall is under it.
  for (const selector of ['.shell', '.conversation', '.chat-input', '.message', '.chat-card', '.sheet', ...papers]) {
    expect(rules.split(`\n  ${selector} {`)[1]?.split('}')[0], selector).toMatch(/(?<![\w:-])bg-(?:panel|canvas)(?![\w/-])/);
  }
  const paper = staged(papers.join(', '));
  expect(paper).toContain('background-image: var(--tile-paper);');
  expect(shared('tile-paper')).toBe(`url('/walls/${PAPER.file}')`);
  // A `background` there would take the colour away.
  expect(paper + staged('.shell, .conversation')).not.toMatch(/background:/);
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

it('keeps the copy button of a code block outside the part that scrolls, and no code under it (ARCH-11)', () => {
  const frame = staged('.code-frame');
  expect(frame).toMatch(/ relative z-2 .*bg-canvas/);
  // Clipping would cut the pressing area, and a scroll of the frame would take the button along.
  expect(frame).not.toContain('overflow');
  const code = staged('.code-frame > pre');
  expect(code).toMatch(/ static .*bg-transparent; box-shadow: none;/);
  // The button's width, its distance from the edge and as much again as the gap.
  expect(code).toContain('margin-right: calc(var(--size-small) + var(--spacing) * 2);');
  expect(staged('.code-copy')).toMatch(/ absolute top-1 right-1 .*size-\(--size-small\)/);
  expect(staged('.code-copied')).toMatch(/ pointer-events-none absolute .*bg-canvas /);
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

/** A colour and its alpha as a theme draws it: a role, `transparent` or a `color-mix` of those. */
function paint(tokens: Record<string, string>, value: string): [Colour, number] {
  if (value === 'transparent') return [BLACK, 0];
  const role = /^var\(--(?:color|tone)-([\w-]+)\)$/.exec(value)?.[1];
  if (role) return [colour(tokens, role), 1];
  const [, first, share, second] = /^color-mix\(in srgb, (.+) (\d+)%, (transparent|var\(--(?:color|tone)-[\w-]+\))\)$/.exec(value)!;
  const parts = [[paint(tokens, first), Number(share) / 100], [paint(tokens, second), 1 - Number(share) / 100]] as const;
  const alpha = parts.reduce((sum, [[, own], part]) => sum + own * part, 0);
  return [BLACK.map((_, at) => parts.reduce((sum, [[of, own], part]) => sum + of[at] * own * part, 0) / alpha), alpha];
}
const GLASS = ['thin', 'mid', 'dense', 'gold', 'caution'] as const;
/** Each glass twice: solid, where nothing blurs or the owner wants no transparency, and see-through. */
const glass = (name: string) => {
  const seen = [...rules.matchAll(new RegExp(`--glass-${name}:\\s*(color-mix[^;]+);`, 'g'))].map(([, value]) => value);
  expect(seen, name).toHaveLength(1);
  return [shared(`solid-${name}`), ...seen];
};
/** The brightest spot of the sheen on a pane, read from the decoded image: its colour and its alpha. */
const SHEEN = { file: 'glass-sheen.db9a8138.webp', tone: [255, 238, 208], alpha: 19 / 255 };

/** Every ratio of a theme with its place, the least first. */
function measured(name: string) {
  const tokens = ofTheme(name);
  const of = (role: string) => colour(tokens, role);
  const image = IMAGES[name];
  const [, shade] = strength('wall-shade');
  const [air, airAlpha] = strength('light-air');
  const press = theme.match(/:active \{ opacity: ([\d.]+); box-shadow: inset 0 0 0 100vmax rgb\(0 0 0 \/ ([\d.]+)\); \}/)!;
  const [pressed, dark] = press.slice(1).map(Number);
  const found: [number, string][] = [];

  // `lamp` is the reflection over the text and `fill` the surface of its own that it stands on.
  const see = (place: string, text: string, ground: Colour, { lamp = true, fill }: { lamp?: boolean; fill?: Colour } = {}) => {
    const lit = (seen: Colour) => lamp ? over(air, airAlpha, seen) : seen;
    const label = of(text);
    found.push([ratio(lit(label), lit(fill ?? ground)), `${text} on ${place}`]);
    const under = over(BLACK, dark, fill ?? ground);
    found.push([ratio(lit(over(label, pressed, ground)), lit(over(under, pressed, ground))), `pressed ${text} on ${place}`]);
  };

  const texts = ['ink', 'muted', 'accent', 'warning', 'positive'];
  // The cornice at each height, as a sample in Settings shows it.
  const shaded = (spot: Colour) => over(BLACK, shade, spot);
  const band = (at: number) => {
    const spot = image.lit[LIT_FROM.findLastIndex((from) => from <= at)];
    return over(BLACK, visor(at), over(spot, spot[3], shaded(image.lightest)));
  };
  const heights = Array.from({ length: parseFloat(shared('band-height')) * PX }, (_, at) => at);
  for (const at of heights) for (const text of texts) see(`the cornice at ${at} px`, text, band(at), { lamp: false });
  // The wall under the lamp, and the dim tile that one which has not loaded leaves. Any text can be at any height of them.
  const walls: [string, Colour][] = [
    ['the brightest lit wall', image.bright], ['the darkest lit wall', image.dark],
    ['the lightest dim wall', shaded(image.lightest)], ['the darkest dim wall', shaded(image.darkest)],
  ];
  for (const [place, wall] of walls) {
    for (const text of texts) see(place, text, wall);
    see(place, 'on-accent', wall, { fill: of('accent') });
  }

  // Glass. A blur only evens out what is behind, so the lightest spot of that is the bound. The conversation passes behind the input box
  // and what floats over it: there it can be a gold button or a white photograph.
  // The lit surface under the tabs, over the light of the lamp or without it. The muted tone is not written on it.
  const stage = paint(tokens, shared('stage'))[0];
  const quiet = paint(tokens, shared('tone-quiet'))[0];
  for (const text of ['ink', 'accent', 'warning']) see('the lit surface under the tabs', text, stage);
  found.push([ratio(over(air, airAlpha, quiet), over(air, airAlpha, stage)), 'quiet text on the lit surface under the tabs']);
  // The strip of the tabs, with the fill of a tab that is not shown and without it.
  const [strip, dim] = paint(tokens, shared('strip'));
  const [tab, faint] = strength('tab-fill');
  for (const [place, wall] of walls) {
    const ground = over(strip, dim, wall);
    for (const text of ['ink', 'muted', 'accent']) {
      see(`the strip on ${place}`, text, ground, { lamp: false });
      see(`a recessed tab on ${place}`, text, over(tab, faint, ground), { lamp: false });
    }
  }
  // The switch between the views lies in a groove on the wall of the header, and the chosen one on gold in it.
  const [groove, cut] = paint(tokens, shared('fill-well'));
  for (const [place, wall] of walls) {
    const ground = over(groove, cut, wall);
    for (const text of ['ink', 'muted', 'accent']) see(`the switch on ${place}`, text, ground, { lamp: false });
    for (const value of glass('gold')) see(`the chosen view on ${place}`, 'accent', over(...paint(tokens, value), ground), { lamp: false });
  }
  walls.push(['the lit surface under the tabs', stage]);
  const passing: [string, Colour][] = [...walls, ['a gold button', of('accent')], ['a white photograph', [255, 255, 255]]];
  const all = ['ink', 'muted', 'accent', 'warning', 'caution'];
  const [fill, share] = paint(tokens, shared('fill-button'));
  const [well, depth] = paint(tokens, shared('fill-well'));
  const smoke = Number(/ brightness\(([\d.]+)\)$/.exec(shared('glass-filter'))![1]);
  for (const kind of GLASS) {
    for (const [form, value] of glass(kind).entries()) {
      const [tone, alpha] = paint(tokens, value);
      // Muted text on the gold tint takes the ink, and a warning's glass holds no accent.
      const written = kind === 'gold' ? ['ink', 'accent', 'warning', 'caution'] : kind === 'caution' ? ['ink', 'muted', 'warning', 'caution'] : all;
      const floats = kind !== 'thin' && kind !== 'gold';
      for (const [place, wall] of floats ? passing : walls) {
        // The lamp's reflection is over the list alone, not over what floats above it.
        const lamp = !passing.slice(walls.length).some(([name]) => name === place);
        // What scrolls has no live blur, and with it no smoke: the bare wall is behind it.
        const pane = over(tone, alpha, kind === 'thin' || kind === 'gold' ? wall : wall.map((value) => value * smoke));
        const where = `${form ? 'see-through' : 'solid'} ${kind} glass on ${place}`;
        const grounds: [string, Colour][] = [[where, pane]];
        if (kind === 'thin' || kind === 'mid' || kind === 'dense') grounds.push([`the sheen of ${where}`, over(SHEEN.tone, SHEEN.alpha, pane)]);
        for (const [spot, ground] of grounds) {
          for (const text of written) see(spot, text, ground, { lamp });
          if (kind === 'gold' || kind === 'caution') continue;
          for (const text of ['ink', 'accent']) see(`a button on ${spot}`, text, ground, { lamp, fill: over(fill, share, ground) });
          see(`a filled pill on ${spot}`, 'on-accent', ground, { lamp, fill: of('accent') });
          for (const text of ['ink', 'muted', 'accent']) see(`a well in ${spot}`, text, over(well, depth, ground), { lamp });
        }
      }
    }
  }

  for (const [r, g, b, alpha] of [PAPER.lightest, PAPER.darkest]) {
    for (const surface of ['panel', 'canvas']) {
      const ground = over([r, g, b], alpha, of(surface));
      for (const text of texts) see(`the grain on ${surface}`, text, ground);
      for (const fill of ['accent', 'positive']) see(`the grain on ${surface}`, 'on-accent', ground, { fill: of(fill) });
      for (const text of texts) see(`a raised part of the grain on ${surface}`, text, ground, { fill: of('raised') });
    }
  }
  for (const text of texts) {
    see('a raised surface', text, of('raised'));
    see('a flat surface', text, of('canvas'), { lamp: false });
  }
  return found.sort(([a], [b]) => a - b);
}

it.each(names)('%s: keeps every text readable on the wall, the light, the paper and the glass (WCAG AA)', (name) => {
  const [[least, place]] = measured(name);
  expect(least, place).toBeGreaterThanOrEqual(4.5);
});

it.each(names)('%s: keeps the colour of a Yammy run readable and apart from the accent (WEB-64)', (name) => {
  const root = name === fallback ? ':root' : `:root[data-theme="${name}"]`;
  const own = declared(rules.split(`\n  ${root} { --tone-yammy:`)[1]?.split('}')[0].replace(/^/, '--tone-yammy:') ?? '');
  expect(Object.keys(own)).toEqual(['tone-yammy', 'tone-yammy-fill']);
  const tokens = { ...ofTheme(name), 'color-yammy': own['tone-yammy'], 'color-yammy-fill': own['tone-yammy-fill'] };
  const fill = colour(tokens, 'yammy-fill'), lit = paint(tokens, shared('yammy-lit'))[0];
  const [air, alpha] = strength('light-air');
  for (const ground of [fill, lit]) {
    for (const text of ['yammy', 'ink', 'muted']) {
      // A recessed tab has the muted tone on the fill, and the shown one and one under the pointer the ink on the lit fill.
      if (text === 'muted' && ground === lit) continue;
      expect(ratio(colour(tokens, text), ground), text).toBeGreaterThanOrEqual(4.5);
      expect(ratio(over(air, alpha, colour(tokens, text)), over(air, alpha, ground)), `${text} under the lamp`).toBeGreaterThanOrEqual(4.5);
    }
    // The marks of the states are told from the tab.
    for (const mark of ['accent', 'warning', 'muted', 'positive']) expect(ratio(colour(tokens, mark), ground), mark).toBeGreaterThanOrEqual(3);
  }
  // The header of an omakase room and its row on home have buttons and a word in these on the fill (WEB-68).
  for (const text of ['accent', 'warning']) expect(ratio(colour(tokens, text), fill), text).toBeGreaterThanOrEqual(4.5);
  // The gold is warm, with the least blue. This one has the most, so it is neither the accent nor the ring of a working conversation.
  const [r, g, b] = colour(tokens, 'yammy'), [red, green, blue] = colour(tokens, 'accent');
  expect(b).toBeGreaterThan(Math.max(r, g));
  expect(blue).toBeLessThan(Math.min(red, green));
});

it('gives a Yammy tab a fill, an edge and a word of its colour, and a planning agent\'s message the same', () => {
  for (const selector of ['.conversation-tab[data-mark="yammy"]', '.planner-message', '.room-row[data-mark="omakase"]', '.conversation-heading[data-mark="omakase"]']) {
    expect(bodies(selector)).toContain('background-color: var(--tone-yammy-fill);');
    expect(bodies(selector)).toMatch(/border-color: color-mix\(in srgb, var\(--tone-yammy\)/);
  }
  for (const selector of ['.tab-word', '.planner-mark']) expect(bodies(selector)).toContain('color: var(--tone-yammy);');
  // After the rule of the owner's message, whose tint it replaces.
  expect(rules.indexOf('\n  .planner-message {')).toBeGreaterThan(rules.lastIndexOf('\n  .owner-message {'));
});

it('lights a waiting omakase row without changing its border width', () => {
  const selector = '.room-row[data-mark="omakase"][data-waits="true"]';
  const lit = bodies(selector);
  expect(rules.indexOf(selector)).toBeGreaterThan(rules.indexOf('.room-row[data-mark="omakase"] {'));
  expect(lit).toContain('border-color: var(--tone-yammy)');
  expect(lit).toContain('inset 0 0 0 .5px var(--tone-yammy)');
  expect(lit).toContain('0 0 1.25rem -.25rem');
  expect(lit).toContain('var(--tone-yammy-fill) 80%');
  expect(bodies('.room-wait-pill')).toContain('whitespace-nowrap');
  expect(bodies('.room-question')).toContain('1.05rem');
});

it.each(names)('%s: draws the whole room of an omakase project in the Yammy colour, and its text stays readable (WEB-68)', (name) => {
  const room = '.conversation[data-mark="omakase"]';
  const own = declared(bodies(room));
  expect(Object.keys(own).sort()).toEqual(['color-accent', 'color-canvas', 'color-edge', 'color-panel', 'color-raised']);
  // What is made of these is made again in the room: the tabs, the panes, their glass and their solid form.
  for (const first of ['stage', 'tone-caution', 'glass-thin: color-mix', 'glass-thin: var']) {
    expect(rules).toMatch(new RegExp(`:root, ${room.replace(/[.[\]]/g, '\\$&')} \\{\\s*--${first.replace(/[(]/g, '\\(')}`));
  }
  const yammy = declared(rules.split(`\n  ${name === fallback ? ':root' : `:root[data-theme="${name}"]`} { --tone-yammy:`)[1].split('}')[0].replace(/^/, '--tone-yammy:'));
  const hex = (of: Colour) => `#${of.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
  const fill = colour({ 'color-fill': yammy['tone-yammy-fill'] }, 'fill');
  const dark = (value: string) => hex(fill.map((part) => part * Number(value.match(/fill\) (\d+)%, black/)![1]) / 100));
  const tokens = { ...ofTheme(name), 'color-accent': yammy['tone-yammy'], 'color-raised': yammy['tone-yammy-fill'],
    'color-canvas': dark(own['color-canvas']), 'color-panel': dark(own['color-panel']) };
  for (const [text, surface] of drawnOn) expect(contrast(tokens, text, surface), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
  // The shown tab, and the pane of the owner's message and of the chosen view.
  for (const text of ['ink', 'accent']) {
    for (const pane of ['stage', 'solid-gold']) expect(ratio(colour(tokens, text), paint(tokens, shared(pane))[0]), `${text} on ${pane}`).toBeGreaterThanOrEqual(4.5);
  }
});

/** The selector lists of the rules that name a token. */
const users = (name: string) => [...rules.matchAll(/^ {2}([^\s{][^{]*) \{([^}]*)\}/gm)]
  .filter(([, , body]) => body.includes(`var(--${name})`)).map(([, selectors]) => selectors);
const bodies = (selector: string) => rules.split(`\n  ${selector} {`).slice(1).map((after) => after.split('}')[0]).join('\n');

it('draws no image frame: the light over the list is the only border image', () => {
  expect(rules).not.toMatch(/piece-(?:frame|plate|ticket)/);
  expect([...rules.matchAll(/border-image[\w-]*:/g)]).toHaveLength(1);
  expect(rules).not.toMatch(/clip-path|mask(?:-image)?:/);
});

it.each([
  ['.message:not(.owner-message)', 'glass-thin'], ['.owner-message', 'glass-gold'], ['.chat-stage + .chat-input', 'glass-mid'], ['.chat-card', 'glass-mid'],
  ['.status-dock .status-pill', 'glass-dense'], ['.toast', 'glass-dense'], ['.toast-coin', 'solid-caution'], ['.sheet', 'glass-dense'],
])('lays %s on %s', (selector, token) => {
  expect(users(token).some((list) => list.split(', ').includes(selector))).toBe(true);
});

it.each(names)('%s: tells a button by an edge of 3:1 against its pane on every side (WCAG 1.4.11)', (name) => {
  const tokens = ofTheme(name);
  const sides = [...shared('edge-gold').matchAll(/var\(--color-accent\) (\d+)%/g)].map(([, share]) => Number(share) / 100);
  expect(sides).toHaveLength(3);
  for (const kind of ['thin', 'mid', 'dense']) {
    const pane = paint(tokens, shared(`solid-${kind}`))[0];
    for (const side of sides) expect(ratio(over(colour(tokens, 'accent'), side, pane), pane), kind).toBeGreaterThanOrEqual(3);
  }
});

it('tells a filter from what cannot be pressed: it keeps the gold edge, and only its words are quieter', () => {
  const filter = bodies('.chat-actions.setting-choices button:not([aria-pressed="true"])');
  expect(filter).toContain('color: var(--tone-quiet);');
  expect(filter).not.toMatch(/border|text-muted|opacity/);
  // Drawn low, so the rows of wrapped ones stand a finger's size apart.
  expect(bodies('.chat-actions.setting-choices button')).toContain('min-height: var(--size-small);');
  expect(bodies('.chat-actions.setting-choices')).toContain('row-gap: calc(var(--size-touch) - var(--size-small));');
});

it('keeps the first letters of a room\'s name in the header, and its views scroll in what is left (WEB-10)', () => {
  expect(shared('name-least')).toBe('4.5rem');
  // The name grows from there and does not go below.
  expect(bodies('.heading-name')).toContain('flex: 1 0 var(--name-least);');
  // The groove stays in its place, and the line in it scrolls.
  expect(rule('.room-tabs')).toContain(' min-w-0;');
  expect(rule('.room-tabs')).not.toContain('overflow');
  expect(rule('.room-tabs-line')).toMatch(/ relative flex min-w-0 overflow-x-auto overflow-y-hidden .*touch-action: pan-x;/);
  // Back, a new conversation, the menu and each view keep a finger's size.
  expect(rule('.conversation-heading button')).toContain('w-(--size-target) shrink-0 ');
  expect(rule('.tool')).toContain(' size-(--size-target) shrink-0 ');
  expect(rule('.conversation-heading .room-tabs button')).toMatch(/ min-w-\(--size-target\) .*whitespace-nowrap/);
});

it('makes no size again in an omakase room, where the finger\'s size would name itself and be lost (WEB-68)', () => {
  const again = rules.split(':root, .conversation[data-mark="omakase"] {').slice(1).map((after) => after.split('}')[0]).join('\n');
  expect(again).toContain('--glass-mid:');
  expect(again).not.toMatch(/--(?:size-|name-least)/);
  expect(rules).toMatch(/\n {2}:root \{[^}]*--size-touch: max\(2\.75rem, var\(--size-target\)\);/);
  // The word stands under the name and takes none of the switch's width.
  expect(bodies('.conversation-heading[data-mark="omakase"] .heading-name')).toContain('flex-col');
});

it('gives the switch a second header line where larger text leaves no room for one view beside the name (WEB-10)', () => {
  expect(rules).toContain('container: shell / inline-size;');
  const [, limit, second] = /@container shell \(width < (\d+)rem\) \{\n([^]*?)\n {2}\}/.exec(rules)!;
  const wraps = second.split('\n').map((line) => line.trim());
  // What follows the height of the header follows this one too.
  expect(wraps).toContain('.conversation:has(.room-tabs, .heading-update) { --size-header: calc(var(--size-target) * 2); }');
  expect(wraps).toContain('.conversation-heading { flex-wrap: wrap; }');
  // The name asks for no width, so the first line never breaks, and the switch comes after the menu button.
  expect(wraps).toContain('.heading-name { flex: 1 1 0; }');
  expect(wraps).toContain('.conversation-heading > :is(.heading-views, .heading-update) { order: 1; flex: 1 0 100%; }');

  const rem = (value: string) => Number(/([\d.]+)rem/.exec(value)![1]);
  const button = rem(shared('size-touch'));
  const name = rem(shared('name-least'));
  const sides = 2 * rem(token('spacing')!);
  const view = 5; // The longest word of a view, "Previews", at 13 of 16 px with its sides.
  for (const [width, text] of [[320, 16], [360, 16], [360, 18], [360, 20], [360, 24], [360, 32], [360, 40], [430, 24], [320, 32]]) {
    const line = width / text - sides;
    const at = `${width} px, text of ${text} px`;
    if (width / text >= Number(limit)) expect(line - 3 * button - name, at).toBeGreaterThanOrEqual(view);
    else {
      expect(line - button, at).toBeGreaterThanOrEqual(view);
      expect(line - 2 * button, at).toBeGreaterThan(0);
      if (text <= 24) expect(line - 2 * button, at).toBeGreaterThanOrEqual(name);
    }
  }
});

it('keeps the header and the tab line in their places (WEB-50)', () => {
  expect(rules).not.toMatch(/--step\b|data-reading|data-tabbed|--list-head|--heading-(shown|press)/);
  for (const selector of ['.conversation-heading', '.tab-strip', '.tab-strip ~ * .chat-stage']) {
    expect(bodies(selector), selector).not.toMatch(/transform|transition|opacity|margin-top/);
  }
});

it('blurs only behind what the conversation passes under, and nothing that scrolls (WEB-15)', () => {
  const surfaces = users('glass-filter');
  expect(surfaces).toEqual(['.chat-input, .status-dock .status-pill, .toast, .sheet']);
});

it.each(names)('%s: writes the quiet words of a sheet well above the least contrast', (name) => {
  expect(bodies('.sheet')).toContain('--color-muted: var(--tone-quiet);');
  const tokens = ofTheme(name);
  const pane = over(SHEEN.tone, SHEEN.alpha, paint(tokens, shared('solid-dense'))[0]);
  expect(ratio(paint(tokens, shared('tone-quiet'))[0], pane)).toBeGreaterThanOrEqual(7);
});

it('is solid where the owner asks for less transparency, and draws its sheen from one image', () => {
  const [, solid] = /@media \(prefers-reduced-transparency: reduce\) \{\s*:root, [^{]* \{([^}]*)\}/.exec(rules)!;
  for (const kind of GLASS) expect(solid).toContain(`--glass-${kind}: var(--solid-${kind});`);
  expect(shared('glass-sheen')).toBe(`url('/walls/${SHEEN.file}')`);
  const bytes = readFileSync(new URL(`../public/walls/${SHEEN.file}`, import.meta.url));
  expect(SHEEN.file.split('.')[1]).toBe(createHash('sha256').update(bytes).digest('hex').slice(0, 8));
});

it('cuts the status into the glass of the input box, where its quiet count was measured', () => {
  expect(bodies('.status-pill')).toContain('background-color: var(--fill-well);');
});

it('keeps the share of the plan on the narrowest screen and cuts the words of the status instead', () => {
  expect(bodies('.status-label')).toContain('min-w-0 truncate');
  expect(bodies('.plan-count')).toContain('shrink-0');
  // Its one rule is the one above: no width takes it away.
  expect(rules.match(/\.plan-count\b/g)).toHaveLength(1);
});

it('ends the list above the input box that the conversation passes behind, and above the status', () => {
  expect(bodies('.chat-stage + .chat-input')).toContain('margin-top: calc(0px - var(--console-height, 0px));');
  expect(bodies('.chat-stage .chat-scroll')).toMatch(/--list-foot: calc\(var\(--console-height, 0px\) \+ [^;]*; padding-bottom: var\(--list-foot\);/);
  // The scrollbar ends there too, so no part of it lies under the box.
  expect(rules).toContain('.chat-stage .chat-scroll::-webkit-scrollbar-track { margin-bottom: calc(var(--console-height, 0px) + var(--spacing));');
  // The room of the status is always kept, so the conversation does not move when work starts or ends: in a room its line has one height, and
  // in the lobby, where the status floats, the list ends above it.
  expect(bodies('.foot-line')).toContain('min-height: var(--size-touch);');
  expect(bodies('.chat-stage[data-docked] .chat-scroll')).toContain('var(--size-small)');
  expect(rules).not.toMatch(/:has\([^)]*(?:status-pill|toast-coin|status-spinner)/);
  // Nothing of the status or the toasts is a part of the list.
  expect(bodies('.status-dock')).toContain(' absolute ');
  expect(bodies('.toasts')).toContain(' absolute ');
});

it('keeps a tone for warnings that the accent does not come near', () => {
  for (const name of names) {
    const [caution, accent] = ['caution', 'accent'].map((role) => colour(ofTheme(name), role));
    expect(Math.hypot(...caution.map((value, at) => value - accent[at]))).toBeGreaterThan(70);
  }
});

it('rounds surfaces and buttons plainly, and fills the main action', () => {
  for (const selector of ['.message:not(.owner-message)', '.owner-message', '.chat-card']) {
    expect(bodies(selector), selector).toContain('border-radius: var(--radius-glass);');
  }
  expect(rule('.primary')).toContain('border-radius: var(--radius-control);');
  expect(rule('.primary')).toMatch(/ bg-accent /);
  // One filled action at a time: the Yammy button has the cream words and the gold edge of every button, and so has Stop.
  expect(rule('.yammy-button')).toMatch(/ text-ink .*border-radius: var\(--radius-control\);/);
  for (const button of ['.yammy-button', '.status-stop > span', '.newest-button']) expect(bodies(button), button).toContain('border-color: var(--edge-gold);');
  // What cannot be chosen is quieter by its ink and its fill. The faint tone of a disabled button would take the contrast away.
  expect(staged('.chat-actions.choices > :not(button:enabled, .chosen)')).toContain('text-muted opacity-100');
  // Send of a question that takes several is a row of its own under the options: nothing beside them widens the message.
  expect(bodies('.message > .choices-send')).toContain('margin-top: calc(var(--spacing) * 2);');
});

it('gives every view, sheet and panel a target of 44 px, also under a button that is drawn smaller', () => {
  expect(shared('size-touch')).toBe('max(2.75rem, var(--size-target))');
  expect(staged('.room-index, .conversation, .sheet, .notice-panel, .pair-panel')).toContain('--size-target: var(--size-touch);');
  expect([shared('size-control'), shared('size-small')]).toEqual(['2.25rem', '1.875rem']);
  // Every rule that draws a button at one of the smaller sizes has the pressing area that reaches past it.
  const [, reaching] = /\n  ([^\n]*::before) \{\s*content: ""; @apply absolute;\s*inset: min\(0px, \(100% - var\(--size-touch\)\) \/ 2\);/.exec(rules)!;
  for (const button of ['.chat-actions', '.home-actions', '.notice-next', '.primary', '.yammy-button', '.newest-button', '.toast-coin', '.toast-close', '.status-stop', '.exhibit-step', '.code-copy']) {
    expect(reaching).toContain(button);
  }
  expect(bodies('.status-open::before')).toContain('inset-block: calc((100% - var(--size-touch)) / 2);');
});

it('gilds the notice panel and nothing else', () => {
  expect(users('piece-gilt')).toEqual(['.notice-panel::before']);
  expect(rules.split('gilt-cap')).toHaveLength(2);
  const [, file, hash] = shared('piece-gilt').match(/^url\('\/walls\/([\w-]+\.([\da-f]{8})\.webp)'\)$/)!;
  expect(hash).toBe(createHash('sha256').update(readFileSync(new URL(`../public/walls/${file}`, import.meta.url))).digest('hex').slice(0, 8));
});

it('draws progress as a groove that the accent fills smoothly', () => {
  expect(staged('.progress-groove')).toMatch(/ bg-canvas;\s*box-shadow: inset /);
  expect(staged('.progress-groove > span')).toMatch(/ bg-accent;/);
  expect(rules).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*\.progress-groove > span \{ transition: width 0\.2s ease-out; \}/);
});

it('shares the width of a bar between its parts by their amounts alone (WEB-36)', () => {
  // The gap is a step of the spacing scale. No part begins with a width of its own or keeps a least one.
  expect(bodies('.progress-bar')).toMatch(/ flex .* gap-1;/);
  expect(bodies('.progress-groove')).toMatch(/ min-w-0 flex-1 /);
});

it('stands the count of a step at the right edge beside the first line of its title, and the delegated work under the title (WEB-36)', () => {
  // The column of the count is there with a count only, so that a title without one has the whole line.
  expect(bodies('.plan-steps > li')).toContain('grid-template-columns: auto minmax(0, 1fr);');
  expect(bodies('.plan-step-title, .plan-step-count')).toContain('align-self: baseline;');
  expect(bodies('.plan-step-count')).toMatch(/ font-normal text-muted; grid-column: 3;/);
  expect(bodies('.plan-steps .plan-delegated')).toContain('grid-column: 2;');
});

// Theme samples and the two pages outside a conversation (WEB-15).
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

it.each(names)('draws each sample with its own wall and band while %s is chosen', (chosen) => {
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
  expect(lamp).toMatch(/pointer-events-none absolute inset-x-0 -z-1 h-px;/);
  expect(lamp).toContain('top: calc(env(safe-area-inset-top) + var(--size-header));');
  expect(lamp).toContain('var(--light-sill)');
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

it('writes every text of every view in one scale, which follows the owner\'s text tokens', () => {
  const rem = (name: string) => Number(token(name)!.replace('rem', ''));
  const size = (name: string): number => {
    const value = token(name)!;
    const [, of, sign, step] = /^(?:calc\()?var\(--([\w-]+)\)(?: ([+-]) ([\d.]+)rem\))?$/.exec(value) ?? [];
    return of ? (of.startsWith('type-') ? size(of) : rem(of)) + Number(`${sign ?? '+'}${step ?? 0}`) : NaN;
  };
  // CSS px at the default setting.
  expect(Object.fromEntries(['display', 'heading-1', 'heading-2', 'body', 'secondary', 'caption', 'code'].map((name) => [name, size(`type-${name}`) * 16])))
    .toEqual({ display: 20, 'heading-1': 18, 'heading-2': 16, body: 15, secondary: 13, caption: 12, code: 13 });
  expect(token('type-body-leading')).toBe('calc(var(--leading-body) + 0.1)');
  expect(token('type-input')).toBe('max(1rem, var(--type-body))');
  // Each step states its size and its line height, and no rule or component takes a size past the scale.
  const steps = [...theme.matchAll(/^@utility (type-[\w-]+) \{([^}]*)\}/gm)];
  expect(steps).toHaveLength(10);
  for (const [, name, body] of steps) expect(body, name).toMatch(/font-size: var\(--type-[\w-]+\); line-height: /);
  const past = /(?<![\w-])(?:text-(?:body|small|title|heading|answer)|leading-(?:tight|snug|normal|relaxed|body))(?![\w-])/;
  const layers = rules.slice(rules.indexOf('@layer base {', rules.indexOf('--type-input:')));
  expect(layers).not.toMatch(past);
  // A mark or a chip in a line follows that line, and so do the glyphs, which are drawings.
  for (const [, value] of layers.matchAll(/font-size: ([^;]+);/g)) expect(value).toMatch(/^(?:0\.875em|var\(--type-caption\)|(?:calc\()?var\(--size-icon\).*)$/);
  const files = readdirSync(new URL('./', import.meta.url), { recursive: true, encoding: 'utf8' }).filter((file) => /(?<!\.spec)\.tsx$/.test(file));
  expect(files.filter((file) => past.test(readFileSync(new URL(file, import.meta.url), 'utf8')))).toEqual([]);
});

const rule = (selector: string) => theme.split('\n').find((line) => line.trimStart().startsWith(`${selector} {`)) ?? '';

it.each([
  ['body', ['type-body']],
  ['button, input, textarea', ['min-height: var(--size-target);']],
  ['input, textarea, select', ['type-input']],
  ['.conversation-heading', ['min-height: var(--size-header);']],
  ['.conversation-heading h1', ['type-heading-2']],
  ['.conversation-heading p', ['type-caption']],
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

it('draws the titles of a page, a sheet and an empty view in the display face and the rest in the text face', () => {
  for (const selector of ['h1', '.sheet h2', '.empty-line, .notice-empty']) {
    expect(rule(selector)).toContain('type-display');
  }
  // The header's title is smaller: it keeps the text face.
  expect(rule('.conversation-heading h1')).toContain('font-family: var(--font-sans)');
  expect(theme.match(/(?<![\w-])font-family: var\(--font-display\)/g)).toHaveLength(1);
  expect(theme.match(/@apply [^;]*type-display/g)).toHaveLength(3);
});

it('caps message text by the line length and the shell by its width', () => {
  expect(rule('.message, .chat-card')).toContain('max-width: var(--measure)');
  expect(bodies('.owner-message')).toContain('max-width: min(var(--owner-most), var(--measure));');
  expect(theme).toMatch(/\.shell \{\s*@apply [^;]*max-w-\(--shell-max\)/);
});

// The surfaces are drawn by the components themselves, so that a class or a place that changes is noticed.
it('leaves the room of one token at the right of what the agent wrote, and keeps the owner at the right (WEB-50)', () => {
  expect(shared('space-aside')).toBe('1.5rem'); // 24 CSS px
  expect(shared('owner-most')).toBe('82%');
  const capped = users('space-aside');
  expect(capped).toEqual(['.message-list > :is(.message:not(.owner-message), .chat-card)', '.message-list ~ .chat-card']);
  // The line length cap holds beside the room. No margin of the list and no padding of it takes the room.
  for (const selector of capped) expect(bodies(selector)).toMatch(/^ max-width: min\(var\(--measure\), 100% - [^;]*var\(--space-aside\)\); $/);
  expect(bodies('.owner-message')).toContain('max-width: min(var(--owner-most), var(--measure));');
  expect(rules).toContain('.owner-message { @apply ml-auto w-fit ');
  // Wide content scrolls in its own frame and does not widen the answer.
  expect(rule('.message pre')).toContain(' overflow-x-auto ');
  expect(rule('.table-frame')).toMatch(/ max-w-full .*overflow-x-auto /);

  const request = { id: 'r1', project: 'p', conversation: null, kind: 'install', reason: 'why', at: '', state: 'waiting', answer: null, words: '', result: '' } as const;
  const list = createElement(Messages, {
    lang: 'en', actions: {}, online: true, withdraw: () => {},
    conversation: {
      messages: [{ who: 'user', text: 'ask' }, { who: 'coordinator', text: 'answer' }, { who: 'user', text: 'Rights request r0 (install): done' }],
      partial: 'being written', waiting: [{ id: 'w', text: 'waits' }],
    } as unknown as Conversation,
    outgoing: [{ id: 'o', text: 'on its way', photos: [], state: 'sending' }] as never,
    // A finished request's card stands in the list, where the message that tells its end was.
    rights: {
      finished: [{ ...request, id: 'r0', state: 'done', answer: 'once' }],
      card: (finished) => createElement(RightsCard, { lang: 'en', request: finished, online: true, className: 'mx-0 mt-0' }),
    },
  });
  const talk = createElement('div', { className: 'chat-scroll' }, list,
    createElement(Question, {
      lang: 'en', approval: { id: 'a', action: 'plan' }, questions: [{ text: 'which', options: [{ label: 'one' }] }],
      disabled: false, decide: async () => true, fill: () => {},
    }),
    createElement(RightsCards, { lang: 'en', requests: [request], online: true }));
  const page = new JSDOM(renderToStaticMarkup(talk)).window.document;
  const all = (selector: string) => [...page.querySelectorAll(selector)];
  const roomy = all(capped.join(', '));
  const answers = all('article.message:not(.owner-message)');
  const cards = all('.chat-card');
  // Two answers, one of them being written. The finished request, the plan approval, the question and the waiting request.
  expect([answers.length, cards.length]).toEqual([2, 4]);
  expect(all('.message-list > .chat-card')).toHaveLength(1);
  expect(roomy).toEqual(expect.arrayContaining([...answers, ...cards]));
  expect(roomy).toHaveLength(answers.length + cards.length);
  const owner = all('.owner-message');
  expect(owner).toHaveLength(3); // sent, waiting and on its way
  expect(owner.filter((element) => roomy.includes(element))).toEqual([]);

  // Cards of the other views, of sheets and of the input box are no messages: no list stands before them. A report on such a card is none either.
  const others = new JSDOM(`<div class="chat-scroll"><div class="chat-card"><article class="message"></article></div></div>
    <div class="sheet"><article class="message"></article></div><div class="chat-input"><section class="chat-card"></section></div>`).window.document;
  expect(others.querySelectorAll(capped.join(', '))).toHaveLength(0);
});

it('keeps the empty input box within 6rem and its tools at the token sizes', () => {
  const rem = (name: string) => Number(token(name)!.match(/^([\d.]+)rem$/)![1]);
  const box = rule('.composer');
  expect(box).toMatch(/ border border-edge .*border-radius: calc\(var\(--size-target\) \/ 2\);/);
  expect(rule('.tool')).toContain(' size-(--size-target) ');
  expect(rule('.tool-row')).toContain('"photo field model voice send"');
  // The model's word takes at most a third of the box, and a text of several lines leaves it with the tools (WEB-38).
  expect(rule('.tool-row')).toContain('fit-content(33.333%)');
  expect(rule('.composer[data-tall] .tool-row')).toContain('"photo . model voice send"');
  // With the time of the prompt cache it takes two fifths. The word is cut and the time is not (WEB-65).
  expect(rule('.tool-row:has(> .model-control[data-cache])')).toContain('fit-content(40%)');
  expect(rule('.model-control > .model-word')).toContain('truncate');
  expect(rule('.cache-clock')).toMatch(/ shrink-0 .*whitespace-nowrap;/);
  expect(rule('.icon')).toContain('size-(--size-icon)');
  expect(rule('.attachments button')).toContain('size-(--size-target)');
  const field = theme.match(/\.composer textarea \{([^}]*)\}/)![1];
  expect(field).toContain('border-0');
  expect(field).toContain('padding-block: calc((var(--size-target) - var(--type-input) * var(--leading-body)) / 2);');
  expect(field).toContain('max-height: calc(var(--size-target) + (var(--input-lines-max) - 1) * var(--type-input) * var(--leading-body));');
  // The padding makes one line exactly a tool high, if the text itself fits in that height.
  expect(Number(token('leading-body'))).toBeLessThanOrEqual(rem('size-target'));
  const border = 1 / 16;
  expect(2 * rem('size-target') + 2 * rem('space-tools') + 2 * border).toBeLessThanOrEqual(6);
});
