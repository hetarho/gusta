import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { conversationServer } from '../../api/conversations.fake';
import { newConversationPath, openTabsPath } from '../../api/conversations';
import { exhibitsPath, linkedRoomView, readExhibits, underFrameSource } from '../../api/exhibits';
import { HttpError, lobbyStream } from '../../api/transport';
import { shownKey } from '../../app/places';
import { fill, t } from '../../i18n/strings';
import { dayLabel } from '../notices/day';
import { mount, project, roomView } from '../../test/harness';
import { EXHIBIT_VIEW } from './Exhibit';

const EXHIBITS = exhibitsPath(project.id);
const EXTERNAL = { plane: 'external', state: 'active', projects: 'all', lobby: true, minutes: 30, language: 'en' };
const BOX = '.composer textarea';
const NONE = { waiting: [], past: [] };
/** What the server lets its pages frame: every label under the preview base. */
const FRAMES = ['https://*.example.test'];

const LIST = {
  slug: 'list-layout', title: 'List layout', day: '2026-01-05',
  options: [
    { name: 'a-rows', address: 'https://list.example.test/a-rows.html', title: 'One line rows', approach: 'A plain list.',
      strengths: ['Easy to scan'], weaknesses: ['Small pictures'], recommended: true },
    { name: 'b-cards', title: 'Cards' },
  ],
};
const OLDER = { slug: 'entry', title: 'Entry screen', day: '2026-01-02', options: [{ name: 'a', address: 'https://entry.example.test/a.html' }] };
const PAST = [
  { slug: 'menu', title: 'Menu', day: '2026-01-01', chosen: 'b-drawer', dropped: false, showcase: false },
  { slug: 'cart', title: 'Cart', day: '2025-12-30', chosen: 'a', dropped: false, showcase: true },
  { slug: 'old', title: 'Old idea', day: null, chosen: null, dropped: true },
];

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const press = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
/** One finger that moves sideways by `x` and lets go. */
async function swipe(target: Element, x: number) {
  for (const [type, part, buttons] of [['pointerdown', 0, 1], ['pointermove', 0.5, 1], ['pointermove', 1, 1], ['pointerup', 1, 0]] as const) {
    await act(async () => {
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, button: 0, buttons, clientX: 200 + x * part, clientY: 400 }));
    });
    await wait(60);
  }
}
const host = () => app!.host;
const box = () => host().querySelector<HTMLTextAreaElement>(BOX)!;
const tabs = () => [...host().querySelectorAll<HTMLButtonElement>('.room-tabs button')];
const tab = (word: string) => tabs().find((button) => button.textContent!.startsWith(word))!;
const pressed = () => host().querySelector('.room-tabs [aria-pressed="true"]')!.textContent;
const shown = () => shownKey(app!.store.getState(), roomView.stream);
const buttons = () => [...host().querySelectorAll('.exhibit button, .exhibit a')].map((button) => button.textContent);
const title = () => host().querySelector<HTMLButtonElement>('.exhibit-switch button')!;
const place = () => host().querySelector('.exhibit-place')?.textContent;
const topicName = () => host().querySelector('.exhibit-topic')?.getAttribute('aria-label');
const optionName = () => host().querySelector('.exhibit-words strong')?.textContent;
const marks = () => [...host().querySelectorAll('.exhibit-marks button')];
const sheet = () => document.querySelector<HTMLElement>('.sheet-backdrop:not([inert]) [role="dialog"]');
const rows = () => [...sheet()!.querySelectorAll('.exhibit-topics button')];
const reads = () => app!.get.mock.calls.filter(([path]) => path === EXHIBITS).length;

/** A room whose first conversation is a tab and whose second one is closed. */
async function start({ sketch = NONE as unknown, showcase = NONE as unknown, session, room = {}, made = false, said = 'One' }:
  { sketch?: unknown; showcase?: unknown; session?: unknown; room?: Record<string, unknown>; made?: boolean; said?: string } = {}) {
  const server = conversationServer([lobbyStream, roomView.stream], { pageSize: 9 });
  const open = server.add(roomView.stream, [['First', said]]);
  const closed = server.add(roomView.stream, [['Second', 'Two']], false);
  let answer: unknown = { sketch, showcase };
  if (made) answer = { sketch: { waiting: [{ ...LIST, conversation: closed }, OLDER], past: PAST }, showcase };
  const answers: Record<string, unknown> = {
    '/api/rooms': [{ ...project, state: 'idle', status: '', ...room }],
    ...(session ? { '/api/session': session } : {}),
    ...Object.fromEntries([lobbyStream, roomView.stream].map((stream) => [openTabsPath(stream), server.get(openTabsPath(stream))])),
  };
  app = await mount({ answers });
  const other = app.get.getMockImplementation()!;
  const exhibits = vi.fn(async () => ({ frames: FRAMES, ...answer as object }));
  app.get.mockImplementation(async (path) => path === EXHIBITS ? exhibits() : server.get(path) ?? other(path));
  app.post.mockImplementation(async (path, body) => server.post(path, body as Record<string, unknown>) ?? {});
  await app.open(roomView);
  return { server, answers, key: (id: string) => `${roomView.stream}/${id}`, open, closed, exhibits, tell: (next: unknown) => { answer = next; } };
}

it('reads only what the contract names', () => {
  expect(readExhibits(null)).toBeUndefined();
  expect(readExhibits({ sketch: NONE })).toBeUndefined();
  const read = (frames?: unknown) => readExhibits({ sketch: { waiting: [{ ...LIST, conversation: 7 }, { title: 'No slug' }], past: PAST }, showcase: {}, frames });
  const cards = { name: 'b-cards', title: 'Cards', strengths: [], weaknesses: [], recommended: false, framed: false };
  // An answer that names no source frames nothing.
  expect(read()!.sketch.waiting[0]!.options).toEqual([{ ...LIST.options[0], framed: false }, cards]);
  expect(read([7, ...FRAMES])).toEqual({
    sketch: {
      waiting: [{ ...LIST, options: [{ ...LIST.options[0], framed: true }, cards] }],
      past: PAST,
    },
    showcase: NONE,
  });
  const picked = readExhibits({ sketch: { waiting: [{ ...LIST, pick: 'b-cards' }, { ...OLDER, pick: 7 }] }, showcase: NONE })!;
  expect(picked.sketch.waiting.map((topic) => topic.pick)).toEqual(['b-cards', undefined]);
});

