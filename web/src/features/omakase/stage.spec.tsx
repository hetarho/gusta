// The stage of an omakase project's discussion in the Chat view of its room (WEB-69).
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import fixture from '../../api/__fixtures__/omakase.json';
import { conversationServer } from '../../api/conversations.fake';
import { readOmakaseRecord, roomOmakasePath } from '../../api/omakase';
import { HttpError, lobbyStream, type Connection, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';
import { t } from '../../i18n/strings';

const ROOM = { stream: 'room:sample', id: 'sample' };
let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
  vi.unstubAllGlobals();
});

type Fields = Record<string, unknown>;
const seat = (id: string, tool: string | null, more: Fields = {}) => ({ id, tool, model: null, ...more });
const said = (id: string, round: string, participant: string, more: Fields = {}) =>
  ({ id, round, participant, line: `Line of ${id}`, text: `Text of ${id}`, points: {}, at: '2030-01-01T00:00:00.000Z', ...more });
const idea = (id: string, name: string, message: string, withdrawn: Fields | null = null) =>
  ({ id, name, purpose: '', message, points: 9, barred: false, withdrawn });
const talk = [
  said('m1', 'ideas', 'p1'), said('m2', 'ideas', 'p2'),
  said('m3', 'objections', 'p2', { objections: [{ idea: 'i1', text: 'Maps exist.' }] }),
  said('m4', 'vote', 'p1', { points: { i1: 2, i2: 1 } }),
];
const record = (messages: number, more: Fields = {}) => ({
  ...fixture.records.discussing, participants: [seat('p1', 'claude'), seat('p2', 'codex')], messages: talk.slice(0, messages),
  ideas: [idea('i1', 'Sound map', 'm1'), idea('i2', 'Fridge menu', 'm1'), idea('i3', 'To-do app', 'm2', { reason: 'Many exist', message: 'm3' })]
    .filter(({ message }) => talk.slice(0, messages).some(({ id }) => id === message)), ...more,
});

async function mount(first: Fields | null, { step = 'discussing', named = false, external = false, taken = false } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const server = conversationServer([lobbyStream, ROOM.stream]);
  const conversation = server.add(ROOM.stream, [['Asked in the room', 'Answered in the room']]);
  const other = server.add(ROOM.stream, [['Another request', 'Another answer']]);
  const room = { id: 'sample', name: 'Sample', state: 'working', status: '',
    omakase: taken ? null : { ...fixture.rooms.discussing, step, named, conversation } as Fields | null };
  const now = { record: first && { ...first, conversation } as Fields, reads: 0, broken: false };
  let connect: (state: Connection) => void = () => {};
  const get = (async (path: string) => {
    if (path === '/api/session') return external
      ? { plane: 'external', state: 'active', language: 'en', projects: 'all', lobby: false, minutes: 60 } : { paired: true, language: 'en' };
    if (path === '/api/rooms') return [{ ...room }];
    if (path === '/api/notices') return [];
    if (path === roomOmakasePath('sample')) {
      now.reads++;
      if (now.broken) throw new HttpError(500, null);
      if (now.record) return now.record;
    }
    const answer = server.get(path);
    if (answer === undefined) throw new HttpError(404, null);
    return answer;
  }) as Transport['get'];
  const store = createStore({
    get, post: (async (path: string, body: Fields) => server.post(path, body) ?? null) as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => { connect = onState; server.listen(onEvent, onState); return () => {}; },
  });
  const initialHistory = window.history.state;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} />));
  await act(async () => store.navigate(ROOM));
  await act(async () => store.showConversation(ROOM.stream, conversation));
  close = async () => {
    await act(async () => root.unmount());
    host.remove();
    window.history.replaceState(initialHistory, '');
  };
  const all = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)];
  const seats = () => all('.stage-seat').map((one) => [one.querySelector('span')!.textContent, one.querySelector('small')?.textContent ?? null, one.getAttribute('aria-current')]);
  return {
    host, store, now, other, all, seats,
    stage: () => host.querySelector<HTMLElement>('.omakase-stage'),
    line: () => host.querySelector<HTMLElement>('.stage-said')!.textContent,
    round: () => host.querySelector('.stage-round')!.textContent,
    ideas: () => all('.stage-table li').map((one) => [...one.children].map((part) => part.textContent)),
    press: (name: string) => act(async () => [...document.querySelectorAll('button')]
      .find((button) => button.getAttribute('aria-label') === name || button.textContent === name)!.click()),
    // An event has the text of its newest message alone.
    tell: (data: Fields) => act(async () => {
      const { messages } = data as { messages: { text: string }[] };
      server.tell(ROOM.stream, 'omakase', { ...data, conversation, messages: messages.map((one, at) => at === messages.length - 1 ? one : { ...one, text: undefined }) });
    }),
    step: (next: string, settled = named) => act(async () => {
      Object.assign(room.omakase!, { step: next, named: settled });
      server.tell('lobby', 'rooms', { id: 'sample' });
    }),
    takeOver: () => act(async () => {
      room.omakase = null;
      server.tell('lobby', 'rooms', { id: 'sample' });
    }),
    connection: (state: Connection) => act(async () => connect(state)),
  };
}

