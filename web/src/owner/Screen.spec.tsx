import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import catalog from '@catalog';
import { bind, type Sources } from './bind';
import { PARTS } from './parts';
import { Screen } from './Screen';

const onAction = vi.fn();
const onLink = vi.fn();
const request = vi.fn(() => { throw new Error('A part made a network request.'); });
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', request);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  expect(request).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

type Part = Record<string, unknown>;
const define = (parts: Part[], more: object = {}) => ({ format: 1, catalog: 1, id: 'sample', title: 'Sample', parts, ...more });
/** A definition whose root column holds the given parts. */
const column = (parts: Part[], more?: object) =>
  define([{ id: 'root', part: 'column', children: parts.map((_, index) => `p${index}`) }, ...parts.map((part, index) => ({ id: `p${index}`, ...part }))], more);
const rooms = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `r${index}`, name: `Room ${index}`, state: 'idle', status: '', secret: 'x' }));
const show = (definition: unknown, sources: Sources = { rooms: rooms(2) }, disabled = false, lang: 'en' | 'ko' = 'en') =>
  act(async () => root.render(<Screen {...{ lang, definition, sources, onAction, onLink, disabled }} />));
const texts = (selector: string) => [...host.querySelectorAll(selector)].map(({ textContent }) => textContent);
const button = (label: string) => [...host.querySelectorAll('button')].find(({ textContent }) => textContent === label)!;

it('has one component per catalog part and no other', () => {
  expect(Object.keys(PARTS).sort()).toEqual(Object.keys(catalog.parts).sort());
});

it('draws every catalog part', async () => {
  const definition = define([
    { id: 'root', part: 'column', children: ['card', 'row', 'divider', 'list'] },
    { id: 'card', part: 'card', children: ['heading', 'text'] },
    { id: 'heading', part: 'heading', text: 'Title' },
    { id: 'text', part: 'text', text: 'Body', tone: 'muted' },
    { id: 'row', part: 'row', children: ['badge', 'button', 'link'] },
    { id: 'badge', part: 'badge', text: 'New', tone: 'warning' },
    { id: 'button', part: 'button', label: 'Ask', action: 'ask' },
    { id: 'link', part: 'link', label: 'Lobby', target: 'lobby' },
    { id: 'divider', part: 'divider' },
    { id: 'list', part: 'list', items: { path: '/names' }, child: 'name' },
    { id: 'name', part: 'text', text: { item: '' } },
  ], { data: { names: ['a', 'b'] }, actions: { ask: { request: 'Check it' } } });
  expect(new Set(definition.parts.map(({ part }) => part))).toEqual(new Set(Object.keys(catalog.parts)));
  await show(definition);
  expect(texts('h2')).toEqual(['Title']);
  expect(host.querySelector('p')!.className).toContain('text-muted');
  expect(host.querySelector('span')!.className).toContain('text-warning');
  expect(texts('button')).toEqual(['Ask', 'Lobby']);
  expect(host.querySelectorAll('hr')).toHaveLength(1);
  expect(texts('li')).toEqual(['a', 'b']);
});

it('resolves literal, path, source and list-item values', async () => {
  await show(define([
    { id: 'root', part: 'column', children: ['literal', 'number', 'path', 'source', 'absent', 'rooms', 'groups'] },
    { id: 'literal', part: 'text', text: 'literal' },
    { id: 'number', part: 'text', text: 7 },
    { id: 'path', part: 'text', text: { path: '/a~1b/1' } },
    { id: 'source', part: 'text', text: { source: 'rooms', path: '/1/name' } },
    { id: 'absent', part: 'text', text: { source: 'rooms', path: '/9/name' } },
    { id: 'rooms', part: 'list', items: { source: 'rooms', path: '' }, child: 'room' },
    { id: 'room', part: 'badge', text: { item: '/name' } },
    { id: 'groups', part: 'list', items: { path: '/groups' }, child: 'group' },
    { id: 'group', part: 'list', items: { item: '/names' }, child: 'name' },
    { id: 'name', part: 'heading', text: { item: '' } },
  ], { data: { 'a/b': ['x', 'y'], groups: [{ names: ['g1', 'g2'] }, { names: ['g3'] }] } }));
  expect(texts('p')).toEqual(['literal', '7', 'y', 'Room 1', '']);
  expect(texts('span')).toEqual(['Room 0', 'Room 1']);
  expect(texts('h2')).toEqual(['g1', 'g2', 'g3']);
});