it('reads the unsaved sketches where the server lists them, and an answer without the list', () => {
  const read = (unsaved?: unknown) => readExhibits({ sketch: { ...NONE, unsaved }, showcase: { ...NONE, unsaved } });
  const known = { slug: 'draft', address: 'https://draft.example.test', day: '2026-01-05', conversation: 'c1' };
  expect(read([{ ...known, extra: 1 }, { slug: 'late', address: 'https://late.example.test', conversation: 7 }, { slug: 'no-address' }, null])).toEqual({
    sketch: { ...NONE, unsaved: [known, { slug: 'late', address: 'https://late.example.test', day: null }] },
    showcase: NONE,
  });
  for (const older of [undefined, 'x']) expect(read(older)).toEqual({ sketch: NONE, showcase: NONE });
});

it('has the views Chat, Sketch and Showcase in the switch, with the count of what waits and none at zero', async () => {
  await start({ made: true });
  expect(tabs().map((button) => button.textContent!.replace(/\d.*/, '')).slice(0, 3)).toEqual(['Chat', 'Sketch', 'Showcase']);
  expect(tabs().some((button) => button.textContent!.startsWith('Previews'))).toBe(false);
  // A screen reader hears the number with its words.
  expect(tab('Sketch').querySelector('.view-count')!.textContent).toBe('2 waiting for your choice');
  expect(tab('Sketch').querySelector('.view-count .sr-only')!.textContent).toBe(' waiting for your choice');
  expect(tab('Showcase').querySelector('.view-count')).toBeNull();
});

it('counts an address as framed only under a label of an allowed source, with its scheme and port', () => {
  const local = ['http://*.box.example.test:4601', 'http://*.localhost:4601'];
  for (const address of ['https://a.example.test/x.html', 'https://a.b.example.test']) expect(underFrameSource(address, FRAMES), address).toBe(true);
  for (const address of ['http://a.box.example.test:4601/', 'http://a.localhost:4601/x']) expect(underFrameSource(address, local), address).toBe(true);
  for (const address of [
    'https://example.test/', 'http://a.example.test/', 'https://a.example.test:8443/', 'https://a.example.test.evil.test/',
    'https://evilexample.test/', 'javascript:alert(1)', 'not an address',
  ]) expect(underFrameSource(address, FRAMES), address).toBe(false);
  for (const address of ['http://a.localhost/', 'http://a.localhost:4602/', 'https://a.localhost:4601/']) expect(underFrameSource(address, local), address).toBe(false);
  for (const source of ['*', 'https://*', "'self'", 'https://example.test', 'https://*.example.test/path']) {
    expect(underFrameSource('https://a.example.test/', [source]), source).toBe(false);
  }
});

it('frames an option on its own origin, and one that is not under an allowed source offers its words and Open alone', async () => {
  const outside = { name: 'b-out', address: 'https://elsewhere.test/b.html', approach: 'Served elsewhere.' };
  await start({ sketch: { waiting: [{ ...LIST, options: [LIST.options[0], outside] }], past: [] } });
  await press(tab('Sketch'));
  const allowed = host().querySelector('iframe.exhibit-frame')!.getAttribute('sandbox')!.split(' ');
  expect(allowed.sort()).toEqual(['allow-forms', 'allow-popups', 'allow-same-origin', 'allow-scripts']);
  await press(host().querySelectorAll('.exhibit-marks button')[1]);
  expect(host().querySelector('iframe')).toBeNull();
  expect(host().querySelector('.exhibit-band')).toBeNull();
  expect(host().querySelector('.exhibit-words')!.textContent).toContain('Served elsewhere.');
  // The owner can leave it by the buttons beside the marks.
  expect(host().querySelectorAll('.exhibit-step')).toHaveLength(2);
  const link = host().querySelector<HTMLAnchorElement>('.exhibit-picks a')!;
  expect([link.href, link.target]).toEqual([outside.address, '_blank']);
  expect(host().querySelectorAll('.exhibit-picks button')).toHaveLength(0);
  await press(host().querySelectorAll('.exhibit-marks button')[0]);
  expect(host().querySelectorAll('.exhibit-picks button')).toHaveLength(2);
});

it('marks the planning agent\'s provisional pick apart from the recommendation, and leaves the choice to the owner', async () => {
  await start({ sketch: { waiting: [{ ...LIST, pick: 'b-cards' }], past: [] } });
  expect(tab('Sketch').querySelector('.view-count')!.textContent).toBe('1 waiting for your choice');
  await press(tab('Sketch'));
  // The view still opens at the first option, which is recommended and not picked.
  expect(host().querySelector('.exhibit-words strong')!.textContent).toBe('a-rows · One line rows');
  expect(host().querySelector('.exhibit-picked')).toBeNull();
  await press(host().querySelectorAll('.exhibit-marks button')[1]);
  expect(host().querySelector('.exhibit-picked')!.textContent).toBe('Planning agent’s provisional pick');
  expect(host().querySelector('.exhibit-recommended')).toBeNull();
  await press(host().querySelectorAll('.exhibit-marks button')[0]);
  expect(buttons()).toContain('Choose this one');
  expect(buttons()).toContain('Say what to change');
});

it('takes the focus back from a preview that loads another page and from one that goes, for the phone’s Back key', async () => {
  await start({ made: true });
  await press(tab('Sketch'));
  const frame = host().querySelector<HTMLIFrameElement>('iframe.exhibit-frame')!;
  const load = () => act(async () => { frame.dispatchEvent(new Event('load')); });
  // The first page leaves the focus where the owner put it: the preview stays usable.
  frame.focus();
  await load();
  expect(document.activeElement).toBe(frame);
  await load();
  const exhibit = host().querySelector('.exhibit');
  expect(document.activeElement).toBe(exhibit);
  frame.focus();
  await press(marks()[1]);
  expect(host().querySelector('iframe')).toBeNull();
  expect(document.activeElement).toBe(exhibit);
});