it('lights the one who speaks, with one sentence, and the ideas and votes as they were at that message', async () => {
  const app = await mount(record(4));
  expect(app.host.textContent).not.toContain('Answered in the room');
  expect(app.seats()).toEqual([['Claude', null, 'true'], ['Codex', null, null]]);
  expect(app.round()).toBe(t('en', 'stageVote'));
  expect(app.line()).toBe('Claude: Line of m4');
  expect(app.ideas()).toEqual([['Sound map', 'Votes: 2'], ['Fridge menu', 'Votes: 1'], ['To-do app', 'Withdrawn · Many exist']]);
  expect(app.all('.stage-table s').map((one) => one.textContent)).toEqual(['To-do app']);
  await app.press('Previous message');
  await app.press('Previous message');
  expect(app.seats()).toEqual([['Claude', null, null], ['Codex', null, 'true']]);
  expect(app.line()).toBe('Codex: Line of m2');
  expect(app.ideas()).toEqual([['Sound map'], ['Fridge menu'], ['To-do app']]);
});

it('follows a new message by itself, until a step of the owner, and again from the newest', async () => {
  const app = await mount(record(1));
  await app.tell(record(2));
  expect(app.line()).toBe('Codex: Line of m2');
  await app.press('Previous message');
  await app.tell(record(3));
  expect(app.line()).toBe('Claude: Line of m1');
  await app.press('Next message');
  await app.press('Next message');
  expect(app.line()).toBe('Codex: Line of m3');
  await app.tell(record(4));
  expect(app.line()).toBe('Claude: Line of m4');
  await app.press('Previous message');
  await app.press('Newest');
  expect(app.line()).toBe('Claude: Line of m4');
  // Each event had the text of its last message alone, and nothing was read again for the others.
  expect(app.now.reads).toBe(1);
});

it('seats three, tells two of one tool apart by the model, and keeps an older message under who wrote it', async () => {
  const three = [seat('p1', 'claude', { model: 'opus' }), seat('p2', 'codex'), seat('p3', 'claude', { model: 'sonnet' })];
  const app = await mount(record(2, { participants: three }));
  expect(app.seats()).toEqual([['Claude', 'opus', null], ['Codex', null, 'true'], ['Claude', 'sonnet', null]]);
  await app.tell(record(3, { participants: [...three, seat('p4', 'agy', { replaces: 'p2' })], messages: [...talk.slice(0, 2), said('m5', 'objections', 'p4')] }));
  expect(app.seats().map(([name, , lit]) => [name, lit])).toEqual([['Claude', null], ['Claude', null], ['Antigravity', 'true']]);
  await app.press('Previous message');
  expect(app.seats().map(([name, , lit]) => [name, lit])).toEqual([['Claude', null], ['Claude', null], ['Codex', 'true']]);
});

it('names participants by number for an external session', async () => {
  const app = await mount(record(2, { participants: [seat('p1', null, { number: 1 }), seat('p2', null, { number: 2 })] }), { external: true });
  expect(app.seats().map(([name]) => name)).toEqual(['Participant 1', 'Participant 2']);
  expect(app.line()).toBe('Participant 2: Line of m2');
});