const good = { part: 'text', text: 'shown' };
it.each<[string, unknown]>([
  ['no definition', null],
  ['an unknown part', column([good, { part: 'image', text: 'x' }])],
  ['a part named like an object member', column([good, { part: 'constructor' }])],
  ['an unknown property', column([good, { part: 'text', text: 'x', style: 'x' }])],
  ['an unknown top-level property', column([good], { script: 'x' })],
  ['a missing property', column([good, { part: 'text' }])],
  ['an unknown choice', column([good, { part: 'text', text: 'x', tone: 'loud' }])],
  ['a newer format', column([good], { format: catalog.format + 1 })],
  ['a newer catalog', column([good], { catalog: catalog.catalog + 1 })],
  ['a version that is no number', column([good], { catalog: '1' })],
  ['an unknown source', column([good, { part: 'text', text: { source: 'files', path: '/0/name' } }])],
  ['a source field outside the catalog', column([good, { part: 'text', text: { source: 'rooms', path: '/0/secret' } }])],
  ['a path to nothing', column([good, { part: 'text', text: { path: '/none' } }])],
  ['a path to a list where a text belongs', column([good, { part: 'text', text: { path: '' } }])],
  ['an item value outside a list', column([good, { part: 'text', text: { item: '' } }])],
  ['a list over a text', column([{ part: 'list', items: { path: '/a' }, child: 'p1' }, good], { data: { a: 'x' } })],
  ['an unknown action', column([good, { part: 'button', label: 'x', action: 'toString' }])],
  ['an action with another field', column([good], { actions: { a: { request: 'x', route: '/api/rooms' } } })],
  ['an address as a link target', column([good, { part: 'link', label: 'x', target: 'https://example.test' }])],
  ['an unknown child', define([{ id: 'root', part: 'column', children: ['none'] }])],
  ['an id used twice', define([{ id: 'root', part: 'column', children: [] }, { id: 'root', ...good }])],
  ['a cycle', define([{ id: 'root', part: 'column', children: ['root'] }])],
  ['a fault in a part no list draws now', column([good, { part: 'list', items: { path: '/none' }, child: 'p2' }, { part: 'image' }], { data: { none: [] } })],
])('does not draw a definition with %s', async (_, definition) => {
  await show(definition);
  expect(host.textContent).toBe('This screen cannot be shown: this version of the app cannot draw its definition.');
});

it('refuses an unknown room field also while there are no rooms', () => {
  const definition = define([
    { id: 'root', part: 'list', items: { source: 'rooms', path: '' }, child: 'row' },
    { id: 'row', part: 'text', text: { item: '/secret' } },
  ]);
  expect(bind(definition, { rooms: [] })).toEqual({ refused: 'invalid' });
});

it('counts the parts over the real rooms and draws none of them above the limit', async () => {
  const definition = define([
    { id: 'root', part: 'list', items: { source: 'rooms', path: '' }, child: 'row' },
    { id: 'row', part: 'text', text: { item: '/name' } },
  ]);
  const most = catalog.limits.maxDrawn - 1; // The list itself is one part.
  await show(definition, { rooms: rooms(most) });
  expect(host.querySelectorAll('li')).toHaveLength(most);
  await show(definition, { rooms: rooms(most + 1) });
  expect(host.textContent).toBe('This screen cannot be shown: it has too many parts to draw.');
  await show(definition, { rooms: rooms(most + 1) }, false, 'ko');
  expect(host.textContent).toBe('이 화면을 표시할 수 없습니다. 그릴 항목이 너무 많습니다.');
});

it('hands over an action request or a link target and calls nothing else', async () => {
  const definition = column([
    { part: 'button', label: 'Ask', action: 'ask' },
    { part: 'link', label: 'Open', target: 'room:sample' },
  ], { actions: { ask: { request: 'Check the build' } } });
  await show(definition);
  expect([onAction, onLink].flatMap(({ mock }) => mock.calls)).toEqual([]);
  await act(async () => button('Ask').click());
  expect(onAction.mock.calls).toEqual([['Check the build']]);
  expect(onLink).not.toHaveBeenCalled();
  await act(async () => button('Open').click());
  expect(onLink.mock.calls).toEqual([['room:sample']]);
  expect(onAction).toHaveBeenCalledTimes(1);

  await show(definition, {}, true);
  expect(button('Ask').disabled).toBe(true);
  expect(button('Open').disabled).toBe(false);
});

it('shows markup in a definition as text', async () => {
  const markup = '<img src="x"><b>bold</b>';
  await show(column([
    ...['heading', 'text', 'badge'].map((part) => ({ part, text: markup })),
    { part: 'text', text: { path: '/markup' } },
    { part: 'button', label: markup, action: 'ask' },
    { part: 'link', label: markup, target: 'lobby' },
  ], { data: { markup }, actions: { ask: { request: 'x' } } }));
  expect(texts('h2, p, span, button')).toEqual(Array(6).fill(markup));
  expect(host.querySelector('img, b')).toBeNull();
});