it('exhibits the newest waiting topic, one option in a frame of its address, with what its session wrote', async () => {
  await start({ made: true });
  await press(tab('Sketch'));
  expect(pressed()).toContain('Sketch');
  expect(host().querySelector('.exhibit')!.getAttribute('data-kind')).toBe('sketch');
  expect(title().textContent).toContain('List layoutOption 1 / 2');
  const frame = host().querySelector<HTMLIFrameElement>('iframe.exhibit-frame')!;
  expect(frame.getAttribute('src')).toBe(LIST.options[0]!.address);
  expect(frame.title).toBe('a-rows · One line rows');
  const words = host().querySelector('.exhibit-words')!.textContent;
  for (const text of ['a-rows · One line rows', 'Recommended', 'A plain list.', 'Easy to scan', 'Small pictures']) expect(words).toContain(text);

  // The marks are buttons: the second option has no address and says that it is not served.
  const marks = [...host().querySelectorAll('.exhibit-marks button')];
  expect(marks.map((mark) => [mark.getAttribute('aria-label'), mark.getAttribute('aria-pressed')]))
    .toEqual([['a-rows · One line rows', 'true'], ['b-cards · Cards', 'false']]);
  await press(marks[1]);
  expect(host().querySelector('iframe')).toBeNull();
  expect(host().querySelector('.exhibit-unserved')!.textContent).toBe('This option is not served now. Ask in its conversation to open it again.');
  expect(host().querySelector('.exhibit-words')!.textContent).not.toContain('Recommended');
  expect(buttons()).not.toContain('Open');
});

it('goes to the neighbouring option by a button at each end of the marks, in both views, and not round', async () => {
  const options = [...LIST.options, { name: 'c-grid', title: 'Grid', address: 'https://grid.example.test/c.html' }];
  const topic = { waiting: [{ ...LIST, options }], past: [] };
  await start({ sketch: topic, showcase: topic });
  const step = (name: string) => host().querySelector<HTMLButtonElement>(`.exhibit button[aria-label="${name}"]`)!;
  const at = () => [
    host().querySelector('.exhibit-head span')!.textContent,
    host().querySelector('.exhibit-words strong')!.textContent,
    host().querySelector('.exhibit-marks [aria-pressed="true"]')!.getAttribute('aria-label'),
  ];
  const ends = () => [step('Previous option'), step('Next option')].map((button) => button.getAttribute('aria-disabled'));
  const rows = ['1 / 3', 'a-rows · One line rows', 'a-rows · One line rows'];
  const cards = ['2 / 3', 'b-cards · Cards', 'b-cards · Cards'];
  const grid = ['3 / 3', 'c-grid · Grid', 'c-grid · Grid'];
  for (const view of ['Sketch', 'Showcase']) {
    await press(tab(view));
    expect([...host().querySelector('.exhibit-turn')!.children].map((child) => child.getAttribute('aria-label')))
      .toEqual(['Previous option', 'Options', 'Next option']);
    expect([at(), ends()]).toEqual([rows, ['true', 'false']]);
    step('Previous option').focus();
    await press(step('Previous option'));
    expect(at()).toEqual(rows);
    expect(document.activeElement).toBe(step('Previous option'));
    await press(step('Next option'));
    expect([at(), ends()]).toEqual([cards, ['false', 'false']]);
    step('Next option').focus();
    await press(step('Next option'));
    expect([at(), ends()]).toEqual([grid, ['false', 'true']]);
    // The end was reached by this press: the button keeps the focus and is not disabled.
    expect(document.activeElement).toBe(step('Next option'));
    expect(step('Next option').disabled).toBe(false);
    await press(step('Next option'));
    expect(at()).toEqual(grid);
    await press(step('Previous option'));
    expect(at()).toEqual(cards);
    // The swipe on the band goes on as before: to the left for the next one.
    await swipe(host().querySelector('.exhibit-band')!, -120);
    expect(at()).toEqual(grid);
    await swipe(host().querySelector('.exhibit-band')!, 120);
    expect(at()).toEqual(cards);
  }
});