it('opens the whole discussion as plain text', async () => {
  const text = '<b>Read</b> [this](https://example.com)\nhttps://example.com';
  const app = await mount(record(3, { messages: [said('m1', 'ideas', 'p1', { text }), ...talk.slice(1, 3)] }));
  await app.press('Read the whole discussion');
  const sheet = document.querySelector('[role="dialog"]')!;
  expect([...sheet.querySelectorAll('article')].map((one) => one.querySelector('.stage-note')!.textContent))
    .toEqual(['Claude · Round 1 of 4 · Ideas', 'Codex · Round 1 of 4 · Ideas', 'Codex · Round 2 of 4 · Objections']);
  expect(sheet.querySelector('.stage-text')!.textContent).toBe(text);
  expect(sheet.querySelector('a, b')).toBeNull();
  expect(sheet.textContent).toContain('Sound map Maps exist.');
});

it('ends with the name, the purpose and the orchestrator, and then stands closed above the messages of its own conversation', async () => {
  const settled = record(4, { product: { name: 'Sound map', purpose: 'Leave sounds on a map.' }, state: 'planning', step: 'planning' });
  const app = await mount(record(4), { step: 'planning' });
  await app.tell(settled);
  expect(app.round()).toBe('Decided');
  expect([...app.stage()!.querySelectorAll('.stage-line > *')].map((one) => one.textContent)).toEqual(['Sound map', 'Leave sounds on a map.', 'Claude leads the work']);
  expect(app.seats()[0]).toEqual(['Claude', null, 'true']);

  await app.step('building', true);
  expect(app.stage()).toBeNull();
  expect(app.host.textContent).toContain('Answered in the room');
  const [part] = app.all('.chat-scroll > .stage-part');
  expect(part!.compareDocumentPosition(app.all('.message-list')[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await app.press('Discussion · Sound map');
  expect(app.line()).toContain('Leave sounds on a map.');
  await act(async () => app.store.showConversation(ROOM.stream, app.other));
  expect(app.all('.stage-part')).toEqual([]);
});

it('stays closed in its own conversation after a take-over, while the room is open and when it is opened afterwards', async () => {
  const product = { name: 'Sound map', purpose: 'Leave sounds on a map.' };
  const taken = record(4, { product, state: 'taken' });
  const check = async (app: Awaited<ReturnType<typeof mount>>) => {
    expect(app.stage()).toBeNull();
    expect(app.host.textContent).toContain('Answered in the room');
    await app.press('Discussion · Sound map');
    expect(app.line()).toContain('Leave sounds on a map.');
    await act(async () => app.store.showConversation(ROOM.stream, app.other));
    expect(app.all('.stage-part')).toEqual([]);
  };
  const open = await mount(record(4, { product, state: 'building', step: 'building' }), { step: 'building', named: true });
  await open.takeOver();
  expect(open.all('.stage-part')).toHaveLength(1);
  await open.tell(taken);
  await check(open);
  await close!();
  await check(await mount(taken, { taken: true }));
});

it('has no stage in an ordinary room', async () => {
  const app = await mount(null, { taken: true });
  expect(app.all('.stage-part, .omakase-stage')).toEqual([]);
  expect(app.host.textContent).toContain('Answered in the room');
});

it('stays while the work rests or waits before the plan is settled', async () => {
  const app = await mount(record(2), { step: 'resting' });
  expect(app.stage()).not.toBeNull();
  await app.step('waiting');
  expect(app.stage()).not.toBeNull();
  await app.step('resting', true);
  expect(app.stage()).toBeNull();
});

it('tells each message once, with who wrote it', async () => {
  const app = await mount(record(1));
  const region = app.host.querySelector('.stage-said')!;
  expect([region.getAttribute('aria-live'), region.getAttribute('aria-atomic')]).toEqual(['polite', 'true']);
  const heard: string[] = [];
  const observer = new MutationObserver(() => heard.push(region.textContent!));
  observer.observe(region, { childList: true, subtree: true, characterData: true });
  await app.tell(record(2));
  await app.tell(record(2));
  await app.tell(record(3));
  observer.disconnect();
  expect(heard).toEqual(['Codex: Line of m2', 'Codex: Line of m3']);
  expect(app.host.querySelector('.stage-said')).toBe(region);
  expect(app.all('.omakase-stage [aria-live], .omakase-stage [role="status"]')).toEqual([region]);
});

it('shows the advice of the owner as the owner\'s message, below the ideas', async () => {
  const app = await mount(record(2, { advice: [{ id: 'a1', at: '2030-01-01T01:00:00.000Z', text: 'Make it **small**.', readAt: null }] }));
  const [advice] = app.all('.omakase-stage .owner-message');
  expect([advice!.getAttribute('aria-label'), advice!.textContent]).toEqual(['You', 'Make it **small**.']);
  expect(app.all('.stage-table')[0]!.compareDocumentPosition(advice!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('says that the discussion could not be read and reads it again, also after a lost connection', async () => {
  const app = await mount(record(2));
  app.now.broken = true;
  await app.connection('lost');
  await app.connection('online');
  // What was read stays.
  expect(app.line()).toBe('Codex: Line of m2');
  expect(app.stage()!.querySelector('[role="alert"]')!.textContent).toBe(t('en', 'stageError'));
  Object.assign(app.now, { broken: false, record: record(3) });
  await app.press('Try again');
  expect(app.line()).toBe('Codex: Line of m3');
  expect(app.stage()!.querySelector('[role="alert"]')).toBeNull();
});

it('shows the messages of the conversation where the server has no record', async () => {
  const app = await mount(null);
  expect(app.stage()).toBeNull();
  expect(app.host.textContent).toContain('Answered in the room');
});

it('moves nothing with reduced motion', () => {
  const path = existsSync(resolve('web/src/theme.css')) ? 'web/src/theme.css' : 'src/theme.css';
  const theme = readFileSync(resolve(path), 'utf8').replace(/\/\*[^]*?\*\//g, '');
  const allowed = theme.replace(/@media \(prefers-reduced-motion: no-preference\) \{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
  const rules = (css: string) => css.match(/[^{}]*(?:\.stage-|\.omakase-stage)[^{}]*\{[^{}]*\}/g) ?? [];
  expect(rules(theme).filter((rule) => /transition|animation/.test(rule))).toHaveLength(2);
  expect(rules(allowed).filter((rule) => /transition|animation/.test(rule))).toEqual([]);
});

it('shows rejection only at its last vote, with the leading remaining idea', async () => {
  const messages = [...talk.slice(0, 3), said('rev', 'revision', 'p1'),
    said('v1', 'vote', 'p1', { points: { i1: 5, i2: 2 } }), said('v2', 'vote', 'p2', { points: { i1: 7, i2: 4 } })];
  const ideas = [ { ...idea('i1', 'Sound map', 'm1'), rejected: { reason: 'common', message: 'v2' } }, idea('i2', 'Fridge menu', 'm1') ];
  const app = await mount(record(4, { messages, ideas }));
  expect(app.ideas()).toEqual([['Sound map', 'Nobody would miss it'], ['Fridge menu', 'Votes: 4']]);
  expect(app.all('.stage-table li[data-first]').map(one => one.textContent)).toEqual(['Fridge menuVotes: 4']);
  await app.press('Previous message');
  expect(app.ideas()).toEqual([['Sound map', 'Votes: 5'], ['Fridge menu', 'Votes: 2']]);
  await app.press('Previous message');
  expect(app.round()).toBe('Round 3 of 4 · Revision');
});


it('accepts only known complete rejection fields from the server', () => {
  for (const rejected of [undefined, null, {}, { reason: 'unknown', message: 'v2' }, { reason: 'late' }, { reason: 'late', message: 3 }]) {
    const parsed = readOmakaseRecord(record(1, { ideas: [{ ...idea('i1', 'Sound map', 'm1'), rejected }] }));
    expect(parsed?.ideas[0]?.rejected).toBeNull();
  }
  const parsed = readOmakaseRecord(record(1, { ideas: [{ ...idea('i1', 'Sound map', 'm1'), rejected: { reason: 'late', message: 'v2' } }] }));
  expect(parsed?.ideas[0]?.rejected).toEqual({ reason: 'late', message: 'v2' });
});