it('has the title as the button of a sheet that names every waiting topic and hangs the pressed one', async () => {
  await start({ made: true });
  await press(tab('Sketch'));
  expect(host().querySelector('.exhibit-several, .exhibit-head')).toBeNull();
  expect(place()).toBe(`Waiting topic 1 / 2 · ${dayLabel('en', '2026-01-05T00:00', new Date())}`);
  title().focus();
  await press(title());
  expect(rows().map((row) => [row.textContent, row.getAttribute('aria-current')])).toEqual([
    [`List layout${dayLabel('en', '2026-01-05T00:00', new Date())} · Options: 2 · Shown now`, 'true'],
    [`Entry screen${dayLabel('en', '2026-01-02T00:00', new Date())} · Options: 1`, null],
  ]);
  await press(rows()[1]);
  expect([topicName(), sheet(), document.activeElement === title()]).toEqual(['Entry screen', null, true]);
  expect(place()).toContain('Waiting topic 2 / 2');
  // Escape closes it, changes nothing and gives the focus back to the title.
  await press(title());
  await act(async () => { sheet()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect([topicName(), sheet(), document.activeElement === title()]).toEqual(['Entry screen', null, true]);
});

it('names the provisional pick in the sheet and leaves out a day that cannot be read', async () => {
  await start({ sketch: { waiting: [{ ...LIST, pick: 'b-cards' }, { ...OLDER, day: null }, { ...OLDER, slug: 'odd', title: 'Odd', day: 'soon' }], past: [] } });
  await press(tab('Sketch'));
  await press(title());
  expect(rows()[0]!.textContent).toContain('Provisional pick · b-cards · Cards');
  expect(rows().slice(1).map((row) => row.textContent)).toEqual(['Entry screenOptions: 1', 'OddOptions: 1']);
  await press(rows()[1]);
  expect(place()).toBe('Waiting topic 2 / 3');
});

it('keeps the topic and the option of each view while the room is open, also through Chat and a new conversation', async () => {
  const waiting = [LIST, { ...OLDER, options: [...OLDER.options, { name: 'z', title: 'Last' }] }];
  await start({ sketch: { waiting, past: [] }, showcase: { waiting, past: [] } });
  await press(tab('Sketch'));
  await press(marks()[1]);
  await press(title());
  await press(rows()[1]);
  await press(marks()[1]);
  expect([topicName(), optionName()]).toEqual(['Entry screen', 'z · Last']);
  // The other kind has a memory of its own.
  await press(tab('Showcase'));
  expect([topicName(), optionName()]).toEqual(['List layout', 'a-rows · One line rows']);
  await press(tab('Chat'));
  await press(tab('Sketch'));
  expect([topicName(), optionName()]).toEqual(['Entry screen', 'z · Last']);
  await press(title());
  await press(rows()[0]);
  expect(optionName()).toBe('b-cards · Cards');
  // A pick leads to the chat, and from there back.
  await app!.click('Choose this one');
  expect(pressed()).toContain('Chat');
  await press(tab('Sketch'));
  expect([topicName(), optionName()]).toEqual(['List layout', 'b-cards · Cards']);
  // Another place forgets.
  await app!.open({ stream: 'settings', screen: 'settings' } as never);
  await app!.open(roomView);
  await press(tab('Sketch'));
  expect([topicName(), optionName()]).toEqual(['List layout', 'a-rows · One line rows']);
});

it('keeps what hangs when a newer topic or option comes, and goes to the first option when the shown one is gone', async () => {
  const { answers, tell } = await start({ sketch: { waiting: [LIST, OLDER], past: [] } });
  let working = false;
  const again = () => {
    working = !working;
    answers['/api/rooms'] = [{ ...project, state: working ? 'working' : 'idle', status: '' }];
    return app!.emit({ stream: 'system', kind: 'rooms', data: null });
  };
  const [rowsOption, cardsOption] = LIST.options;
  const extra = { name: 'n', title: 'New' };
  await press(tab('Sketch'));
  // Nothing was pressed yet.
  tell({ sketch: { waiting: [{ ...OLDER, slug: 'newer', title: 'Newer' }, { ...LIST, options: [extra, ...LIST.options] }, OLDER], past: [] }, showcase: NONE });
  await again();
  await expect.poll(place).toContain('Waiting topic 2 / 3');
  expect([topicName(), optionName()]).toEqual(['List layout', 'a-rows · One line rows']);
  tell({ sketch: { waiting: [{ ...LIST, options: [cardsOption, extra] }, OLDER], past: [] }, showcase: NONE });
  await again();
  await expect.poll(optionName).toBe('b-cards · Cards');
  // The one that is back does not take the place again.
  tell({ sketch: { waiting: [{ ...LIST, options: [rowsOption, cardsOption] }, OLDER], past: [] }, showcase: NONE });
  await again();
  await expect.poll(() => marks()[0]!.getAttribute('aria-label')).toBe('a-rows · One line rows');
  expect(optionName()).toBe('b-cards · Cards');
  // Its topic was settled meanwhile: the newest one hangs, and with one topic the title is no button.
  tell({ sketch: { waiting: [OLDER], past: [] }, showcase: NONE });
  await again();
  await expect.poll(topicName).toBe('Entry screen');
  expect([title(), host().querySelector('.exhibit-head')!.textContent]).toEqual([null, 'Entry screen1 / 1']);
});

it('opens the sheet from the notice of a link whose topic no longer waits', async () => {
  await start({ showcase: { waiting: [LIST, OLDER], past: [] },
    said: `Please check [Gone](/rooms/${encodeURIComponent(project.id)}?view=showcase&topic=gone).` });
  await press(host().querySelector('.message .text-link'));
  expect(topicName()).toBeUndefined();
  await app!.click('2 wait for your choice. Choose one');
  expect(rows().map((row) => row.getAttribute('aria-current'))).toEqual([null, null]);
  await press(rows()[1]);
  expect([topicName(), sheet(), document.activeElement === title()]).toEqual(['Entry screen', null, true]);
});

it('opens the conversation that made the topic, a closed one as a tab, with the message in its box, and sends nothing', async () => {
  const { key, open, closed } = await start({ made: true });
  await app!.type(BOX, 'Typed before');
  await press(tab('Sketch'));
  await app!.click('Choose this one');
  const named = { kind: 'Sketch', title: 'List layout', slug: 'list-layout', option: 'a-rows · One line rows' };
  const chosen = fill(t('en', 'requestExhibitChoose'), named);
  await expect.poll(shown).toBe(key(closed));
  expect(pressed()).toBe('Chat');
  await expect.poll(() => box().value).toBe(chosen);
  for (const word of ['List layout', 'list-layout', 'a-rows']) expect(chosen).toContain(word);
  expect(app!.post.mock.calls.map(([path]) => path)).toEqual([`/api/rooms/${project.id}/conversations/${closed}`]);
  expect(app!.store.getState().drafts[key(open)]).toBe('Typed before');

  // Say what to change names the option and leaves the rest to the owner.
  await press(tab('Sketch'));
  await app!.click('Say what to change');
  const change = fill(t('en', 'requestExhibitChange'), named);
  expect(change.endsWith(': ')).toBe(true);
  await expect.poll(() => box().value).toBe(`${chosen}\n${change}`);
  expect(app!.post.mock.calls.filter(([, body]) => (body as { type?: string } | undefined)?.type === 'message')).toEqual([]);
});

it('uses the open conversation for a topic without a known one, and opens the address in a new window', async () => {
  const { key, open } = await start({ showcase: { waiting: [OLDER], past: [] } });
  expect(tab('Showcase').querySelector('.view-count')!.textContent).toContain('1');
  await press(tab('Showcase'));
  const link = [...host().querySelectorAll<HTMLAnchorElement>('.exhibit a')].find((other) => other.textContent === 'Open')!;
  expect([link.href, link.target, link.rel]).toEqual([OLDER.options[0]!.address, '_blank', 'noopener noreferrer']);
  await app!.click('Choose this one');
  expect(shown()).toBe(key(open));
  expect(box().value).toBe(fill(t('en', 'requestExhibitChoose'), { kind: 'Showcase', title: 'Entry screen', slug: 'entry', option: 'a' }));
  expect(app!.post).not.toHaveBeenCalled();
});

it('says that nothing waits and starts a sketch or a showcase in a new conversation with the request', async () => {
  for (const [view, button, request, line] of [
    ['Sketch', 'Start a sketch', 'requestSketch', 'exhibitNoSketch'], ['Showcase', 'Start a showcase', 'requestShowcase', 'exhibitNoShowcase'],
  ] as const) {
    const { key, open } = await start();
    await press(tab(view));
    expect(host().querySelector('.exhibit .empty-line')!.textContent).toBe(t('en', line));
    expect(buttons()).toEqual([button]);
    await app!.click(button);
    expect(pressed()).toBe('Chat');
    expect(shown()).not.toBe(key(open));
    expect(box().value).toBe(t('en', request));
    expect(app!.post.mock.calls.map(([path]) => path)).toEqual([newConversationPath(roomView.stream)]);
    await app!.unmount();
  }
  app = undefined;
});

it('opens the past topics from the line at the foot, and offers a showcase of a chosen sketch that has none', async () => {
  const { key, open } = await start({ made: true });
  await press(tab('Sketch'));
  const foot = host().querySelector('.exhibit-foot')!;
  expect(foot.textContent).toBe('Past sketches 3');
  const sign = () => foot.querySelector('svg.chevron')!.getAttribute('data-direction');
  expect([foot.getAttribute('aria-expanded'), sign()]).toEqual(['false', 'down']);
  expect(host().querySelector('.exhibit-past li')).toBeNull();
  await press(foot);
  expect([foot.textContent, foot.getAttribute('aria-expanded'), sign()]).toEqual(['Past sketches 3', 'true', 'up']);
  expect(foot.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
  expect([...host().querySelectorAll('.exhibit-past li')].map((row) => row.querySelector('.view-words')!.textContent))
    .toEqual(['Menu2026-01-01 · b-drawer', 'Cart2025-12-30 · a', 'Old ideaDropped']);
  expect([...host().querySelectorAll('.exhibit-past li button')].map((button) => button.textContent)).toEqual(['Showcase this']);
  await app!.click('Showcase this');
  expect(shown()).not.toBe(key(open));
  expect(box().value).toBe(fill(t('en', 'requestShowcaseThis'), { title: 'Menu', slug: 'menu', option: 'b-drawer' }));
  expect(app!.post.mock.calls.map(([path]) => path)).toEqual([newConversationPath(roomView.stream)]);
});

it('lists no past topics in Showcase', async () => {
  await start({ showcase: { waiting: [LIST], past: PAST } });
  await press(tab('Showcase'));
  expect(topicName()).toBe('List layout');
  expect(host().querySelector('.exhibit-past, .exhibit-foot')).toBeNull();
});

const DRAFT = { slug: 'draft', address: 'https://draft.example.test/', day: '2026-01-06' };
const notices = () => [...host().querySelectorAll('.exhibit-unsaved')];
/** `first` stands before `second` in the page. */
const above = (first: Element, second: Element | null) =>
  Boolean(first.compareDocumentPosition(second!) & Node.DOCUMENT_POSITION_FOLLOWING);

it('shows unsaved previews in place of the empty sketch and restores it when the last notice leaves', async () => {
  const { tell } = await start({ sketch: { ...NONE, unsaved: [DRAFT, { ...DRAFT, slug: 'older' }] }, showcase: { ...NONE, unsaved: [DRAFT] } });
  expect(tab('Sketch').querySelector('.view-count')).toBeNull();
  await press(tab('Sketch'));
  expect(notices().map((notice) => notice.querySelector('strong')!.textContent)).toEqual(['draft', 'older']);
  const [notice] = notices();
  for (const text of [t('en', 'exhibitPreviewOnly'), t('en', 'exhibitUnsaved'), DRAFT.address]) expect(notice!.textContent).toContain(text);
  expect(host().querySelector('.exhibit-empty')).toBeNull();
  expect(buttons()).toEqual(['Open', 'To the conversation', 'Open', 'To the conversation']);
  const link = notice!.querySelector('a')!;
  expect([link.href, link.target, link.rel]).toEqual([DRAFT.address, '_blank', 'noopener noreferrer']);
  expect(host().querySelector('iframe')).toBeNull();
  await press(tab('Showcase'));
  expect(notices()).toEqual([]);
  expect(host().querySelector('.exhibit .empty-line')!.textContent).toBe(t('en', 'exhibitNoShowcase'));
  tell({ sketch: { ...NONE, unsaved: [] }, showcase: NONE });
  await press(tab('Chat'));
  await press(tab('Sketch'));
  await expect.poll(notices).toEqual([]);
  expect(host().querySelector('.exhibit .empty-line')!.textContent).toBe(t('en', 'exhibitNoSketch'));
  expect(buttons()).toEqual(['Start a sketch']);
});

it('uses the prescribed notice words in both languages', () => {
  expect(t('en', 'exhibitUnsaved')).toBe('Press Open to see it. It is not saved, so it goes when the preview closes. To hang it here for a choice, save it from its conversation.');
  expect(t('ko', 'exhibitUnsaved')).toBe('새 창을 누르면 볼 수 있습니다. 저장하지 않은 화면이라 미리보기가 닫히면 사라집니다. 여기에 걸어 두고 고르려면 대화에서 저장하세요.');
});

it('shows the notice above a waiting topic, which is exhibited and counted as before', async () => {
  const { tell } = await start({ sketch: { waiting: [LIST], past: [], unsaved: [DRAFT] } });
  expect(tab('Sketch').querySelector('.view-count')!.textContent).toBe('1 waiting for your choice');
  await press(tab('Sketch'));
  expect(notices()).toHaveLength(1);
  expect(above(notices()[0]!, host().querySelector('.exhibit-topic'))).toBe(true);
  expect(host().querySelector('.exhibit-several')).toBeNull();
  expect(host().querySelector('iframe.exhibit-frame')!.getAttribute('src')).toBe(LIST.options[0]!.address);
  // The buttons without words are the two beside the marks and the marks between them.
  expect(buttons()).toEqual(['Open', 'To the conversation', '', '', '', '', 'Choose this one', 'Say what to change', 'Open']);

  // The record was saved or the preview closed.
  tell({ sketch: { waiting: [LIST], past: [], unsaved: [] }, showcase: NONE });
  await press(tab('Chat'));
  await press(tab('Sketch'));
  await expect.poll(notices).toEqual([]);
});

it('leads from the notice to the conversation that serves the preview, a closed one as a tab, with the request and sends nothing', async () => {
  const { key, closed, tell } = await start();
  tell({ sketch: { ...NONE, unsaved: [{ ...DRAFT, conversation: closed }] }, showcase: NONE });
  await press(tab('Sketch'));
  await expect.poll(() => notices().length).toBe(1);
  await app!.click('To the conversation');
  await expect.poll(shown).toBe(key(closed));
  expect(pressed()).toBe('Chat');
  const request = fill(t('en', 'requestSketchSave'), { slug: 'draft' });
  expect(request).toContain('draft');
  await expect.poll(() => box().value).toBe(request);
  expect(app!.post.mock.calls.map(([path]) => path)).toEqual([`/api/rooms/${project.id}/conversations/${closed}`]);
});

it('leads from the notice to a new conversation where none is named', async () => {
  const { key, open } = await start({ sketch: { ...NONE, unsaved: [DRAFT] } });
  await press(tab('Sketch'));
  await app!.click('To the conversation');
  expect(pressed()).toBe('Chat');
  expect(shown()).not.toBe(key(open));
  expect(box().value).toBe(fill(t('en', 'requestSketchSave'), { slug: 'draft' }));
  expect(app!.post.mock.calls.map(([path]) => path)).toEqual([newConversationPath(roomView.stream)]);
});

it('shows the notice in a held room with Open alone', async () => {
  await start({ sketch: { ...NONE, unsaved: [{ ...DRAFT, conversation: 'c1' }] },
    room: { kit: { state: 'older', installed: '1.2.0', server: '1.3.0' } } });
  await press(tab('Sketch'));
  expect(notices()).toHaveLength(1);
  expect(buttons()).toEqual(['Open']);
});

it('shows both views in a held room without the buttons that start work', async () => {
  await start({ made: true, room: { kit: { state: 'older', installed: '1.2.0', server: '1.3.0' } } });
  await press(tab('Sketch'));
  expect(topicName()).toBe('List layout');
  await press(host().querySelector('.exhibit-foot'));
  expect(buttons()).not.toContain('Showcase this');
  await press(tab('Showcase'));
  expect(host().querySelector('.exhibit .empty-line')!.textContent).toBe(t('en', 'exhibitNoShowcase'));
  expect(buttons()).toEqual([]);
});

it('shows the views to an external session, whose pick opens no tab', async () => {
  const { key, open, closed } = await start({ made: true, session: EXTERNAL });
  await press(tab('Sketch'));
  expect(host().querySelector('iframe.exhibit-frame')).not.toBeNull();
  await app!.click('Choose this one');
  await expect.poll(() => box().value).toContain('list-layout');
  expect(pressed()).toBe('Chat');
  expect(app!.post).not.toHaveBeenCalled();
  expect([key(open), key(closed)]).toContain(shown());
});

it('reads again on a change of the room’s state and once a minute, and keeps what was shown when a read fails', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { exhibits, tell, answers } = await start({ made: true });
  expect(reads()).toBe(1);
  // No timer runs while neither view is open.
  await act(() => vi.advanceTimersByTimeAsync(EXHIBIT_VIEW.refreshMs));
  expect(reads()).toBe(1);
  await press(tab('Sketch'));
  expect(reads()).toBe(2);
  await act(() => vi.advanceTimersByTimeAsync(EXHIBIT_VIEW.refreshMs));
  expect(reads()).toBe(3);

  exhibits.mockRejectedValueOnce(new HttpError(424, { error: 'The project could not be read.', reason: 'failed' }));
  answers['/api/rooms'] = [{ ...project, state: 'working', status: '' }];
  await app!.emit({ stream: 'system', kind: 'rooms', data: null });
  await expect.poll(reads).toBe(4);
  await expect.poll(() => host().querySelector('.exhibit [role="alert"]')?.textContent).toBe('The project could not be read.');
  expect(topicName()).toBe('List layout');

  exhibits.mockRejectedValueOnce(new HttpError(424, { reason: 'timeout' }));
  await act(() => vi.advanceTimersByTimeAsync(EXHIBIT_VIEW.refreshMs));
  expect(host().querySelector('.exhibit [role="alert"]')!.textContent).toBe(t('en', 'exhibitTimeout'));

  // A choice was recorded meanwhile: the next read shows what waits now, and the reason is gone.
  tell({ sketch: { waiting: [OLDER], past: PAST }, showcase: NONE });
  await act(() => vi.advanceTimersByTimeAsync(EXHIBIT_VIEW.refreshMs));
  expect(host().querySelector('.exhibit [role="alert"]')).toBeNull();
  expect(topicName()).toBe('Entry screen');
  expect(tab('Sketch').querySelector('.view-count')!.textContent).toContain('1');
});

it('shows a branch\'s working screen as a showcase of one option: its frame, Say what to change and Open, without Choose this one', async () => {
  const address = 'https://feature.example.test/';
  await start({ showcase: { waiting: [{ slug: 'feature-list', title: 'feature-list', day: '2026-01-05',
    options: [{ name: 'feature-list', address }], single: true }], past: [] } });
  await press(tab('Showcase'));
  expect(host().querySelector('iframe.exhibit-frame')!.getAttribute('src')).toBe(address);
  expect(host().querySelector('.exhibit-head')!.textContent).toBe('feature-list');
  expect(host().querySelector('.exhibit-marks')).toBeNull();
  expect(host().querySelector('.exhibit-step')).toBeNull();
  expect(buttons()).toEqual(['Say what to change', 'Open']);
  expect(host().querySelector<HTMLAnchorElement>('.exhibit-picks a')!.href).toBe(address);
  await press(host().querySelector('.exhibit-picks button'));
  expect(box().value).toBe(fill(t('en', 'requestExhibitChange'), { kind: 'Showcase', title: 'feature-list', slug: 'feature-list', option: 'feature-list' }));
});

it('does not say to ask for an option to be opened again where no option of the topic has an address', async () => {
  await start({ showcase: { waiting: [{ slug: 'bare', title: 'Bare', day: null, options: [{ name: 'a' }, { name: 'b' }] }], past: [] } });
  await press(tab('Showcase'));
  expect(host().querySelector('.exhibit-unserved')!.textContent).toBe('This option is not served now.');
});

it('has every text of the views in both languages', () => {
  for (const key of ['sketch', 'showcase', 'exhibitChoose', 'exhibitChange', 'exhibitPrevious', 'exhibitNext', 'exhibitStartSketch', 'exhibitStartShowcase',
    'exhibitNotServed', 'exhibitNotServedAsk', 'requestExhibitChoose', 'requestSketch',
    'exhibitPreviewOnly', 'exhibitUnsaved', 'exhibitToConversation', 'requestSketchSave',
    'exhibitOneWaits', 'exhibitLinkPast', 'exhibitLinkGone', 'exhibitOpening'] as const) {
    expect(t('ko', key)).not.toBe(t('en', key));
  }
});

it('opens the topic that a link in a message names, and leaves a link that leads elsewhere as text', async () => {
  const to = (id: string) => `/rooms/${encodeURIComponent(id)}?view=showcase&topic=entry`;
  await start({ showcase: { waiting: [LIST, OLDER], past: [] },
    said: `Please check [Entry](${to(project.id)}), [Other](${to('other')}) and [Page](https://example.test/).` });
  const links = () => [...host().querySelectorAll<HTMLElement>('.message .text-link')];
  expect(links().map((link) => link.textContent)).toEqual(['Entry']);
  await press(links()[0]);
  expect(pressed()).toContain('Showcase');
  expect(host().querySelector('.exhibit-topic')!.getAttribute('aria-label')).toBe('Entry screen');
  // It was shown last, so the switch leads to it too.
  await press(tab('Chat'));
  await press(tab('Showcase'));
  expect(host().querySelector('.exhibit-topic')!.getAttribute('aria-label')).toBe('Entry screen');
});

it('recognizes only conversation and Progress addresses of this room', () => {
  const here = `/rooms/${encodeURIComponent(project.id)}`;
  expect(linkedRoomView(`${here}?view=chat&conversation=one`, project.id)).toEqual({ kind: 'chat', conversation: 'one' });
  expect(linkedRoomView(`${here}?view=status&tab=progress`, project.id)).toEqual({ kind: 'status' });
  for (const address of [`${here}?view=chat`, '/rooms/other?view=chat&conversation=one',
    `https://elsewhere.example${here}?view=chat&conversation=one`]) expect(linkedRoomView(address, project.id)).toBeUndefined();
});

it('opens a closed conversation and opens Progress from links in an answer', async () => {
  // The fixture's second conversation is assigned the second ID.
  const id = '00000000-0000-4000-8000-000000000002';
  await start({ said: `[Conversation](/rooms/${project.id}?view=chat&conversation=${id}) [Progress](/rooms/${project.id}?view=status&tab=progress)` });
  await press([...host().querySelectorAll('.message .text-link')][1]);
  expect(pressed()).toContain('Status');
  expect(host().querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Progress');
  await press(tab('Chat'));
  await press(host().querySelector('.message .text-link'));
  expect(host().querySelector('.message-list')?.textContent).toContain('Two');
  expect(host().querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Second');
});

it('says at the pressed link that a conversation is missing without changing the conversation', async () => {
  const missing = '00000000-0000-4000-8000-000000000099';
  await start({ said: `[Missing](/rooms/${project.id}?view=chat&conversation=${missing}) [Other](/rooms/other?view=chat&conversation=${missing}) [Outside](https://elsewhere.example/rooms/${project.id}?view=chat&conversation=${missing}) [No ID](/rooms/${project.id}?view=chat)` });
  const before = shown();
  const message = host().querySelector('.message-list')!;
  expect(message.querySelectorAll('.text-link')).toHaveLength(1);
  await press(message.querySelector('.text-link'));
  expect(shown()).toBe(before);
  expect(message.querySelector('.text-link')?.nextElementSibling?.textContent).toBe('There is no such conversation.');
  expect(host().querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('First');
});

it('shows the record of a linked topic that was settled, says when it is gone, and never exhibits another one in its place', async () => {
  const settled = { ...PAST[1], slug: 'entry', title: 'Entry screen' };
  const { tell } = await start({ showcase: { waiting: [LIST], past: [settled] },
    said: `Please check [Entry](/rooms/${encodeURIComponent(project.id)}?view=showcase&topic=entry).` });
  const follow = () => press(host().querySelector('.message .text-link'));
  const topic = () => host().querySelector('.exhibit-topic')?.getAttribute('aria-label');
  const status = () => host().querySelector('.exhibit [role="status"]')?.textContent;
  await follow();
  expect(topic()).toBeUndefined();
  expect(status()).toBe(`${fill(t('en', 'exhibitLinkPast'), { kind: 'Showcase' })}Entry screen2025-12-30 · a`);
  await app!.click(t('en', 'exhibitOneWaits'));
  expect([topic(), status()]).toEqual(['List layout', undefined]);
  // Neither waiting nor among the past ones: its preview was closed.
  await press(tab('Chat'));
  tell({ sketch: NONE, showcase: { waiting: [LIST], past: [] } });
  await follow();
  expect([topic(), status()]).toEqual([undefined, fill(t('en', 'exhibitLinkGone'), { kind: 'Showcase' })]);
  // The switch leaves the link, also from the view itself.
  await press(tab('Showcase'));
  expect([topic(), status()]).toEqual(['List layout', undefined]);
});

const linkTo = (view: string, topic: string) => `/rooms/${encodeURIComponent(project.id)}?view=${view}&topic=${topic}`;
const follow = () => press(host().querySelector('.message .text-link'));

it('keeps the gone link notice above an unrelated unsaved preview without an empty sketch', async () => {
  await start({ sketch: { ...NONE, unsaved: [DRAFT] }, said: `[Gone](${linkTo('sketch', 'gone')}).` });
  await follow();
  expect(notices()).toHaveLength(1);
  expect(host().querySelector('.exhibit [role="status"]')!.textContent).toBe(fill(t('en', 'exhibitLinkGone'), { kind: 'Sketch' }));
  expect(host().querySelector('.exhibit-empty')).toBeNull();
});

it('opens the Sketch view on the topic that a link names, and says what was chosen of a settled one', async () => {
  await start({ sketch: { waiting: [LIST, OLDER], past: PAST }, showcase: { waiting: [OLDER], past: [] },
    said: `Please check [Entry](${linkTo('sketch', 'entry')}), [Menu](${linkTo('sketch', 'menu')}), [Chat](${linkTo('chat', 'entry')}).` });
  const links = () => [...host().querySelectorAll<HTMLElement>('.message .text-link')];
  expect(links().map((link) => link.textContent)).toEqual(['Entry', 'Menu']);
  await press(links()[0]);
  expect([pressed()!.startsWith('Sketch'), topicName()]).toEqual([true, 'Entry screen']);
  await press(tab('Chat'));
  await press(links()[1]);
  expect(topicName()).toBeUndefined();
  expect(host().querySelector('.exhibit [role="status"]')!.textContent)
    .toBe(`${fill(t('en', 'exhibitLinkPast'), { kind: 'Sketch' })}Menu2026-01-01 · b-drawer`);
});

it('shows the notice of a linked sketch that is not saved yet, not that the link is gone, and no other topic in its place', async () => {
  const { tell } = await start({ sketch: { waiting: [LIST], past: [], unsaved: [DRAFT] }, said: `Please check [Draft](${linkTo('sketch', 'draft')}).` });
  await follow();
  expect(notices()).toHaveLength(1);
  expect([topicName(), host().querySelector('.exhibit [role="status"]')]).toEqual([undefined, null]);
  expect(buttons()).toContain(t('en', 'exhibitOneWaits'));
  // It was saved meanwhile: the linked topic hangs.
  tell({ sketch: { waiting: [LIST, { ...OLDER, slug: 'draft', title: 'Draft' }], past: [], unsaved: [] }, showcase: NONE });
  await press(tab('Chat'));
  await follow();
  await expect.poll(topicName).toBe('Draft');
  expect(notices()).toEqual([]);
});

const BARE = { slug: 'bare', title: 'Bare', day: null, options: [{ name: 'a' }, { name: 'b' }] };
const absent = () => host().querySelector('.exhibit-unserved')?.textContent;
const sketches = (...waiting: unknown[]) => ({ sketch: { waiting, past: [] }, showcase: NONE });

it('shows the reason of a sketch that could not be opened in place of the picture, only where an option has no address', async () => {
  const unserved = 'The preview could not start.';
  await start({ sketch: { waiting: [{ ...LIST, unserved }], past: [] } });
  await press(tab('Sketch'));
  expect(host().querySelector('iframe')).not.toBeNull();
  expect(absent()).toBeUndefined();
  await press(marks()[1]);
  expect(absent()).toBe(unserved);
  expect(buttons()).toContain('Choose this one');
});

it('says that a sketch is opening and reads it again in quick turns, five times, and counts again from the start', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { exhibits, tell, answers } = await start(sketches(BARE));
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const quick = async (times: number) => { for (let at = 0; at < times; at++) await pass(EXHIBIT_VIEW.openingMs); };
  // No quick read while the view is closed.
  await quick(2);
  expect(reads()).toBe(1);
  await press(tab('Sketch'));
  expect(absent()).toBe(t('en', 'exhibitOpening'));
  expect(reads()).toBe(2);
  // A failed read counts.
  exhibits.mockRejectedValueOnce(new HttpError(424, { reason: 'timeout' }));
  await quick(8);
  expect(reads()).toBe(2 + EXHIBIT_VIEW.openingReads);

  // The room's state changed.
  answers['/api/rooms'] = [{ ...project, state: 'working', status: '' }];
  await app!.emit({ stream: 'system', kind: 'rooms', data: null });
  await pass(0);
  const changed = reads();
  await quick(8);
  expect(reads()).toBe(changed + EXHIBIT_VIEW.openingReads);

  // The view is opened again.
  await press(tab('Chat'));
  await press(tab('Sketch'));
  const reopened = reads();
  await quick(1);
  expect(reads()).toBe(reopened + 1);

  // Nothing is opening any more: no quick read goes on.
  tell(sketches({ ...BARE, unserved: 'No.' }));
  await quick(1);
  expect(absent()).toBe('No.');
  const settled = reads();
  await quick(5);
  expect(reads()).toBe(settled);
});

it('keeps the words to ask again where another option of a sketch has an address', async () => {
  await start(sketches(LIST));
  await press(tab('Sketch'));
  await press(marks()[1]);
  expect(absent()).toBe(t('en', 'exhibitNotServedAsk'));
});
