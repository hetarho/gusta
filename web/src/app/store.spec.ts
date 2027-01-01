// @vitest-environment node
import { expect, it, onTestFinished, vi } from 'vitest';
import { createClientBuild } from './client-build';
import { createStore, EXTERNAL_PAGE, isUnreadConversation, orderRooms, ownerView, pastConversations, pastNeedsOwner, shownConversation } from './store';
import { conversationRoom, lastConversation, openTabs } from './places';
import { runIn, runOf } from '../features/yammy/message';
import { conversationId, conversationServer } from '../api/conversations.fake';
import type { ChatFrame, Conversation } from '../chat/reduce';
import { LIVE_VIEW } from '../api/live';
import omakaseFixture from '../api/__fixtures__/omakase.json';
import type { OmakaseState } from '../api/omakase';
import { HttpError, READ, type Room, type ServerEvent, type Transport, type YammyNow, type YammyProposal } from '../api/transport';
import { OUTBOX } from './outbox';

const settled = () => new Promise((resolve) => setTimeout(resolve));

it('prioritizes questions, active work and unread results in order', () => {
  const rooms = [
    { id: 'idle', state: 'idle' }, { id: 'unread', state: 'idle' },
    { id: 'locked', state: 'locked' }, { id: 'question', state: 'question' },
  ].map((room) => ({ ...room, name: room.id, status: '' })) as Room[];
  expect(orderRooms(rooms, { unread: true }).map(({ id }) => id)).toEqual(['question', 'locked', 'unread', 'idle']);
  expect(rooms[0].id).toBe('idle');
});

it('puts the room with the latest last chat first within each group', () => {
  const room = (id: string, state: Room['state'], lastChat?: string | null): Room =>
    ({ id, name: id, state, status: '', lastChat });
  const early = '2026-01-01T00:00:00.000Z', late = '2026-01-02T00:00:00.000Z';
  const rooms = [
    room('none', 'idle', null), room('old', 'idle', early), room('absent', 'idle'), room('new', 'idle', late),
    room('old-too', 'idle', early), room('unread', 'idle', early), room('unread-new', 'idle', late),
    room('working', 'working'), room('locked', 'locked', early), room('question', 'question', early),
    room('question-new', 'question', late),
  ];
  expect(orderRooms(rooms, { unread: true, 'unread-new': true }).map(({ id }) => id)).toEqual([
    'question-new', 'question', 'locked', 'working', 'unread-new', 'unread', 'new', 'old', 'old-too', 'none', 'absent',
  ]);
});

const chatAt = (hour: number) => `2026-01-01T0${hour}:00:00.000Z`;

async function chattedRooms(rooms: Room[]) {
  let emit!: Parameters<Transport['events']>[2];
  let connection!: Parameters<Transport['events']>[3];
  let roomReads = 0;
  let answer = async () => rooms;
  const store = createStore({
    get: async <T,>(path: string) => {
      if (path === '/api/session') return { paired: true } as T;
      if (path !== '/api/rooms') return [] as T;
      roomReads += 1;
      return await answer() as T;
    },
    post: async <T,>() => ({}) as T,
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _id, onEvent, onState) => { emit = onEvent; connection = onState; onState('online'); return () => {}; },
  });
  await store.start();
  await settled();
  let id = 0;
  return {
    store,
    connection: (next: 'online' | 'lost') => connection(next),
    reads: () => roomReads,
    answerWith: (next: () => Promise<Room[]>) => { answer = next; },
    order: () => orderRooms(store.getState().rooms, {}).map((room) => [room.id, room.lastChat]),
    event: (kind: 'conversations' | 'rooms', room: string, data: unknown) =>
      emit({ id: ++id, stream: `room:${room}`, kind, data } as ServerEvent),
    chat: (room: string, title: string, at: string) => emit({
      id: ++id, stream: `room:${room}`, kind: 'conversations',
      data: { id: conversationId(1), title, state: 'idle', status: '', open: true, at },
    }),
  };
}

const twoRooms = (): Room[] => [
  { id: 'first', name: 'First', state: 'idle', status: '', lastChat: chatAt(3) },
  { id: 'second', name: 'Second', state: 'idle', status: '', lastChat: null },
];

it('moves a room up at a newer message of a conversation it has not opened, without reading the room list', async () => {
  const { chat, order, reads } = await chattedRooms(twoRooms());
  const before = reads();
  chat('second', 'Hello', chatAt(2));
  expect(order()).toEqual([['first', chatAt(3)], ['second', chatAt(2)]]);
  chat('second', 'Hello', chatAt(4));
  expect(order()).toEqual([['second', chatAt(4)], ['first', chatAt(3)]]);
  // An empty conversation has the time it was opened, and an older message is not the last one.
  chat('first', '', chatAt(5));
  chat('second', 'Hello', chatAt(1));
  expect(order()).toEqual([['second', chatAt(4)], ['first', chatAt(3)]]);
  expect(reads()).toBe(before);
});

it('marks a room unread from the last result of the list, without a notice, until it is opened', async () => {
  const withResults = (first: number | null, second?: number) => twoRooms().map((room) => ({ ...room, result: room.id === 'first' ? first : second }));
  const { store, connection, event, answerWith } = await chattedRooms(withResults(7));
  expect(store.getState()).toMatchObject({ notices: [], unread: { first: true, second: false } });
  store.navigate({ stream: 'room:first', id: 'first' });
  store.navigate(null);
  expect(store.getState().unread).toEqual({ first: false, second: false });
  // An answer that ended while the connection was lost.
  connection('lost');
  answerWith(async () => withResults(7, 9));
  connection('online');
  await settled();
  expect(store.getState().unread).toEqual({ first: false, second: true });
  // A result of the room that is shown is read.
  store.navigate({ stream: 'room:second', id: 'second' });
  answerWith(async () => withResults(null, 12));
  event('rooms', 'second', null);
  await settled();
  store.navigate(null);
  expect(store.getState().unread).toEqual({ first: false, second: false });
});

it('marks a room unread at once from a newer result of a conversation, also of a closed one', async () => {
  const { store, event, reads } = await chattedRooms(twoRooms());
  const before = reads();
  const told = (result: number | null) => event('conversations', 'second',
    { id: conversationId(1), title: 'Hello', state: 'idle', status: '', open: false, at: chatAt(4), result });
  told(null);
  expect(store.getState().unread).toEqual({ first: false, second: false });
  told(5);
  expect(store.getState()).toMatchObject({ notices: [], unread: { first: false, second: true } });
  store.navigate({ stream: 'room:second', id: 'second' });
  store.navigate(null);
  // The journal replays an earlier state.
  told(4);
  told(5);
  expect(store.getState().unread.second).toBe(false);
  told(6);
  expect(store.getState().unread.second).toBe(true);
  expect(reads()).toBe(before);
});

it('shows no time from an event where the server sends none in its list', async () => {
  const { chat, order } = await chattedRooms([{ id: 'first', name: 'First', state: 'idle', status: '' }]);
  chat('first', 'Hello', chatAt(2));
  expect(order()).toEqual([['first', undefined]]);
});

it('reads the room list again when a newer message arrives while it is being read', async () => {
  const { chat, event, order, reads, answerWith } = await chattedRooms(twoRooms());
  let release!: (rooms: Room[]) => void;
  answerWith(() => new Promise((resolve) => { release = resolve; }));
  event('rooms', 'second', null);
  await settled();
  const before = reads();
  chat('second', 'Hello', chatAt(4));
  answerWith(async () => twoRooms().map((room) => room.id === 'second' ? { ...room, lastChat: chatAt(4) } : room));
  release(twoRooms());
  await settled();
  expect(reads()).toBe(before + 1);
  expect(order()).toEqual([['second', chatAt(4)], ['first', chatAt(3)]]);
});

it('keeps a draft and sends nothing while disconnected, then allows an explicit send', async () => {
  let connection!: Parameters<Transport['events']>[3];
  const post = vi.fn(async () => ({}));
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true } : { rooms: [] }) as T,
    post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _id, _event, onState) => { connection = onState; return () => {}; },
  });
  const view = { stream: 'lobby' };
  await store.start();
  store.navigate(view);
  connection('online');
  store.editDraft(view.stream, 'Keep this text');
  connection('lost');
  await store.send(view);
  expect(store.getState()).toMatchObject({ connection: 'lost', drafts: { lobby: 'Keep this text' } });
  expect(post).not.toHaveBeenCalled();

  connection('online');
  expect(post).not.toHaveBeenCalled();
  await store.send(view);
  expect(post).toHaveBeenCalledWith('/api/lobby/frame', { type: 'send', text: 'Keep this text' });
  expect(store.getState().drafts.lobby).toBe('');
});

it('keeps the indent of the first line of a message, and none before a command', async () => {
  const post = vi.fn(async () => ({}));
  let connection!: Parameters<Transport['events']>[3];
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true } : { rooms: [] }) as T,
    post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _id, _event, onState) => { connection = onState; return () => {}; },
  });
  const view = { stream: 'lobby' };
  await store.start();
  store.navigate(view);
  connection('online');
  // The command goes first: one after a message waits for the frame of that message.
  for (const [draft, text] of [['\t/usage ', '/usage'], ['\tif (x)\n\t\ty() ', '\tif (x)\n\t\ty()']]) {
    store.editDraft(view.stream, draft);
    await store.send(view);
    expect(post).toHaveBeenLastCalledWith('/api/lobby/frame', { type: 'send', text });
  }
});

it('marks the latest room result seen when opening its room and returns to pairing on 401', async () => {
  let emit!: Parameters<Transport['events']>[2];
  const setItem = vi.fn();
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true } : {
      rooms: [{ id: 'sample', name: 'Sample', state: 'idle', status: '' }],
    }) as T,
    post: async () => { throw new HttpError(401, null); },
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _id, onEvent, onState) => { emit = onEvent; onState('online'); return () => {}; },
  }, { getItem: () => '4', setItem });
  await store.start();
  emit({ id: 5, stream: 'lobby', kind: 'notice', data: { project: { id: 'sample', name: 'Sample' }, summary: 'Finished' } });
  expect(store.getState()).toMatchObject({ notices: [{ summary: 'Finished' }], unread: { sample: true } });
  const view = { stream: 'room:sample', id: 'sample' };
  store.navigate(view);
  expect(setItem).toHaveBeenCalledWith('hyper:seen:room:sample', '5');
  expect(store.getState().unread.sample).toBe(false);
  store.editDraft(view.stream, 'New message');
  await store.send(view);
  expect(store.getState()).toMatchObject({ phase: 'pair', rooms: [], view: null });
});

it('uses the live rooms snapshot when replay contains an interrupted turn', async () => {
  let emit!: Parameters<Transport['events']>[2];
  const idle = { id: 'sample', name: 'Sample', state: 'idle', status: '' } satisfies Room;
  const get = vi.fn(async (path: string) => path === '/api/session' ? { paired: true } : [idle]);
  const post = vi.fn(async () => ({}));
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _id, onEvent, onState) => { emit = onEvent; onState('online'); return () => {}; },
  });
  await store.start();
  const view = { id: idle.id, stream: 'room:sample' };
  emit({ id: 1, stream: view.stream, kind: 'frame', data: { type: 'start', text: 'Old request' } });
  emit({ id: 2, stream: 'system', kind: 'rooms', data: [{ ...idle, state: 'working' }] });
  expect(store.getState().rooms).toEqual([idle]);
  emit({ id: 3, stream: view.stream, kind: 'frame', data: { type: 'ready' } });
  emit({ id: 4, stream: view.stream, kind: 'frame', data: { type: 'history', messages: [] } });
  store.editDraft(view.stream, 'New request');
  await store.send(view);
  expect(get.mock.calls.filter(([path]) => path === '/api/rooms')).toHaveLength(2);
  expect(post).toHaveBeenCalledWith('/api/rooms/sample/frame', { type: 'send', text: 'New request' });
});

it('refreshes Home on project add and remove and keeps the added room’s earlier frames', async () => {
  let emit!: Parameters<Transport['events']>[2];
  const room = { id: 'sample', name: 'Sample', state: 'working', status: '' } satisfies Room;
  let rooms: Room[] = [];
  const events = vi.fn<Transport['events']>((_streams, _after, onEvent) => {
    emit = onEvent;
    return () => {};
  });
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true } : rooms) as T,
    post: async <T,>() => ({}) as T,
    del: async () => { throw new HttpError(404, null); },
    events,
  });
  await store.start();
  expect(events.mock.calls[0][0]).toEqual([]);
  emit({ id: 1, stream: 'room:sample', kind: 'frame', data: { type: 'history', messages: [] } });
  emit({ id: 2, stream: 'room:sample', kind: 'frame', data: { type: 'start', text: 'Handed over' } });
  rooms = [room];
  emit({ id: 3, stream: 'lobby', kind: 'rooms', data: null });
  await Promise.resolve();
  expect(store.getState().rooms).toEqual([room]);
  expect(store.getState().conversations['room:sample'].messages[0]?.text).toBe('Handed over');
  rooms = [];
  emit({ id: 4, stream: 'lobby', kind: 'rooms', data: null });
  await Promise.resolve();
  expect(store.getState().rooms).toEqual([]);
  expect(events).toHaveBeenCalledOnce();
});

it.each([
  { type: 'run', state: 'working' },
  { type: 'start', text: 'Interrupted turn' },
] satisfies ChatFrame[])('refreshes a replayed $type on room entry and reconnect without stopping it', async (data) => {
  let emit!: Parameters<Transport['events']>[2];
  let connection!: Parameters<Transport['events']>[3];
  const room = { id: 'sample', name: 'Sample', state: 'idle', status: '' } satisfies Room;
  const post = vi.fn(async () => ({}));
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true } : [room]) as T,
    post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => {
      emit = onEvent;
      connection = onState;
      onState('online');
      return () => {};
    },
  });
  await store.start();
  const view = { id: room.id, stream: 'room:sample' };
  emit({ id: 1, stream: view.stream, kind: 'frame', data });
  expect(post).not.toHaveBeenCalled();
  store.navigate(view);
  expect(post).toHaveBeenCalledExactlyOnceWith('/api/rooms/sample/frame', { type: 'runStatus' });
  connection('lost');
  connection('online');
  await Promise.resolve();
  expect(post.mock.calls).toEqual(Array(2).fill(['/api/rooms/sample/frame', { type: 'runStatus' }]));
  emit({ id: 2, stream: view.stream, kind: 'frame', data: { type: 'ready' } });
  expect(store.getState().conversations[view.stream]).toMatchObject({ active: false, run: undefined });
});

it('keeps a typed sign-in line neither in its state nor on the device', async () => {
  const setItem = vi.fn();
  const post = vi.fn(async (_path: string, _body: unknown) => ({}));
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true } : { rooms: [] }) as T,
    post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: () => () => {},
  }, { getItem: () => null, setItem });
  await store.start();
  await settled(); // The reads that follow the start.
  const before = store.getState();
  expect(await store.accountActions.sendSignInLine('relay-1', 'one-time-code')).toMatchObject({ ok: true });
  post.mockRejectedValueOnce(new HttpError(409, { error: 'The sign-in has ended.' }));
  expect(await store.accountActions.sendSignInLine('relay-1', 'one-time-code'))
    .toEqual({ ok: false, status: 409, refusal: 'The sign-in has ended.' });
  expect(post).toHaveBeenCalledWith('/api/sign-ins/relay-1/input', { text: 'one-time-code' });
  expect(store.getState()).toBe(before);
  expect(JSON.stringify(setItem.mock.calls)).not.toContain('one-time-code');
  // An answer without a body is still a success.
  post.mockResolvedValueOnce(undefined as never);
  expect(await store.accountActions.sendSignInLine('relay-1', '')).toEqual({ ok: true, data: null });
});

it('loads rights when a room opens and follows its events without going back', async () => {
  let emit!: Parameters<Transport['events']>[2];
  let connection!: Parameters<Transport['events']>[3];
  const request = {
    id: 'r1', project: 'sample', kind: 'containers', reason: 'Run the database', at: '2026-01-01T00:00:00.000Z',
    state: 'waiting', answer: null, words: null, result: null,
  };
  let rights: { requests: object[]; always: string[] } = { requests: [request], always: [] };
  const get = vi.fn(async (path: string) => path === '/api/session' ? { paired: true }
    : path === '/api/rooms' ? [{ id: 'sample', name: 'Sample', state: 'question', status: '' }] : rights);
  const store = createStore({
    get: get as Transport['get'], post: async <T,>() => ({}) as T,
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => { emit = onEvent; connection = onState; onState('online'); return () => {}; },
  });
  let id = 0;
  const change = async (data: object) => {
    emit({ id: ++id, stream: 'room:sample', kind: 'rights', data });
    await Promise.resolve();
  };
  const shown = () => store.getState().rights.sample.requests.map(({ state, words, result }) => [state, words, result]);
  const reads = () => get.mock.calls.filter(([path]) => path === '/api/rooms/sample/rights').length;
  await store.start();

  // A room that was never opened reads nothing.
  await change(request);
  expect(reads()).toBe(0);
  expect(store.getState().rights).toEqual({});

  store.navigate({ id: 'sample', stream: 'room:sample' });
  await vi.waitFor(() => expect(shown()).toEqual([['waiting', '', '']]));

  for (const [state, extra] of [
    ['allowed', {}], ['done', { result: 'Installed.' }],
  ] as const) {
    rights = { requests: [{ ...request, state, ...extra }], always: ['containers'] };
    await change(rights.requests[0]);
    await vi.waitFor(() => expect(store.getState().rights.sample.always).toEqual(['containers']));
    expect(shown()).toEqual([[state, '', 'result' in extra ? extra.result : '']]);
  }
  // A replayed earlier state does not replace the later one.
  emit({ id: ++id, stream: 'room:sample', kind: 'rights', data: request });
  expect(shown()).toEqual([['done', '', 'Installed.']]);

  for (const [other, state, extra] of [
    ['r2', 'failed', { result: 'No space left.' }], ['r3', 'refused', { words: 'Not on this server.' }],
  ] as const) {
    const next = { ...request, id: other, at: `2026-01-02T00:00:0${id}.000Z`, state, ...extra };
    rights = { ...rights, requests: [...rights.requests, next] };
    await change(next);
  }
  expect(shown()).toEqual([['done', '', 'Installed.'], ['failed', '', 'No space left.'], ['refused', 'Not on this server.', '']]);

  // The open room is read again after a lost connection.
  const before = reads();
  connection('lost');
  connection('online');
  expect(reads()).toBe(before + 1);
});

// A room with one waiting letter and one stopped sender, behind a recording transport.
async function letterRoom(session: unknown = { paired: true }) {
  let emit!: Parameters<Transport['events']>[2];
  let connection!: Parameters<Transport['events']>[3];
  const server = {
    letters: [{ id: 'l1', state: 'waiting', from: { project: 'one', name: 'One' }, to: { project: 'sample', name: 'Sample' }, what: 'Add it', at: '2026-01-01T00:00:00.000Z' }],
    stopped: [{ id: 'three', name: 'Three' }], status: 0,
  };
  const path = '/api/rooms/sample/letters';
  const get = vi.fn(async (asked: string): Promise<unknown> => {
    if (asked === '/api/session') return session;
    if (asked === '/api/rooms') return [{ id: 'sample', name: 'Sample', state: 'idle', status: '' }];
    if (asked !== path) return [];
    if (server.status) throw new HttpError(server.status, null);
    return { letters: server.letters, stopped: server.stopped };
  });
  const post = vi.fn(async (_path: string, _body: unknown): Promise<unknown> => ({}));
  const del = vi.fn(async (_path: string): Promise<unknown> => ({}));
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'], del: del as Transport['del'],
    events: (_streams, _after, onEvent, onState) => { emit = onEvent; connection = onState; onState('online'); return () => {}; },
  });
  await store.start();
  await settled();
  let id = 0;
  return {
    store, server, post, del, connection: (state: 'lost' | 'online') => connection(state),
    tell: async (stream = 'room:sample') => {
      emit({ id: ++id, stream, kind: 'letter', data: { project: 'sample', id: 'l1' } } as never);
      await settled();
    },
    reads: () => get.mock.calls.filter(([asked]) => asked === path).length,
    open: async () => { store.navigate({ id: 'sample', stream: 'room:sample' }); await settled(); },
    room: () => store.getState().letters.sample,
  };
}

it('reads the letters of an opened room, after its events and after a reconnection', async () => {
  const page = await letterRoom();
  await page.tell();
  expect(page.reads()).toBe(0);
  await page.open();
  expect(page.room().letters).toMatchObject([{ id: 'l1', state: 'waiting' }]);
  page.server.letters = [{ ...page.server.letters[0], state: 'working' }];
  await page.tell();
  expect(page.room().letters[0].state).toBe('working');
  const before = page.reads();
  await page.tell('room:other');
  expect(page.reads()).toBe(before);
  page.connection('lost');
  page.connection('online');
  expect(page.reads()).toBe(before + 1);
});

it('keeps the shown letters after a failed read, and has none on a server without them', async () => {
  const page = await letterRoom();
  await page.open();
  page.server.status = 500;
  await page.store.loadLetters('sample');
  expect(page.room()).toMatchObject({ failed: true, letters: [{ id: 'l1' }] });
  page.server.status = 0;
  await page.store.loadLetters('sample');
  expect(page.room().failed).toBe(false);
  page.server.status = 404;
  await page.store.loadLetters('sample');
  expect(page.room()).toMatchObject({ failed: false, letters: [], stopped: [] });
});

it('sends each press on a letter once and returns a refusal as text', async () => {
  const page = await letterRoom();
  await page.open();
  page.post.mockRejectedValueOnce(new HttpError(409, { error: 'The room is busy.' }));
  const reads = page.reads();
  expect(await page.store.answerLetter('sample', 'l1', 'refuse', 'Not now', true)).toMatchObject({ ok: false, refusal: 'The room is busy.' });
  expect(page.post.mock.calls).toEqual([['/api/rooms/sample/letters/l1', { answer: 'refuse', words: 'Not now', stop: true }]]);
  expect(page.reads()).toBe(reads + 1);
  expect(page.room().presses.l1).toMatchObject({ state: 'refused', reason: 'The room is busy.' });

  for (const answer of ['allow', 'withdraw', 'end'] as const) {
    page.post.mockClear();
    await page.store.answerLetter('sample', 'l1', answer);
    expect(page.post.mock.calls).toEqual([['/api/rooms/sample/letters/l1', { answer }]]);
  }
  await page.store.takeLetters('sample', 'three');
  expect(page.del.mock.calls).toEqual([['/api/rooms/sample/letters/stopped/three']]);

  // A press that got no answer is settled by the next read and is not sent again.
  page.post.mockClear();
  page.post.mockRejectedValueOnce(new TypeError('offline'));
  await page.store.answerLetter('sample', 'l1', 'allow');
  expect(page.room().presses.l1.state).toBe('unheard');
  page.server.letters = [{ ...page.server.letters[0], state: 'working' }];
  await page.tell();
  expect([page.room().presses, page.post.mock.calls.length]).toEqual([{}, 1]);
});

it('asks for no letters in an external session', async () => {
  const page = await letterRoom({ plane: 'external', state: 'active', minutes: 30, lobby: true, projects: 'all', language: 'en' });
  await page.open();
  await page.tell();
  await page.store.takeLetters('sample', 'three');
  expect([page.store.getState().phase, page.reads(), page.del.mock.calls.length]).toEqual(['home', 0, 0]);
});

it('reads a hosted product once it was asked for, and an older read never replaces a later one', async () => {
  let emit!: Parameters<Transport['events']>[2];
  const waiting: ((state: string) => void)[] = [];
  const get = vi.fn((path: string): Promise<unknown> => path === '/api/rooms/sample/live'
    ? new Promise((resolve) => waiting.push((state) => resolve({ hosting: true, state })))
    : Promise.resolve(path === '/api/session' ? { paired: true } : []));
  const store = createStore({
    get: get as Transport['get'], post: async <T,>() => ({}) as T,
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => { emit = onEvent; onState('online'); return () => {}; },
  });
  let id = 0;
  const told = (stream: string) => emit({ id: ++id, stream, kind: 'live', data: { change: 'publishing' } } as never);
  const { live } = store.progress;
  await store.start();
  told('room:sample');
  expect(waiting).toHaveLength(0);

  live.load('sample');
  told('room:other');
  expect(waiting).toHaveLength(1);
  told('room:sample');
  expect(waiting).toHaveLength(2);
  waiting[1]('publishing');
  await settled();
  waiting[0]('running');
  await settled();
  expect(live.room('sample')).toMatchObject({ shown: { state: 'publishing' }, failed: false });
});

it('marks a hosted product as old at its limit, also while a read waits for its answer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => { vi.useRealTimers(); });
  let time = 0, answers = true;
  const get = vi.fn((path: string): Promise<unknown> => path === '/api/rooms/sample/live'
    ? answers ? Promise.resolve({ hosting: true, state: 'running', ahead: 2 }) : new Promise(() => {})
    : Promise.resolve(path === '/api/session' ? { paired: true } : []));
  const store = createStore({
    get: get as Transport['get'], post: async <T,>() => ({}) as T,
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, _onEvent, onState) => { onState('online'); return () => {}; },
  }, undefined, { clock: () => time });
  const { live } = store.progress;
  const stale = () => live.room('sample')?.stale;
  const wait = async (ms: number) => { time += ms; await vi.advanceTimersByTimeAsync(ms); };
  const read = async () => { live.load('sample'); await vi.advanceTimersByTimeAsync(0); };
  await store.start();
  await read();
  await wait(LIVE_VIEW.refreshMs);
  await read();
  // The answer in between starts the limit again.
  await wait(LIVE_VIEW.refreshMs);
  expect(stale()).toBe(false);
  answers = false;
  await read();
  await wait(LIVE_VIEW.staleMs - LIVE_VIEW.refreshMs - 1);
  expect(stale()).toBe(false);
  await wait(1);
  expect(stale()).toBe(true);

  answers = true;
  await read();
  expect(stale()).toBe(false);
  // The page slept: its clock went on and its timers did not.
  time += LIVE_VIEW.staleMs;
  answers = false;
  await read();
  expect(stale()).toBe(true);

  answers = true;
  await read();
  store.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps a DNS token neither in its state nor on the device', async () => {
  const setItem = vi.fn();
  const post = vi.fn(async (_path: string, _body: unknown) => ({}));
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true } : []) as T,
    post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: () => () => {},
  }, { getItem: () => null, setItem });
  await store.start();
  const states: string[] = [];
  store.subscribe(() => states.push(JSON.stringify(store.getState())));
  const request = { base: 'preview.example.com', token: 'made-up-token' };
  expect(await store.domainActions.connect(request)).toMatchObject({ ok: true });
  post.mockRejectedValueOnce(new HttpError(400, { error: 'The token sees more than one zone.' }));
  expect(await store.domainActions.connect(request))
    .toEqual({ ok: false, status: 400, refusal: 'The token sees more than one zone.' });
  expect(post).toHaveBeenCalledWith('/api/domain', request);
  expect([...states, JSON.stringify(store.getState()), JSON.stringify(setItem.mock.calls)].join()).not.toContain('made-up-token');
});

it('follows domain events and reads the domain again once the settings asked for it', async () => {
  let emit!: Parameters<Transport['events']>[2];
  let domain = { base: '-', state: 'none' };
  const get = vi.fn(async (path: string) => path === '/api/session' ? { paired: true } : path === '/api/rooms' ? [] : domain);
  const store = createStore({
    get: get as Transport['get'], post: async <T,>() => ({}) as T,
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => { emit = onEvent; onState('online'); return () => {}; },
  });
  let id = 0;
  const event = (data: object) => emit({ id: ++id, stream: 'system', kind: 'domain', data });
  const reads = () => get.mock.calls.filter(([path]) => path === '/api/domain').length;
  await store.start();

  // Before the settings are opened the events are kept and nothing is read.
  event({ step: 'proxy', state: 'connecting', ownerOnly: 'Open port 443 in the provider firewall.' });
  event({ step: 'certificate', state: 'connecting' });
  expect(reads()).toBe(0);
  expect(store.getState().domainProgress).toEqual({
    step: 'certificate', state: 'connecting', reason: '', ownerOnly: ['Open port 443 in the provider firewall.'],
  });

  domain = { base: '-', state: 'connecting' };
  store.domainActions.load();
  await vi.waitFor(() => expect(store.getState().domain).toEqual({ base: '', state: 'connecting' }));

  domain = { base: 'preview.example.com', state: 'connected' };
  event({ step: 'base', state: 'connected' });
  await vi.waitFor(() => expect(store.getState().domain).toEqual(domain));
  expect(store.getState().domainProgress!.ownerOnly).toEqual(['Open port 443 in the provider firewall.']);

  // A new run starts clean, and so does a disconnected domain.
  event({ step: 'token', state: 'connecting' });
  expect(store.getState().domainProgress!.ownerOnly).toEqual([]);
  event({ step: 'certificate', state: 'failed', reason: 'No certificate yet.', ownerOnly: 'Open port 443.' });
  expect(store.getState().domainProgress).toMatchObject({ step: 'certificate', reason: 'No certificate yet.' });
  event({ step: 'remove', state: 'none' });
  expect(store.getState().domainProgress!.ownerOnly).toEqual([]);
});

const screens = [{ id: 'b', title: 'Beta', definition: {} }, { id: 'a', title: 'Alpha', definition: {} }];

/** A paired store whose owner routes answer what `owner` holds when they are read; a missing entry is a 404. */
async function ownerStore(owner: Record<string, unknown>) {
  let emit!: Parameters<Transport['events']>[2];
  let connection!: Parameters<Transport['events']>[3];
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/api/session') return { paired: true };
    if (path === '/api/rooms') return [];
    if (Object.hasOwn(owner, path)) return owner[path];
    throw new HttpError(404, null);
  });
  const post = vi.fn(async (_path: string, _body: unknown) => ({}));
  const store = createStore({
    get: get as Transport['get'],
    post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _id, onEvent, onState) => { emit = onEvent; connection = onState; onState('online'); return () => {}; },
  });
  await store.start();
  await settled();
  let id = 0;
  return {
    store, get, post,
    emit: async (event: { stream: string; kind: string; data?: unknown }) => {
      emit({ ...event, id: ++id } as Parameters<typeof emit>[0]);
      await settled();
    },
    connection: (state: Parameters<typeof connection>[0]) => connection(state),
    reads: () => get.mock.calls.filter(([path]) => path === '/api/owner/screens').length,
  };
}

it('keeps the owner’s screens in the server’s order and has none without the route', async () => {
  const { store } = await ownerStore({ '/api/owner/screens': { screens: [...screens, { title: 'No id' }] } });
  expect(store.getState().ownerScreens).toEqual(screens);
  expect(store.getState()).toMatchObject({ additions: [], additionsError: false });

  const bare = await ownerStore({});
  expect(bare.store.getState()).toMatchObject({ ownerScreens: [], additions: [], additionsError: false });
});

it('reloads on an owner event and returns home from a screen that disappeared', async () => {
  const owner: Record<string, unknown> = { '/api/owner/screens': { screens } };
  const { store, emit, reads } = await ownerStore(owner);
  const view = ownerView(screens[0]!);
  store.navigate(view);
  expect(store.getState().view).toBe(view);

  owner['/api/owner/screens'] = { screens: [screens[0]] };
  owner['/api/owner/additions'] = { additions: [{ name: 'Status', purpose: 'Shows rooms', off: true }] };
  await emit({ stream: 'system', kind: 'owner' });
  expect(store.getState()).toMatchObject({
    view, ownerScreens: [screens[0]], additions: [{ name: 'Status', purpose: 'Shows rooms', off: true }],
  });

  owner['/api/owner/screens'] = { screens: [] };
  await emit({ stream: 'system', kind: 'owner' });
  expect(store.getState().view).toBeNull();
  // A history entry that still names it leads home too.
  store.navigate(view);
  expect(store.getState().view).toBeNull();
  expect(reads()).toBe(3);
});

it('reads once more, not once per event, when events arrive during a read, and keeps a list it cannot read', async () => {
  const owner: Record<string, unknown> = { '/api/owner/screens': { screens } };
  const { store, get, emit, reads } = await ownerStore(owner);
  let finish!: (value: unknown) => void;
  const held = new Promise((resolve) => { finish = resolve; });
  get.mockImplementationOnce(() => held);
  for (let count = 0; count < 3; count++) await emit({ stream: 'system', kind: 'owner' });
  finish({ screens: [] });
  await settled();
  expect(reads()).toBe(3);
  expect(store.getState().ownerScreens).toEqual(screens);

  owner['/api/owner/screens'] = { nothing: true };
  owner['/api/owner/additions'] = { nothing: true };
  await emit({ stream: 'system', kind: 'owner' });
  expect(store.getState()).toMatchObject({ ownerScreens: screens, additionsError: true });
});

it('sends a screen’s request as one lobby message and keeps it when that fails', async () => {
  const { store, post } = await ownerStore({});
  expect(await store.sendRequest('Check the build')).toBe(true);
  expect(post.mock.calls).toEqual([['/api/lobby/frame', { type: 'send', text: 'Check the build' }]]);
  expect(store.getState().drafts.lobby).toBeUndefined();

  post.mockRejectedValueOnce(new HttpError(500, null));
  expect(await store.sendRequest('Check again')).toBe(false);
  expect(store.getState()).toMatchObject({ messageErrors: { lobby: true }, drafts: { lobby: 'Check again' } });
});

it('sends no request while the lobby is answering or the connection is lost', async () => {
  const { store, post, emit, connection } = await ownerStore({});
  await emit({ stream: 'lobby', kind: 'frame', data: { type: 'start', text: 'Hi' } });
  expect(await store.sendRequest('Check the build')).toBe(false);
  await emit({ stream: 'lobby', kind: 'frame', data: { type: 'answer', text: 'Hello' } });
  connection('lost');
  expect(await store.sendRequest('Check the build')).toBe(false);
  expect(post).not.toHaveBeenCalled();
});

it('reads the running version when the lobby opens and has none without an answer', async () => {
  const owner: Record<string, unknown> = { '/api/version': { current: '1.2.0', latest: null } };
  const { store, get } = await ownerStore(owner);
  const open = async () => {
    store.navigate({ stream: 'lobby' });
    await settled();
    return store.getState().version;
  };
  expect(await open()).toEqual({ running: '1.2.0', latest: null });
  owner['/api/version'] = { current: '1.2.0', latest: '1.3.0' };
  expect(await open()).toEqual({ running: '1.2.0', latest: '1.3.0' });
  delete owner['/api/version'];
  expect(await open()).toBeNull();
  owner['/api/version'] = { current: '1.2.0' };
  await open();
  get.mockImplementation(async () => { throw new HttpError(500, null); });
  expect(await open()).toBeNull();
});

const running = { state: 'running', from: '1.2.0', to: '1.3.0', step: 'install' };

it('replaces the upgrade state with each event, lets the server have the last word and reads the version when done', async () => {
  const owner: Record<string, unknown> = {
    '/api/version': { current: '1.2.0', latest: '1.3.0' }, '/api/upgrade': running,
  };
  const { store, emit, get } = await ownerStore(owner);
  const event = (data: object) => emit({ stream: 'system', kind: 'upgrade', data });
  expect(store.getState()).toMatchObject({ version: { running: '1.2.0' }, upgrade: { state: 'running', step: 'install' } });

  for (const step of ['dev', 'migrate']) {
    owner['/api/upgrade'] = { ...running, step };
    await event({ ...running, step });
    expect(store.getState().upgrade?.step).toBe(step);
  }

  owner['/api/upgrade'] = { ...running, state: 'done', step: null };
  owner['/api/version'] = { current: '1.3.0', latest: '1.3.0' };
  await event({ ...running, state: 'done', step: null });
  expect(store.getState()).toMatchObject({ upgrade: { state: 'done' }, version: { running: '1.3.0' } });

  // A replayed step of that upgrade does not outlast the server's answer.
  await event(running);
  expect(store.getState().upgrade?.state).toBe('done');
  // What names no state is no news.
  const reads = get.mock.calls.length;
  await event({ state: 'other' });
  expect(store.getState().upgrade?.state).toBe('done');
  expect(get.mock.calls).toHaveLength(reads);
});

it('reads the upgrade and the version again after a lost connection, and keeps the move while it is lost', async () => {
  const moving = { ...running, state: 'moving', step: null };
  const owner: Record<string, unknown> = {
    '/api/version': { current: '1.2.0', latest: '1.3.0' }, '/api/upgrade': moving,
  };
  const { store, connection } = await ownerStore(owner);
  expect(store.getState().upgrade?.state).toBe('moving');

  connection('lost');
  await settled();
  expect(store.getState().upgrade?.state).toBe('moving');
  owner['/api/upgrade'] = { ...moving, state: 'done' };
  owner['/api/version'] = { current: '1.3.0', latest: null };
  connection('connecting');
  connection('online');
  await settled();
  expect(store.getState()).toMatchObject({ upgrade: { state: 'done', to: '1.3.0' }, version: { running: '1.3.0' } });
});

it('forgets a closed version once an upgrade runs, but not for a replayed step', async () => {
  const owner: Record<string, unknown> = { '/api/upgrade': { ...running, state: 'failed', step: null, reason: 'No disk' } };
  const { store, emit } = await ownerStore(owner);
  store.closeUpgrade('1.3.0');
  await emit({ stream: 'system', kind: 'upgrade', data: running });
  expect(store.getState().upgradeClosed).toBe('1.3.0');

  owner['/api/upgrade'] = running;
  await emit({ stream: 'system', kind: 'upgrade', data: running });
  expect(store.getState().upgradeClosed).toBe('');
});

it('posts no frame on the dev instance', async () => {
  const post = vi.fn(async () => ({}));
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true, instance: 'dev' } : []) as T,
    post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _id, _event, onState) => { onState('online'); return () => {}; },
  });
  await store.start();
  expect(store.getState().dev).toBe(true);
  const view = { stream: 'lobby' };
  store.editDraft(view.stream, 'Start something');
  expect(await store.send(view)).toBe(false);
  expect(await store.sendRequest('Check')).toBe(false);
  expect(await store.postFrame(view, { type: 'interrupt' })).toBe(false);
  store.setLanguage('ko');
  expect(post).not.toHaveBeenCalled();
});

it('empties the lobby from the stream’s ready and empty history, never by itself, and keeps the draft', async () => {
  const { store, emit, post } = await ownerStore({});
  const frame = (data: ChatFrame) => emit({ stream: 'lobby', kind: 'frame', data });
  const lobby = () => store.getState().conversations.lobby!;
  async function emptied() {
    expect(await store.newLobbyConversation()).toBe(true);
    expect(lobby().messages).not.toEqual([]);
    await frame({ type: 'ready' });
    await frame({ type: 'history', messages: [] });
    expect(lobby()).toMatchObject({ messages: [], partial: '', active: false, approval: null });
    expect(lobby().plan).toBeUndefined();
    expect(lobby().error).toBeUndefined();
    expect(store.getState().drafts.lobby).toBe('Keep this text');
  }
  store.navigate({ stream: 'lobby' });
  store.editDraft('lobby', 'Keep this text');

  // A cut-off turn leaves a partial answer and a plan, a failed one an error and an approval.
  await frame({ type: 'start', text: 'Cut off' });
  await frame({ type: 'progress', text: 'Half an answer' });
  await frame({ type: 'plan', snapshot: {} as never });
  expect(lobby()).toMatchObject({ partial: 'Half an answer', plan: {} });
  await emptied();
  await frame({ type: 'start', text: 'Failing' });
  await frame({ type: 'answer', text: 'Old failure', error: true, approval: { id: 'a' } as never });
  expect(lobby()).toMatchObject({ error: 'Old failure', approval: { id: 'a' } });
  await emptied();
  expect(post.mock.calls).toEqual(Array(2).fill(['/api/lobby/conversation', {}]));
});

it('empties one room from its stream’s ready and empty history and leaves another room and the lobby', async () => {
  const { store, emit, post } = await ownerStore({});
  const frame = (stream: string, data: ChatFrame) => emit({ stream, kind: 'frame', data });
  const conversation = (stream: string) => store.getState().conversations[stream]!;
  const streams = ['room:one', 'room:two', 'lobby'];
  for (const stream of streams) {
    store.editDraft(stream, `Draft of ${stream}`);
    await frame(stream, { type: 'history', messages: [{ who: 'user', text: 'Earlier' }] });
    await frame(stream, { type: 'run', state: 'done', summary: { saved: [{ title: 'Earlier result' }] } });
    await frame(stream, { type: 'start', text: 'Failing' });
    await frame(stream, { type: 'answer', text: 'Old failure', error: true, approval: { id: 'a' } });
    await frame(stream, { type: 'questions', questions: { count: 1 } });
    await frame(stream, { type: 'progress', text: 'Half an answer' });
    await frame(stream, { type: 'plan', snapshot: {} });
    await frame(stream, { type: 'run', state: 'done', summary: { saved: [{ title: 'Earlier result' }] } });
  }
  const others = [conversation('room:two'), conversation('lobby')];

  expect(await store.newRoomConversation('one')).toBe(true);
  expect(post.mock.calls).toEqual([['/api/rooms/one/conversation', {}]]);
  // A server with one conversation per place empties it by the stream alone.
  expect(conversation('room:one').messages).not.toEqual([]);
  await frame('room:one', { type: 'ready' });
  await frame('room:one', { type: 'history', messages: [] });

  expect(conversation('room:one')).toMatchObject({
    messages: [], partial: '', active: false, approval: null, questions: null, showRunSummary: false,
  });
  expect(conversation('room:one').plan).toBeUndefined();
  expect(conversation('room:one').error).toBeUndefined();
  // The room's report view is the project's, not the conversation's.
  expect(conversation('room:one').report).toMatchObject({ saved: [{ title: 'Earlier result' }] });
  expect([conversation('room:two'), conversation('lobby')]).toEqual(others);
  expect(conversation('room:two')).toMatchObject({ showRunSummary: true, questions: { count: 1 }, error: 'Old failure' });
  expect(store.getState().drafts).toMatchObject(Object.fromEntries(streams.map((stream) => [stream, `Draft of ${stream}`])));
});

// A page on a server with several conversations per place. A request can be held or refused by its path.
async function conversing({ external, storage, streams = ['lobby', 'room:one'], prepare, older, client, answers = {} }: {
  external?: boolean | { lobby: boolean }; storage?: Pick<Storage, 'getItem' | 'setItem'>; streams?: string[];
  prepare?: () => Promise<{ image: { mediaType: string; data: string } }>;
  /** The server says no place to follow the events from. */
  older?: boolean;
  client?: ReturnType<typeof createClientBuild>;
  /** By path, what a route beside the conversations answers now. */
  answers?: Record<string, () => unknown>;
} = {}, fill?: (server: ReturnType<typeof conversationServer>) => void) {
  const server = conversationServer(streams, { older });
  fill?.(server);
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const gets: string[] = [];
  // Every event the page was sent, and the places it opened the stream from.
  const events: ServerEvent[] = [];
  const opened: number[] = [];
  const held: { path: string; settle: (error?: Error) => void }[] = [];
  let hold = (_method: string, _path: string) => false;
  // The answer is of the moment the server took the request, however late it arrives.
  function answer(method: string, path: string, run: () => unknown) {
    if (!hold(method, path)) return Promise.resolve().then(run);
    return new Promise((resolve, reject) => {
      const early = method === 'GET' ? run() : undefined;
      held.push({ path, settle: (error) => error ? reject(error) : resolve(early ?? run()) });
    });
  }
  const store = createStore({
    get: ((path: string) => {
      gets.push(path);
      if (path === '/api/session' && !answers[path]) {
        return Promise.resolve(external ? { plane: 'external', state: 'active', projects: 'all', lobby: true, minutes: 30, ...(external === true ? {} : external) }
          : { paired: true });
      }
      if (answers[path]) return answer('GET', path, answers[path]);
      if (path === '/api/rooms') {
        // The room's state is the most urgent of its conversations.
        return Promise.resolve([{ id: 'one', name: 'One', state: 'working', status: 'busy' }]);
      }
      return answer('GET', path, () => {
        const data = server.get(path);
        if (data === undefined) throw new HttpError(404, null);
        return data;
      });
    }) as Transport['get'],
    post: ((path: string, body: Record<string, unknown>) => {
      posts.push({ path, body });
      return answer('POST', path, () => server.post(path, body) ?? {});
    }) as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, after, onEvent, onState) => {
      opened.push(after);
      server.listen((event) => { events.push(event); onEvent(event); }, onState, after);
      return () => {};
    },
  }, storage, { prepare, client, clock: () => Date.now() });
  await store.start();
  const state = store.getState;
  return {
    server, store, posts, gets, events, opened, held, state,
    hold: (test: (method: string, path: string) => boolean) => { hold = test; },
    release: () => { hold = () => false; },
    async open(stream = 'lobby') {
      store.navigate(stream === 'lobby' ? { stream } : { stream, id: stream.slice('room:'.length) });
      await settled();
    },
    texts: (stream = 'lobby') => shownConversation(state(), stream)?.messages.map(({ text }) => text) ?? [],
    tabs: (stream = 'lobby') => openTabs(state(), stream).map(({ id }) => id),
    shown: (stream = 'lobby') => state().places[stream]!.shown,
    sends: () => posts.filter(({ body }) => body.type === 'send').map(({ body }) => [body.conversation, body.text]),
    type(text: string, stream = 'lobby') {
      store.editDraft(stream, text);
      return store.send(stream === 'lobby' ? { stream } : { stream, id: stream.slice('room:'.length) });
    },
  };
}
const isFrame = (_method: string, path: string) => path.endsWith('/frame');
const isCreation = (method: string, path: string) => method === 'POST' && path.endsWith('/conversation');
const isTabs = (method: string, path: string) => method === 'GET' && path.includes('/conversations?');
const isPage = (method: string, path: string) => method === 'GET' && /\/conversations\/[^?]+$/.test(path);
const photo = { mediaType: 'image/png', data: 'AAAA' };

it('sends a chosen option once after a line of the server, and none after a newer answer (ARCH-23)', async () => {
  let id = '';
  const page = await conversing({}, (server) => { id = server.add('lobby', [['Ask', 'Old answer']]); });
  const { store, server } = page;
  await page.open();
  const view = { stream: 'lobby' };
  server.say('lobby', id, { type: 'answer', text: 'Which one?', choices: ['Yes', 'No'] });
  server.say('lobby', id, { type: 'notice', text: 'A run ended' });
  await settled();
  expect(await store.choose(view, 'Other')).toBe(false);
  expect(page.sends()).toEqual([]);
  await store.choose(view, 'Yes');
  expect(page.sends()).toEqual([[id, 'Yes']]);
  // The owner's message is on its way or taken: no second one.
  expect(await store.choose(view, 'No')).toBe(false);
  server.say('lobby', id, { type: 'start', text: 'Yes' });
  server.say('lobby', id, { type: 'answer', text: 'Fine.' });
  server.say('lobby', id, { type: 'notice', text: 'A run ended' });
  await settled();
  expect(await store.choose(view, 'No')).toBe(false);
  expect(page.sends()).toEqual([[id, 'Yes']]);
});

it('puts each frame into the conversation it names and keeps the draft, photos, plan and run of one out of another', async () => {
  let a = '', b = '';
  const page = await conversing({ prepare: async () => ({ image: photo }) }, (server) => {
    a = server.add('room:one', [['Ask A', 'Answer A']]);
    b = server.add('room:one', [['Ask B', 'Answer B']]);
  });
  const { store, server, state } = page;
  await page.open('room:one');
  // The one used last.
  expect(page.shown('room:one')).toBe(b);
  store.editDraft('room:one', 'Draft of B');
  await store.addImages('room:one', [new Blob()]);
  server.say('room:one', b, { type: 'start', text: 'More B', speaker: 'claude' });
  server.say('room:one', b, { type: 'plan', snapshot: { plan: { steps: ['x'], completed: 0 } } });
  server.say('room:one', b, { type: 'run', state: 'working', status: { step: 'Build' } });
  expect(page.texts('room:one')).toEqual(['Ask B', 'Answer B', 'More B']);

  store.showConversation('room:one', a);
  await settled();
  expect(page.texts('room:one')).toEqual(['Ask A', 'Answer A']);
  const key = `room:one/${a}`;
  expect(state().conversations[key]).toMatchObject({ active: false });
  expect(state().conversations[key]!.plan).toBeUndefined();
  expect(state().conversations[key]!.run).toBeUndefined();
  expect(state().drafts[key]).toBeUndefined();
  expect(state().attachments[key]).toBeUndefined();
  // The room works, and this conversation does not.
  expect(conversationRoom(state(), state().rooms[0], key)).toMatchObject({ state: 'idle' });
  server.say('room:one', b, { type: 'progress', text: 'Half of B' });
  expect(page.texts('room:one')).toEqual(['Ask A', 'Answer A']);

  store.showConversation('room:one', b);
  expect(state().conversations[`room:one/${b}`]).toMatchObject({ active: true, partial: 'Half of B', run: { status: { step: 'Build' } } });
  expect(state().drafts[`room:one/${b}`]).toBe('Draft of B');
  expect(state().attachments[`room:one/${b}`]).toEqual([photo]);
});

it('keeps the order of one conversation, does not wait for another, and returns a failed message to its own input box', async () => {
  let a = '', b = '';
  const page = await conversing({}, (server) => { a = server.add('lobby', [['A', 'a']]); b = server.add('lobby', [['B', 'b']]); });
  await page.open();
  page.hold(isFrame);
  const first = page.type('B1');
  const second = page.type('B2');
  await settled();
  page.store.showConversation('lobby', a);
  await settled();
  const other = page.type('A1');
  await settled();
  expect(page.sends()).toEqual([[b, 'B1'], [a, 'A1']]);
  page.held[1]!.settle();
  expect(await other).toBe(true);
  page.store.editDraft('lobby', 'Typing in A');
  page.held[0]!.settle(new HttpError(409, { error: 'Not now.' }));
  expect([await first, await second]).toEqual([false, false]);
  expect(page.sends()).toHaveLength(2);
  expect(page.state().drafts).toMatchObject({ [`lobby/${b}`]: 'B1\nB2', [`lobby/${a}`]: 'Typing in A' });
  expect(page.state().messageErrors).toMatchObject({ [`lobby/${b}`]: 'Not now.', [`lobby/${a}`]: false });
});

it('loads the newest page once shown, takes only newer events and reads earlier pages to the first message', async () => {
  let id = '';
  const page = await conversing({}, (server) => {
    id = server.add('lobby', [1, 2, 3, 4, 5].map((n) => [`Q${n}`, `A${n}`]));
    server.say('lobby', id, { type: 'start', text: 'Open', speaker: 'claude' });
  });
  const { server, store, state } = page;
  expect(page.gets.filter((path) => isPage('GET', path))).toEqual([]);
  page.hold(isPage);
  await page.open();
  // It arrives after the page was made and before it is here.
  server.say('lobby', id, { type: 'progress', text: 'Half' });
  page.held[0]!.settle();
  await settled();
  expect(page.texts()).toEqual(['Q4', 'A4', 'Q5', 'A5', 'Open']);
  expect(shownConversation(state(), 'lobby')).toMatchObject({ active: true, partial: 'Half' });
  page.release();
  server.say('lobby', id, { type: 'answer', text: 'Done', choices: ['Yes', 'No'] });
  expect(page.texts()).toEqual(['Q4', 'A4', 'Q5', 'A5', 'Open', 'Done']);

  await store.loadEarlier('lobby');
  await store.loadEarlier('lobby');
  await store.loadEarlier('lobby');
  expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3', 'Q4', 'A4', 'Q5', 'A5', 'Open', 'Done']);
  expect(state().histories[`lobby/${id}`]).toEqual({ page: 'ready', earlier: 'none' });
  expect(shownConversation(state(), 'lobby')!.messages.at(-1)!.choices).toEqual(['Yes', 'No']);
});

// A page that opens in the middle of a turn of a room, after a long history. The server sends it no event from before.
const midTurn: ChatFrame[] = [
  { type: 'ready', waiting: true }, { type: 'start', text: 'Build it', speaker: 'claude' },
  { type: 'plan', snapshot: { plan: { steps: ['Read', 'Write'], completed: 1 } } },
  { type: 'progress', text: 'Writing', activity: 'Edit' },
  { type: 'questions', questions: { count: 1, work: 'W-1' } },
  { type: 'run', state: 'working', status: { step: 'check', saved: 2 } },
  { type: 'waiting', id: 'w1', text: 'And the tests' },
];
async function openedLate(options: Parameters<typeof conversing>[0] = {}, fill?: (server: ReturnType<typeof conversationServer>, id: string) => void) {
  let id = '';
  const page = await conversing(options, (server) => {
    server.add('lobby', [['Old', 'old']]);
    id = server.add('room:one', Array.from({ length: 200 }, (_, turn): [string, string] => [`Request ${turn}`, `Answer ${turn}`]));
    fill?.(server, id);
  });
  await page.open();
  await page.open('room:one');
  return { ...page, id, conversation: () => shownConversation(page.state(), 'room:one')! };
}

it('follows the events from the place the tabs were read at, and is sent none before it', async () => {
  const page = await openedLate();
  expect(page.opened).toEqual([page.server.tell('system', 'owner', null) - 1]);
  expect(page.events.map(({ kind }) => kind)).toEqual(['owner']);
  expect(page.texts('room:one')).toEqual(['Request 198', 'Answer 198', 'Request 199', 'Answer 199']);
  // The connection is lost: what came meanwhile follows once.
  page.server.connect('lost');
  page.server.say('room:one', page.id, { type: 'start', text: 'Next', speaker: 'claude' });
  page.server.say('room:one', page.id, { type: 'answer', text: 'Done' });
  page.server.connect('online');
  await settled();
  expect(page.texts('room:one').slice(-2)).toEqual(['Next', 'Done']);
  expect(new Set(page.events.map(({ id }) => id)).size).toBe(page.events.length);
});

it('misses no event between the first read and the opening of the stream', async () => {
  let server!: ReturnType<typeof conversationServer>;
  const page = await conversing({ answers: { '/api/rooms': () => {
    // Sent while the rooms are read, after the tabs.
    server.tell('lobby', 'notice', { project: null, summary: 'Between' });
    return [];
  } } }, (now) => {
    server = now;
    server.add('lobby', [['Old', 'old']]);
  });
  expect(page.events).toHaveLength(1);
  expect(page.state().notices).toMatchObject([{ summary: 'Between' }]);
});

it('takes every event from a server that tells no place', async () => {
  const older = await openedLate({ older: true });
  expect(older.opened).toEqual([0]);
  expect(older.events.length).toBeGreaterThan(400);
  expect(older.texts('room:one')).toEqual(['Request 198', 'Answer 198', 'Request 199', 'Answer 199']);
});

it('follows the events from the tabs of a room when those of the lobby cannot be read, and reads these again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => { vi.useRealTimers(); });
  let server!: ReturnType<typeof conversationServer>, down = true;
  const lobby = '/api/lobby/conversations?open=1';
  const page = await conversing({ answers: { [lobby]: () => {
    if (down) throw new HttpError(500, null);
    return server.get(lobby);
  } } }, (now) => {
    server = now;
    server.add('lobby', [['Old', 'old']]);
    server.add('room:one', [['Built', 'built']]);
  });
  expect(page.state().phase).toBe('home');
  expect(page.opened).toEqual([server.tell('system', 'owner', null) - 1]);
  expect(page.events.map(({ kind }) => kind)).toEqual(['owner']);
  page.store.navigate({ stream: 'room:one', id: 'one' });
  await vi.advanceTimersByTimeAsync(0);
  expect(page.texts('room:one')).toEqual(['Built', 'built']);
  down = false;
  await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
  page.store.navigate({ stream: 'lobby' });
  await vi.advanceTimersByTimeAsync(0);
  expect(page.texts()).toEqual(['Old', 'old']);
});

it('opens no stream while no tabs can be read, and tries again by itself', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => { vi.useRealTimers(); });
  let server!: ReturnType<typeof conversationServer>, down = true;
  const lists = ['/api/lobby/conversations?open=1', '/api/rooms/one/conversations?open=1'];
  const page = await conversing({ answers: Object.fromEntries(lists.map((path, index) => [path, () => {
    // A room that is gone does not make this a server of one conversation per place.
    if (down) throw new HttpError(index ? 404 : 500, null);
    return server.get(path);
  }])) }, (now) => {
    server = now;
    server.add('lobby', [['Old', 'old']]);
  });
  expect([page.state().phase, page.opened]).toEqual(['unavailable', []]);
  await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
  expect([page.state().phase, page.opened]).toEqual(['unavailable', []]);
  down = false;
  await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
  expect(page.state().phase).toBe('home');
  expect(page.opened).toEqual([server.tell('system', 'owner', null) - 1]);
  page.store.navigate({ stream: 'lobby' });
  await vi.advanceTimersByTimeAsync(0);
  expect(page.texts()).toEqual(['Old', 'old']);
});

it('follows an external session without the lobby from the tabs of a room, and reads the rooms after them', async () => {
  const page = await openedLate({ external: { lobby: false } });
  expect(page.opened[0]).toBeGreaterThan(400);
  expect(page.events).toEqual([]);
  expect(page.gets.slice(0, 4)).toEqual(['/api/session', '/api/rooms', '/api/rooms/one/conversations?open=1', '/api/rooms']);
});

it.each<[string, (conversation: Conversation) => unknown, unknown]>([
  ['the turn that works', ({ active, asked }) => [active, asked], [true, 'Build it']],
  ['the plan', ({ plan }) => plan, { plan: { steps: ['Read', 'Write'], completed: 1 } }],
  ['the progress', ({ partial, turn }) => [partial, turn?.activity], ['Writing', 'Edit']],
  ['the questions', ({ questions }) => questions, { count: 1, work: 'W-1' }],
  ['the run band', ({ run }) => run?.status, { step: 'check', saved: 2 }],
  ['the waiting messages', ({ waiting, canWait }) => [waiting, canWait], [[{ id: 'w1', text: 'And the tests' }], true]],
])('has %s of a working turn without an earlier event', async (_kind, read, expected) => {
  const page = await openedLate({}, (server, id) => midTurn.forEach((frame) => server.say('room:one', id, frame)));
  expect(page.events).toEqual([]);
  expect(read(page.conversation())).toEqual(expected);
});

it('has the proposal of the last answer and its buttons without an earlier event', async () => {
  const approval = { id: 'p1', action: 'stop', preview: 'Stop the run' };
  const page = await openedLate({}, (server, id) => {
    server.say('room:one', id, { type: 'start', text: 'Stop it', speaker: 'claude' });
    server.say('room:one', id, { type: 'answer', text: 'Stop?', choices: ['Yes'], approval });
  });
  expect(page.events).toEqual([]);
  expect(page.conversation().approval).toEqual(approval);
  expect(page.conversation().messages.at(-1)!.choices).toEqual(['Yes']);
});

it('has the open rights requests without an earlier event', async () => {
  const request = { id: 'r1', project: 'one', kind: 'containers', reason: 'Run it', at: '2026-01-01T00:00:00.000Z', state: 'waiting' };
  const page = await openedLate({ answers: { '/api/rooms/one/rights': () => ({ requests: [request], always: [] }) } },
    (server) => server.tell('room:one', 'rights', request));
  expect(page.events).toEqual([]);
  expect(page.state().rights.one.requests).toMatchObject([{ id: 'r1', state: 'waiting' }]);
});

it('has the notices, and the mark of a room with a new one, without an earlier event', async () => {
  const notices: unknown[] = [];
  const values: Record<string, string> = {};
  let failures = 1;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => { vi.useRealTimers(); });
  const page = await conversing({
    storage: { getItem: (key) => values[key] ?? null, setItem: (key, value) => { values[key] = value; } },
    answers: { '/api/notices': () => {
      if (failures--) throw new TypeError('offline');
      return notices;
    } },
  }, (server) => {
    const data = { project: { id: 'one', name: 'One' }, summary: 'Finished' };
    notices.push({ id: server.tell('lobby', 'notice', data), stream: 'lobby', kind: 'notice', data });
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(page.state().notices).toEqual([]);
  // No event brings them, so a read that failed is tried again.
  await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
  expect(page.events).toEqual([]);
  expect(page.state()).toMatchObject({ notices: [{ summary: 'Finished' }], unread: { one: true } });
  page.store.navigate({ stream: 'room:one', id: 'one' });
  expect(page.state().unread.one).toBe(false);
});

it('has the state of each tab, and the mark of a closed conversation that needs the owner, without an earlier event', async () => {
  let closed = '';
  const page = await openedLate({}, (server, id) => {
    server.say('room:one', id, { type: 'start', text: 'Build it', speaker: 'claude' });
    closed = server.add('room:one', [['Ask me', 'What?']], false);
    server.change('room:one', closed, { state: 'question', status: 'Which one?' });
    server.change('room:one', server.add('room:one'), { state: 'question' });
  });
  expect(page.events).toEqual([]);
  expect(openTabs(page.state(), 'room:one').map(({ state }) => state)).toEqual(['working', 'question']);
  expect(pastNeedsOwner(page.state(), 'room:one')).toBe(true);
  // An event is newer than what is read.
  page.server.change('room:one', closed, { state: 'idle', status: '' });
  page.server.tell('room:one', 'conversations', page.server.record('room:one', closed));
  await settled();
  expect(page.state().places['room:one']!.records[closed]!.state).toBe('idle');
});

it.each(['question', 'unread'])('marks a closed conversation (%s) that many used later stand before in the list', async (kind) => {
  const storage = { getItem: (key: string) => key === 'hyper:conversations-read' ? '{"before":1,"seen":{}}' : null, setItem: () => {} };
  let closed = '';
  const page = await conversing({ storage }, (server) => {
    closed = server.add('room:one', kind === 'unread' ? [['Ask me', 'Done']] : [], false);
    if (kind === 'question') server.change('room:one', closed, { state: 'question' });
    // The pages of this server have two.
    for (let count = 0; count < 5; count++) server.add('room:one');
  });
  await page.open('room:one');
  expect(page.events).toEqual([]);
  expect(pastNeedsOwner(page.state(), 'room:one')).toBe(true);
  page.store.showConversation('room:one', closed);
  await settled();
  expect(pastNeedsOwner(page.state(), 'room:one')).toBe(kind === 'question');
});

// The title of the lobby's row on home (WEB-10).
const lastTitle = (page: Awaited<ReturnType<typeof conversing>>, openOnly = false) =>
  lastConversation(page.state().places.lobby, openOnly)?.title;
const lobbyPast = '/api/lobby/conversations';

it('knows the last conversation of the lobby at the start, a closed idle one without a result behind empty ones too', async () => {
  let closed = '';
  const page = await conversing({}, (server) => {
    server.add('lobby', [['Open', 'a']]);
    server.add('lobby', [['Older', 'b']], false);
    closed = server.add('lobby', [['Closed', 'c']], false);
    server.change('lobby', closed, { result: null });
    // The pages of this server have two.
    for (let count = 0; count < 3; count++) server.add('lobby', [], count === 0);
  });
  await settled();
  expect(page.events).toEqual([]);
  expect(lastConversation(page.state().places.lobby, false)).toEqual(page.server.record('lobby', closed));
  // Nothing after the first one with a title is read.
  expect(page.gets.filter((path) => path.startsWith(lobbyPast) && !/open=1|closed=1/.test(path))).toHaveLength(2);
});

it('follows a newer message in the lobby and the clear of its last conversation while home is open', async () => {
  let older = '', newer = '';
  const page = await conversing({}, (server) => {
    older = server.add('lobby', [['Older', 'a']], false);
    newer = server.add('lobby', [['Newer', 'b']]);
  });
  await settled();
  const tell = async (id: string, now: object) => {
    page.server.change('lobby', id, now);
    page.server.tell('lobby', 'conversations', page.server.record('lobby', id));
    await settled();
  };
  expect(lastTitle(page)).toBe('Newer');
  await tell(older, { at: '2026-01-01T00:00:00.000Z' });
  expect(lastConversation(page.state().places.lobby, false)).toMatchObject({ title: 'Older', at: '2026-01-01T00:00:00.000Z' });
  await tell(older, { title: '', at: '2026-01-02T00:00:00.000Z' });
  expect(lastTitle(page)).toBe('Newer');
  await tell(newer, { title: '', at: '2026-01-03T00:00:00.000Z' });
  expect(lastTitle(page)).toBeUndefined();
});

it('tries the read of the lobby’s last conversation again, and keeps what an event told during it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => { vi.useRealTimers(); });
  let server!: ReturnType<typeof conversationServer>, closed = '', failures = 1;
  const page = await conversing({ answers: { [lobbyPast]: () => {
    if (failures-- > 0) throw new TypeError('offline');
    return server.get(lobbyPast);
  } } }, (now) => {
    server = now;
    closed = server.add('lobby', [['Closed', 'a']], false);
    server.change('lobby', closed, { result: null });
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(lastTitle(page)).toBeUndefined();
  page.hold((_method, path) => path === lobbyPast);
  await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
  expect(page.held).toHaveLength(1);
  server.change('lobby', closed, { title: 'Told' });
  server.tell('lobby', 'conversations', server.record('lobby', closed));
  page.held[0]!.settle();
  await vi.advanceTimersByTimeAsync(0);
  expect(lastTitle(page)).toBe('Told');
});

it('has the last conversation of the lobby after a lost connection whose events are gone', async () => {
  let used = '';
  const page = await conversing({}, (server) => {
    server.add('lobby', [['Other', 'a']]);
    used = server.add('lobby', [['Used', 'b']]);
  });
  await settled();
  page.server.connect('lost');
  page.server.change('lobby', used, { at: '2026-01-01T00:00:00.000Z', result: null });
  page.server.post(`${lobbyPast}/${used}`, { open: false });
  page.server.connect('online', true);
  await settled();
  expect(page.tabs()).not.toContain(used);
  expect(lastConversation(page.state().places.lobby, false)).toEqual(page.server.record('lobby', used));
});

it('asks for no closed conversation of the lobby in an external session, and for none without the lobby', async () => {
  const fill = (server: ReturnType<typeof conversationServer>) => {
    server.add('lobby', [['Open', 'a']]);
    server.add('lobby', [['Closed', 'b']], false);
  };
  const readable = await conversing({ external: { lobby: true } }, fill);
  await settled();
  expect(lastTitle(readable, true)).toBe('Open');
  // One that was closed while the page is open is not shown either.
  readable.server.post(`${lobbyPast}/${conversationId(1)}`, { open: false });
  await settled();
  expect(lastTitle(readable, true)).toBeUndefined();
  expect(new Set(readable.gets.filter((path) => path.startsWith(lobbyPast)))).toEqual(new Set([`${lobbyPast}?open=1`]));
  const without = await conversing({ external: { lobby: false } }, fill);
  without.server.connect('lost');
  without.server.connect('online');
  await settled();
  expect(lastTitle(without, true)).toBeUndefined();
  expect(without.gets.filter((path) => path.startsWith(lobbyPast))).toEqual([]);
});

it('says what an install changed that was already running, without an earlier event', async () => {
  let change: object = { state: 'running', action: 'update', from: '1.0.0', to: '1.1.0' };
  // The room itself is not opened.
  const page = await conversing({ answers: {
    '/api/rooms': () => [{ id: 'one', name: 'One', state: 'idle', status: '', kit: { state: 'older', installed: '1.0.0', server: '1.1.0' } }],
    '/api/rooms/one/kit': () => change,
  } });
  await settled();
  expect(page.events).toEqual([]);
  expect(page.state().kits.one).toMatchObject({ state: 'running' });
  change = { ...change, state: 'done' };
  page.server.tell('system', 'kit', { id: 'one', ...change });
  await settled();
  expect(page.state().kitResults.one).toMatchObject({ state: 'done', to: '1.1.0' });
});

it('has the step and the owner’s part of a domain connection without an earlier event', async () => {
  const steps = [{ action: 'connect', step: 'proxy', state: 'done', ownerOnly: 'Open port 443.' }, { action: 'connect', step: 'certificate', state: 'started' }];
  const page = await openedLate({ answers: { '/api/domain': () => ({ base: '-', state: 'connecting', steps }) } });
  page.store.domainActions.load();
  await settled();
  expect(page.events).toEqual([]);
  expect(page.state().domainProgress).toMatchObject({ step: 'certificate', ownerOnly: ['Open port 443.'] });
});

it('shows the buttons of the last saved answer once', async () => {
  const page = await conversing({}, (server) => {
    const id = server.add('lobby', [['Q', 'A']]);
    server.say('lobby', id, { type: 'start', text: 'Which', speaker: 'claude' });
    server.say('lobby', id, { type: 'answer', text: 'This one?', choices: ['Yes', 'No'] });
  });
  await page.open();
  expect(page.texts()).toEqual(['Q', 'A', 'Which', 'This one?']);
  expect(shownConversation(page.state(), 'lobby')!.messages.at(-1)!.choices).toEqual(['Yes', 'No']);
});

it.each([false, true])('shows nothing twice and misses nothing when the stream reconnects, also while a page loads: %s', async (loading) => {
  let id = '';
  const page = await conversing({}, (server) => { id = server.add('lobby', [['Q1', 'A1']]); });
  const { server, state } = page;
  if (loading) page.hold(isPage);
  await page.open();
  server.connect('lost');
  server.say('lobby', id, { type: 'start', text: 'Q2', speaker: 'claude' });
  server.say('lobby', id, { type: 'answer', text: 'A2' });
  server.say('lobby', id, { type: 'start', text: 'Q3', speaker: 'claude' });
  server.connect('online');
  await settled();
  // The page asked for before the cut comes last, or never.
  page.held[1]?.settle();
  await settled();
  page.held[0]?.settle();
  await settled();
  expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q3']);
  server.say('lobby', id, { type: 'answer', text: 'A3' });
  expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3']);
  expect(shownConversation(state(), 'lobby')!.active).toBe(false);
});

it.each([false, true])('settles a message of a lost answer and keeps the earlier pages, with its frames gone from the journal: %s', async (dropped) => {
  let id = '';
  const page = await conversing({}, (server) => { id = server.add('lobby', [1, 2, 3].map((n) => [`Q${n}`, `A${n}`])); });
  await page.open();
  await page.store.loadEarlier('lobby');
  page.hold(isFrame);
  const sent = page.type('Q4');
  await settled();
  page.server.connect('lost');
  page.server.say('lobby', id, { type: 'start', text: 'Q4', speaker: 'claude' });
  page.server.connect('online', dropped);
  await settled();
  expect(await sent).toBe(true);
  expect(page.state()).toMatchObject({ outbox: {}, drafts: { [`lobby/${id}`]: '' } });
  expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3', 'Q4']);
  expect(page.sends()).toHaveLength(1);
});

// The connection was lost for one turn that the journal no longer holds, and every read of the page is held since.
// `tabs`: the list of the tabs is read after reconnecting.
async function behind({ dropped = true, tabs = true } = {}) {
  let id = '';
  const page = await conversing({}, (server) => { id = server.add('lobby', [['Q1', 'A1']]); });
  const { server } = page;
  await page.open();
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  server.connect('lost');
  server.say('lobby', id, { type: 'start', text: 'Q2', speaker: 'claude' });
  server.say('lobby', id, { type: 'answer', text: 'A2' });
  page.hold((method, path) => isPage(method, path) || (!tabs && isTabs(method, path)));
  server.connect('online', dropped);
  const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  const reads = () => page.gets.filter((path) => isPage('GET', path)).length;
  await tick();
  return {
    ...page, id, key: `lobby/${id}`, tick, reads,
    async fail(error: Error = new TypeError('Failed to fetch')) {
      page.held.findLast(({ path }) => isPage('GET', path))!.settle(error);
      await tick();
    },
    line: () => page.state().histories[`lobby/${id}`]!.behind,
  };
}

it('reads a shown conversation again by itself after a read that failed once', async () => {
  const page = await behind();
  await page.fail();
  expect(page.texts()).toEqual(['Q1', 'A1']);
  expect(page.line()).toBe(true);
  page.release();
  await page.tick(READ.firstMs);
  expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2']);
  expect(page.line()).toBeUndefined();
  const reads = page.reads();
  await page.tick(READ.mostMs * 10);
  expect(page.reads()).toBe(reads);
});

it.each([false, true])('applies the frames that came while reads failed once, after the one that succeeds, dropped: %s', async (dropped) => {
  const page = await behind({ dropped });
  const { server, id, state } = page;
  server.say('lobby', id, { type: 'start', text: 'Q3', speaker: 'claude' });
  await page.fail();
  server.say('lobby', id, { type: 'progress', text: 'Half' });
  expect(page.texts()).toEqual(['Q1', 'A1']);
  await page.tick(READ.firstMs);
  // The page is made here. The rest of the turn comes before its answer is here.
  server.say('lobby', id, { type: 'answer', text: 'A3' });
  server.say('lobby', id, { type: 'start', text: 'Q4', speaker: 'claude' });
  page.held.at(-1)!.settle();
  await page.tick();
  expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3', 'Q4']);
  expect(shownConversation(state(), 'lobby')).toMatchObject({ active: true, partial: '' });
  server.say('lobby', id, { type: 'answer', text: 'A4' });
  expect(page.texts().slice(-2)).toEqual(['Q4', 'A4']);
});

it('keeps the frames that wait over another lost connection', async () => {
  const page = await behind();
  const { server, id } = page;
  server.say('lobby', id, { type: 'start', text: 'Q3', speaker: 'claude' });
  await page.fail();
  server.connect('lost');
  server.say('lobby', id, { type: 'answer', text: 'A3' });
  page.release();
  server.connect('online');
  await page.tick();
  // The newest page has two turns. The one before them is read when the owner scrolls back.
  expect(page.texts()).toEqual(['Q2', 'A2', 'Q3', 'A3']);
  expect(page.state().histories[page.key]).toEqual({ page: 'ready', earlier: 'more' });
});

it('waits longer after each failed read up to a ceiling, unhurried by events, and reads nothing while offline', async () => {
  const page = await behind();
  const { server, id } = page;
  const waits: number[] = [];
  for (let count = 0; count < 7; count++) {
    await page.fail();
    server.say('lobby', id, { type: 'start', text: `More ${count}`, speaker: 'claude' });
    const reads = page.reads();
    let waited = 0;
    while (page.reads() === reads) {
      await page.tick(1000);
      waited += 1000;
    }
    waits.push(waited);
  }
  expect(waits).toEqual([2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);

  await page.fail();
  server.connect('lost');
  const reads = page.reads();
  await page.tick(READ.mostMs * 10);
  expect(page.reads()).toBe(reads);
  expect(page.texts()).toEqual(['Q1', 'A1']);
  expect(page.line()).toBe(true);
  // One that fails after the connection was lost brings no other one either.
  server.connect('online');
  await page.tick();
  expect(page.reads()).toBe(reads + 1);
  server.connect('lost');
  await page.fail();
  await page.tick(READ.mostMs * 10);
  expect(page.reads()).toBe(reads + 1);
  page.release();
  server.connect('online');
  await page.tick();
  expect(page.line()).toBeUndefined();
});

it('goes on reading a conversation that is behind when another one is shown', async () => {
  const page = await behind();
  await page.fail();
  page.release();
  page.server.add('lobby', [['Other', 'one']]);
  void page.store.newLobbyConversation();
  await page.tick(READ.firstMs);
  expect(page.shown()).not.toBe(page.id);
  expect(page.state().conversations[page.key]!.messages.map(({ text }) => text)).toEqual(['Q1', 'A1', 'Q2', 'A2']);
});

it.each([[true, 'Next'], [false, 'Next'], [false, 'Q2']])(
  'shows a message sent while the page is behind once, whatever the missed turn was, dropped: %s, text: %s', async (dropped, text) => {
    const page = await behind({ dropped });
    const { server, id, key, state } = page;
    await page.fail();
    const sent = page.type(text);
    await page.tick();
    expect(await sent).toBe(true);
    page.release();
    await page.tick(READ.firstMs);
    // The page does not have it yet: the answer it shows is of the turn before.
    expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2']);
    expect(state().outbox[key]).toMatchObject([{ text, state: 'taken' }]);
    server.say('lobby', id, { type: 'start', text, speaker: 'claude' });
    expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', text]);
    expect(state().outbox[key]).toBeUndefined();
    expect(page.sends()).toHaveLength(1);
  });

it.each([[true, true], [true, false], [false, true], [false, false]])(
  'does not take an earlier turn of the same text for a message without an answer, accepted: %s, tabs read: %s', async (accepted, tabs) => {
    const page = await behind({ tabs });
    const { server, id, key, state } = page;
    await page.fail();
    page.hold((method, path) => isFrame(method, path) || (!tabs && isTabs(method, path)));
    const sent = page.type('Q2');
    await page.tick(READ.firstMs);
    // The page tells the earlier turn alone, by its answer: the journal no longer has its start.
    expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2']);
    expect(state().outbox[key]).toMatchObject([{ text: 'Q2', state: 'posting' }]);
    page.held.at(-1)!.settle(accepted ? undefined : new HttpError(409, { error: 'Busy' }));
    await page.tick();
    expect(await sent).toBe(accepted);
    if (!accepted) {
      expect(state()).toMatchObject({ outbox: {}, drafts: { [key]: 'Q2' } });
      expect(state().messageErrors[key]).toBeTruthy();
      return;
    }
    expect(state().outbox[key]).toMatchObject([{ text: 'Q2', state: 'taken' }]);
    server.say('lobby', id, { type: 'start', text: 'Q2', speaker: 'claude' });
    expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q2']);
    expect(state().outbox[key]).toBeUndefined();
  });

it('does not take an earlier turn for a message whose connection was lost, once the tabs told that turn', async () => {
  const page = await behind();
  const { server, key, state } = page;
  await page.fail();
  page.hold(isFrame);
  const sent = page.type('Q2');
  await page.tick();
  server.connect('lost');
  server.connect('online', true);
  await page.tick(OUTBOX.settleMs);
  expect(await sent).toBe(false);
  expect(state()).toMatchObject({ outbox: {}, drafts: { [key]: 'Q2' } });
});

it.each(['refused', 'accepted', 'lost'])(
  'does not take an earlier turn for a message sent before anything was read, over a second lost connection, answer: %s', async (answer) => {
    const page = await behind({ tabs: false });
    const { server, id, key, state } = page;
    await page.fail();
    page.hold((method, path) => isFrame(method, path) || isTabs(method, path));
    const sent = page.type('Q2');
    await page.tick();
    const post = page.held.findLast(({ path }) => isFrame('POST', path))!;
    server.connect('lost');
    server.connect('online', true);
    await page.tick();
    expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2']);
    expect(state().outbox[key]).toMatchObject([{ text: 'Q2', state: 'unsure' }]);
    if (answer === 'accepted') {
      post.settle();
      await page.tick(OUTBOX.settleMs);
      expect(await sent).toBe(true);
      expect(state().outbox[key]).toMatchObject([{ text: 'Q2', state: 'taken' }]);
    } else {
      if (answer === 'refused') post.settle(new HttpError(409, { error: 'Busy' }));
      await page.tick(answer === 'refused' ? 0 : OUTBOX.settleMs);
      expect(await sent).toBe(false);
      expect(state()).toMatchObject({ outbox: {}, drafts: { [key]: 'Q2' } });
      expect(state().messageErrors[key]).toBeTruthy();
      if (answer === 'refused') return;
    }
    // Its own event still settles it, also after it went back to the input box.
    server.say('lobby', id, { type: 'start', text: 'Q2', speaker: 'claude' });
    expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q2']);
    expect(state().outbox[key]).toBeUndefined();
    expect(state().drafts[key]).toBe('');
    expect(page.sends()).toHaveLength(1);
  });

it('does not take a missed turn that was still running for a message of the same text, over a second lost connection', async () => {
  const page = await behind();
  const { server, id, key, state } = page;
  server.connect('lost');
  server.say('lobby', id, { type: 'start', text: 'Q3', speaker: 'claude' });
  server.connect('online', true);
  await page.tick();
  page.hold((method, path) => isPage(method, path) || isFrame(method, path));
  const sent = page.type('Q3');
  await page.tick();
  server.connect('lost');
  server.say('lobby', id, { type: 'answer', text: 'A3' });
  page.release();
  server.connect('online', true);
  await page.tick(OUTBOX.settleMs);
  expect(page.texts()).toEqual(['Q2', 'A2', 'Q3', 'A3']);
  expect(await sent).toBe(false);
  expect(state()).toMatchObject({ outbox: {}, drafts: { [key]: 'Q3' } });
});

// The page is up to date and shows the turn of `Q2` at work. The owner sends the same text again, and its answer is held.
async function resent() {
  let id = '';
  const page = await conversing({}, (server) => { id = server.add('lobby', [['Q1', 'A1']]); });
  const { server } = page;
  await page.open();
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  server.say('lobby', id, { type: 'ready', waiting: true });
  server.say('lobby', id, { type: 'start', text: 'Q2', speaker: 'claude' });
  server.say('lobby', id, { type: 'progress', text: 'Half' });
  page.hold(isFrame);
  const sent = page.type('Q2');
  const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  await tick();
  expect(page.state().outbox[`lobby/${id}`]).toMatchObject([{ text: 'Q2', state: 'posting' }]);
  return { ...page, id, key: `lobby/${id}`, tick, sent, post: page.held.at(-1)!, say: (data: ChatFrame) => server.say('lobby', id, data) };
}

it.each(['refused', 'accepted', 'lost'].flatMap((answer) => [[answer, true], [answer, false]] as const))(
  'does not take the turn that was working for the same text sent again over a lost connection, answer: %s, dropped: %s', async (answer, dropped) => {
    const { server, key, state, tick, sent, post, say, ...page } = await resent();
    server.connect('lost');
    say({ type: 'answer', text: 'A2' });
    server.connect('online', dropped);
    await tick();
    expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2']);
    expect(state().outbox[key]).toMatchObject([{ text: 'Q2', state: 'unsure' }]);
    if (answer === 'accepted') {
      post.settle();
      await tick(OUTBOX.settleMs);
      expect(await sent).toBe(true);
      expect(state().drafts[key]).toBe('');
    } else {
      if (answer === 'refused') post.settle(new HttpError(409, { error: 'Busy' }));
      await tick(answer === 'refused' ? 0 : OUTBOX.settleMs);
      expect(await sent).toBe(false);
      expect(state()).toMatchObject({ outbox: {}, drafts: { [key]: 'Q2' } });
      expect(state().messageErrors[key]).toBeTruthy();
      if (answer === 'refused') return;
    }
    // Its own event settles it, also after it went back to the input box.
    say({ type: 'start', text: 'Q2', speaker: 'claude' });
    expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q2']);
    expect(state().outbox[key]).toBeUndefined();
    expect(state().drafts[key]).toBe('');
    expect(page.sends()).toHaveLength(1);
  });

it.each<[string, ChatFrame[], ChatFrame[]]>([
  ['passed to that turn', [], [{ type: 'passed', id: 'p', text: 'Q2' }]],
  ['the turn after it, at work', [], [{ type: 'answer', text: 'A2' }, { type: 'start', text: 'Q2', speaker: 'claude' }]],
  ['the turn after it, ended', [{ type: 'answer', text: 'A2' }], [{ type: 'start', text: 'Q2', speaker: 'claude' }, { type: 'answer', text: 'A3' }]],
])('settles the same text sent again during its turn when only the page tells that it arrived: %s', async (_name, before, missed) => {
  const { server, key, state, tick, sent, say, ...page } = await resent();
  before.forEach(say);
  server.connect('lost');
  missed.forEach(say);
  server.connect('online', true);
  await tick();
  expect(await sent).toBe(true);
  expect(state()).toMatchObject({ outbox: {}, drafts: { [key]: '' } });
  expect(page.texts().filter((text) => text === 'Q2')).toHaveLength(2);
  expect(page.sends()).toHaveLength(1);
});

it.each([[false, 'journal'], [true, 'page']])(
  'settles a message sent before anything was read, over a second lost connection, accepted: %s, told by the %s', async (accepted, told) => {
    const page = await behind({ tabs: false });
    const { server, id, key, state } = page;
    await page.fail();
    page.hold((method, path) => isPage(method, path) || isTabs(method, path) || (!accepted && isFrame(method, path)));
    const sent = page.type('Next');
    await page.tick();
    server.connect('lost');
    server.say('lobby', id, { type: 'start', text: 'Next', speaker: 'claude' });
    page.release();
    server.connect('online', told === 'page');
    await page.tick();
    expect(await sent).toBe(true);
    expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Next']);
    expect(state()).toMatchObject({ outbox: {}, drafts: { [key]: '' } });
    expect(page.sends()).toHaveLength(1);
  });

it('settles a message by its own event when the page that is read has it first', async () => {
  const page = await behind();
  const { server, id, key, state } = page;
  await page.fail();
  void page.type('Next');
  await page.tick();
  const deliver = server.delay();
  server.say('lobby', id, { type: 'start', text: 'Next', speaker: 'claude' });
  page.release();
  await page.tick(READ.firstMs);
  expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Next']);
  deliver();
  expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Next']);
  expect(state().outbox[key]).toBeUndefined();
});

it('settles two messages of the same text one by one from the frames that waited', async () => {
  const page = await behind();
  const { server, id, key, state } = page;
  await page.fail();
  void page.type('Again');
  await page.tick();
  server.say('lobby', id, { type: 'start', text: 'Again', speaker: 'claude' });
  void page.type('Again');
  await page.tick();
  expect(state().outbox[key]).toHaveLength(2);
  page.release();
  await page.tick(READ.firstMs);
  expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Again']);
  expect(state().outbox[key]).toHaveLength(1);
  server.say('lobby', id, { type: 'passed', id: 'p', text: 'Again' });
  expect(page.texts().slice(-2)).toEqual(['Again', 'Again']);
  expect(state().outbox[key]).toBeUndefined();
});

it.each([true, false])('decides about a message without an answer only once the page is read, taken: %s', async (taken) => {
  const page = await behind();
  const { server, id, key, state } = page;
  await page.fail();
  page.hold((method, path) => isPage(method, path) || isFrame(method, path));
  const sent = page.type('Next');
  await page.tick();
  server.connect('lost');
  if (taken) server.say('lobby', id, { type: 'start', text: 'Next', speaker: 'claude' });
  server.connect('online', true);
  await page.tick(OUTBOX.settleMs * 3);
  expect(state().outbox[key]).toMatchObject([{ text: 'Next', state: 'unsure' }]);
  expect(state().drafts[key]).toBe('');
  page.held.at(-1)!.settle();
  await page.tick(OUTBOX.settleMs);
  expect(await sent).toBe(taken);
  expect(state().outbox[key]).toBeUndefined();
  expect(state().drafts[key]).toBe(taken ? '' : 'Next');
  expect(page.texts()).toEqual(['Q1', 'A1', 'Q2', 'A2', ...(taken ? ['Next'] : [])]);
  expect(page.sends()).toHaveLength(1);
});

it('shows a new conversation at once, holds its messages until it has its id, and lets the others go on', async () => {
  let id = '';
  const page = await conversing({}, (server) => { id = server.add('lobby', [['Q', 'A']]); });
  const { server, store } = page;
  await page.open();
  server.say('lobby', id, { type: 'start', text: 'Long work', speaker: 'claude' });
  page.hold(isCreation);
  const started = store.newLobbyConversation();
  expect(page.texts()).toEqual([]);
  expect(page.tabs()).toEqual([id, page.shown()]);
  const sent = page.type('First');
  store.editDraft('lobby', 'typed since');
  // A second press goes to the same one.
  void store.newLobbyConversation();
  await settled();
  expect(page.posts.map(({ path }) => path)).toEqual(['/api/lobby/conversation']);
  server.say('lobby', id, { type: 'progress', text: 'Half' });
  page.held[0]!.settle();
  expect(await started).toBe(true);
  expect(await sent).toBe(true);
  await settled();
  const fresh = conversationId(2);
  expect(page.shown()).toBe(fresh);
  expect(page.tabs()).toEqual([id, fresh]);
  expect(page.sends()).toEqual([[fresh, 'First']]);
  expect(page.state().drafts[`lobby/${fresh}`]).toBe('typed since');
  expect(page.state().conversations[`lobby/${id}`]).toMatchObject({ active: true, partial: 'Half' });
});

it('takes a refused new conversation back with the reason, and what was typed with it', async () => {
  let id = '';
  const page = await conversing({}, (server) => { id = server.add('lobby', [['Q', 'A']]); });
  await page.open();
  page.hold(isCreation);
  const started = page.store.newLobbyConversation();
  const sent = page.type('Into the new one');
  await settled();
  page.held[0]!.settle(new HttpError(409, { error: 'The server is stopping.' }));
  expect([await started, await sent]).toEqual([false, false]);
  expect(page.shown()).toBe(id);
  expect(page.tabs()).toEqual([id]);
  expect(page.state()).toMatchObject({
    outbox: {}, conversationErrors: { lobby: 'The server is stopping.' }, drafts: { [`lobby/${id}`]: 'Into the new one' },
  });
});

it('asks again for a new conversation after a lost connection and sends its message once', async () => {
  const page = await conversing({}, (server) => { server.add('lobby', [['Q', 'A']]); });
  await page.open();
  page.hold(isCreation);
  const started = page.store.newLobbyConversation();
  const sent = page.type('First');
  await settled();
  page.server.connect('lost');
  page.held[0]!.settle(new TypeError('Load failed'));
  await settled();
  expect(page.state().conversationErrors).toEqual({});
  page.release();
  page.server.connect('online');
  expect([await started, await sent]).toEqual([true, true]);
  expect(page.sends()).toEqual([[conversationId(2), 'First']]);
  expect(page.tabs()).toHaveLength(2);
});

it('keeps a draft in the temporary conversation when the tab of a Yammy run opens, and begins no conversation there (WEB-64)', async () => {
  const page = await conversing();
  const { server, store, state } = page;
  await page.open();
  store.editDraft('lobby', 'In the middle of');
  const temporary = page.shown();
  const run = server.add('lobby');
  server.change('lobby', run, { mark: 'yammy' });
  server.tell('lobby', 'conversations', server.record('lobby', run));
  await settled();
  expect(page.tabs()).toEqual([run, temporary]);
  expect(page.shown()).toBe(temporary);
  expect(state().drafts).toEqual({ [`lobby/${temporary}`]: 'In the middle of' });
  // Looking at the run's tab moves nothing either.
  store.showConversation('lobby', run);
  server.tell('lobby', 'conversations', server.record('lobby', run));
  await settled();
  expect(state().drafts).toEqual({ [`lobby/${temporary}`]: 'In the middle of' });
  expect(await store.newLobbyConversation()).toBe(true);
  const fresh = conversationId(2);
  expect(page.shown()).toBe(fresh);
  expect(state().drafts).toEqual({ [`lobby/${fresh}`]: 'In the middle of' });
});

it.each(['live', 'page'])('gives a refused message back though the planning agent wrote the same, told %s (ARCH-51)', async (source) => {
  let id = '';
  const page = await conversing({}, (server) => { id = server.add('lobby', [['Q', 'A']]); });
  const { server, state } = page;
  await page.open();
  page.hold(isFrame);
  const sent = page.type('Go on');
  await settled();
  if (source === 'page') server.connect('lost');
  server.say('lobby', id, { type: 'start', text: 'Go on', author: 'planner', speaker: 'claude' });
  if (source === 'page') {
    server.say('lobby', id, { type: 'answer', text: 'Done' });
    server.connect('online', true);
  }
  await settled();
  expect(state().outbox[`lobby/${id}`]).toHaveLength(1);
  page.held[0]!.settle(new HttpError(409, { error: 'Not now.' }));
  expect(await sent).toBe(false);
  expect(state()).toMatchObject({ drafts: { [`lobby/${id}`]: 'Go on' }, messageErrors: { [`lobby/${id}`]: 'Not now.' } });
});

it('goes to the open empty conversation without a request', async () => {
  let empty = '', used = '';
  const page = await conversing({}, (server) => { empty = server.add('lobby'); used = server.add('lobby', [['Q', 'A']]); });
  await page.open();
  expect(page.shown()).toBe(used);
  expect(await page.store.newLobbyConversation()).toBe(true);
  expect(page.shown()).toBe(empty);
  expect(page.posts).toEqual([]);
});

// A room with the external mark and two tabs: one that was used, and an empty one, which is shown. `replace` closes the
// empty one on the server and opens another in its place, as the server does for the press.
async function markedRoom(options: Parameters<typeof conversing>[0] = {}) {
  let used = '', empty = '', fresh = '';
  const page = await conversing({
    answers: { '/api/rooms/one/rights': () => ({ requests: [], always: [], external: true }) }, ...options,
  }, (server) => {
    used = server.add('room:one', [['Q', 'A']]);
    empty = server.add('room:one');
  });
  await page.open('room:one');
  return {
    ...page, used, empty, view: { stream: 'room:one', id: 'one' }, key: (id: string) => `room:one/${id}`,
    creations: () => page.posts.filter(({ path }) => path === '/api/rooms/one/conversation').length,
    replace() {
      fresh = page.server.add('room:one');
      page.server.post(`/api/rooms/one/conversations/${empty}`, { open: false });
      return fresh;
    },
  };
}

it('asks the server for a new conversation in a marked room though an empty one is open, and stays with the same answer', async () => {
  const page = await markedRoom();
  page.store.showConversation('room:one', page.used);
  page.hold(isCreation);
  const started = page.store.newRoomConversation('one');
  expect(page.shown('room:one')).toBe(page.empty);
  expect(page.tabs('room:one')).toEqual([page.used, page.empty]);
  // A second press joins the request.
  const again = page.store.newRoomConversation('one');
  await settled();
  expect(page.creations()).toBe(1);
  page.held[0]!.settle();
  expect([await started, await again]).toEqual([true, true]);
  await settled();
  expect(page.shown('room:one')).toBe(page.empty);
  expect(page.tabs('room:one')).toEqual([page.used, page.empty]);
  expect(page.posts).toHaveLength(1);
});

it.each(['before', 'after'])('puts the answered conversation in the place of the empty one, with what was typed, when its tab closes %s the answer', async (order) => {
  let prepared!: (result: { image: typeof photo }) => void;
  const page = await markedRoom({ prepare: () => new Promise((resolve) => { prepared = resolve; }) });
  const { store, state, key, empty, used } = page;
  store.editDraft(key(empty), 'Typed');
  const first = store.addImages(key(empty), [new Blob(['one'])]);
  await settled();
  prepared({ image: photo });
  await first;
  // This photo is still being prepared when the answer comes.
  const second = store.addImages(key(empty), [new Blob(['two'])]);
  await settled();
  page.hold(order === 'before' ? isCreation : (method, path) => isCreation(method, path) || isTabs(method, path));
  const started = store.newRoomConversation('one');
  const fresh = page.replace();
  await settled();
  expect(state().drafts[key(empty)]).toBe('Typed');
  expect(page.shown('room:one')).toBe(empty);
  page.release();
  page.held.find(({ path }) => path.endsWith('/conversation'))!.settle();
  expect(await started).toBe(true);
  expect(page.shown('room:one')).toBe(fresh);
  expect(page.tabs('room:one')).toEqual([used, fresh]);
  for (const { path, settle } of page.held) if (!path.endsWith('/conversation')) settle();
  prepared({ image: photo });
  await second;
  await settled();
  expect(page.tabs('room:one')).toEqual([used, fresh]);
  expect(state().drafts).toEqual({ [key(fresh)]: 'Typed' });
  expect(state().attachments[key(fresh)]).toEqual([photo, photo]);
  expect(state().preparing[key(fresh)]).toBe(0);
  expect(page.creations()).toBe(1);
});

it('holds a message and a sheet of the empty conversation until the answer names their conversation', async () => {
  const page = await markedRoom();
  const { store, key } = page;
  page.hold(isCreation);
  const started = store.newRoomConversation('one');
  const sent = page.type('First', 'room:one');
  void store.openYammy({ ...page.view, stream: key(page.empty) });
  await settled();
  expect(page.posts.map(({ path }) => path)).toEqual(['/api/rooms/one/conversation']);
  const fresh = page.replace();
  await settled();
  page.held[0]!.settle();
  expect([await started, await sent]).toEqual([true, true]);
  await settled();
  expect(page.sends()).toEqual([[fresh, 'First']]);
  expect(page.posts.filter(({ body }) => body.type === 'setup').map(({ body }) => body.conversation)).toEqual([fresh]);
  expect(page.shown('room:one')).toBe(fresh);
  expect(page.tabs('room:one')).toEqual([page.used, fresh]);
});

it('goes back with the reason when the server refuses to replace the empty conversation, which keeps its draft', async () => {
  const page = await markedRoom();
  const { store, state, key, used, empty } = page;
  store.editDraft(key(empty), 'Typed');
  store.showConversation('room:one', used);
  page.hold(isCreation);
  const refused = store.newRoomConversation('one');
  page.held[0]!.settle(new HttpError(409, { error: 'The server is stopping.' }));
  expect(await refused).toBe(false);
  expect(page.shown('room:one')).toBe(used);
  expect(page.tabs('room:one')).toEqual([used, empty]);
  expect(state()).toMatchObject({ conversationErrors: { 'room:one': 'The server is stopping.' }, drafts: { [key(empty)]: 'Typed' } });

  // A message that waits there keeps it shown, and goes into it.
  const again = store.newRoomConversation('one');
  const sent = page.type('Typed and sent', 'room:one');
  await settled();
  expect(page.sends()).toEqual([]);
  page.held[1]!.settle(new HttpError(409, { error: 'The server is stopping.' }));
  expect([await again, await sent]).toEqual([false, true]);
  expect(page.shown('room:one')).toBe(empty);
  expect(page.sends()).toEqual([[empty, 'Typed and sent']]);
  expect(state().conversationErrors).toEqual({ 'room:one': 'The server is stopping.' });
});

it('shows a replaced conversation under its own id when it is opened again', async () => {
  const page = await markedRoom();
  const { server, store, state, key, empty } = page;
  page.hold(isCreation);
  const started = store.newRoomConversation('one');
  const fresh = page.replace();
  await settled();
  page.held[0]!.settle();
  await started;
  await page.type('Mine', 'room:one');
  // An external session writes into the replaced one, which makes it a tab again.
  server.post('/api/rooms/one/frame', { type: 'send', conversation: empty, text: 'Theirs' });
  server.say('room:one', empty, { type: 'start', text: 'Theirs', speaker: 'claude' });
  server.say('room:one', empty, { type: 'answer', text: 'Their answer' });
  await settled();
  expect(page.tabs('room:one')).toEqual([page.used, fresh, empty]);
  store.showConversation('room:one', empty);
  await settled();
  expect(page.texts('room:one')).toEqual(['Theirs', 'Their answer']);
  expect(state().conversations[key(fresh)]!.messages.map(({ text }) => text)).not.toContain('Theirs');
  await page.type('Into theirs', 'room:one');
  expect(page.sends()).toEqual([[fresh, 'Mine'], [empty, 'Into theirs']]);
});

it('replaces the shown empty conversation of a marked room when several are open, and leaves the draft of another', async () => {
  const page = await markedRoom();
  const { server, store, state, key, empty } = page;
  const other = server.add('room:one');
  server.tell('room:one', 'conversations', server.record('room:one', other));
  await settled();
  store.editDraft(key(other), 'Other');
  store.showConversation('room:one', other);
  page.hold(isCreation);
  const started = store.newRoomConversation('one');
  expect(page.shown('room:one')).toBe(other);
  page.held[0]!.settle();
  await started;
  // The server answered its first empty one.
  expect(page.shown('room:one')).toBe(empty);
  expect(state().drafts).toEqual({ [key(empty)]: 'Other' });
});

it.each([
  ['a room without the mark', false, { answers: { '/api/rooms/one/rights': () => ({ requests: [], always: [], external: false }) } }],
  ['the device of an external session', true, { external: true }],
] as const)('goes to the open empty conversation without a request in %s', async (_where, external, options) => {
  const page = await markedRoom(options);
  expect(Boolean(page.state().external)).toBe(external);
  page.store.showConversation('room:one', page.used);
  expect(await page.store.newRoomConversation('one')).toBe(true);
  expect(page.shown('room:one')).toBe(page.empty);
  expect(page.posts).toEqual([]);
});

it('takes what is typed before the tabs are known into the shown conversation, and makes the first one of a new place', async () => {
  let id = '';
  const page = await conversing({ streams: ['lobby', 'room:one'] }, (server) => { id = server.add('room:one', [['Q', 'A']]); });
  page.hold((_method, path) => path.endsWith('?open=1'));
  await page.open('room:one');
  const early = page.type('Early', 'room:one');
  page.store.editDraft('room:one', 'More');
  await settled();
  expect(page.posts).toEqual([]);
  page.held[0]!.settle();
  expect(await early).toBe(true);
  expect(page.sends()).toEqual([[id, 'Early']]);
  expect(page.state().drafts[`room:one/${id}`]).toBe('More');

  page.release();
  await page.open('lobby');
  expect(page.posts).toHaveLength(1);
  expect(await page.type('Hello')).toBe(true);
  expect(page.sends()).toEqual([[id, 'Early'], [conversationId(2), 'Hello']]);
});

it('opens the Yammy sheet before the tabs are known in the open conversation, and in a new one only where none is open', async () => {
  let id = '';
  const page = await conversing({}, (server) => { id = server.add('room:one', [['Q', 'A']]); });
  const setups = () => page.posts.filter(({ body }) => body.type === 'setup').map(({ path, body }) => [path, body.conversation]);
  const creations = () => page.posts.filter(({ path }) => isCreation('POST', path)).map(({ path }) => path);
  page.hold((_method, path) => path.endsWith('?open=1'));
  await page.open('room:one');
  void page.store.openYammy({ stream: 'room:one', id: 'one' });
  await settled();
  expect(page.posts).toEqual([]);
  page.release();
  page.held[0]!.settle();
  await settled();
  expect(creations()).toEqual([]);
  expect(setups()).toEqual([['/api/rooms/one/frame', id]]);
  expect(page.tabs('room:one')).toEqual([id]);
  expect(page.shown('room:one')).toBe(id);
  expect(page.state().yammy[`room:one/${id}`]?.pending).toBeDefined();

  const bare = await conversing();
  bare.hold((_method, path) => path.endsWith('?open=1'));
  await bare.open('room:one');
  void bare.store.openYammy({ stream: 'room:one', id: 'one' });
  bare.release();
  bare.held[0]!.settle();
  await settled();
  expect(bare.posts.map(({ path, body }) => [path, body.conversation])).toEqual([
    ['/api/rooms/one/conversation', undefined], ['/api/rooms/one/frame', conversationId(1)],
  ]);
});

it('opens the Yammy sheet on the development server as an empty entry with no setup, and only while a run works (WEB-28)', async () => {
  const run = { conversation: 'other', deadline: '2030-01-01T00:00:00.000Z', step: 'looking' };
  const page = await conversing({ answers: {
    '/api/session': () => ({ paired: true, instance: 'dev' }),
    '/api/rooms': () => [{ id: 'one', name: 'One', state: 'working', status: '', yammy: run }],
  } });
  await page.open('room:one');
  await settled();
  const posted = page.posts.length;
  await page.store.openYammy({ stream: 'room:one', id: 'one' });
  expect(Object.values(page.state().yammy)).toEqual([{}]);
  expect(page.posts).toHaveLength(posted);

  const quiet = await conversing({ answers: { '/api/session': () => ({ paired: true, instance: 'dev' }) } });
  await quiet.open('room:one');
  await quiet.store.openYammy({ stream: 'room:one', id: 'one' });
  expect(quiet.state().yammy).toEqual({});
});

it('closes and opens a tab at once, stops nothing, and takes both back with the reason when refused', async () => {
  let a = '', b = '', past = '';
  const page = await conversing({}, (server) => {
    a = server.add('lobby', [['A', 'a']]);
    b = server.add('lobby', [['B', 'b']]);
    past = server.add('lobby', [['P', 'p']], false);
  });
  const { store, state } = page;
  await page.open();
  store.editDraft('lobby', 'Draft of B');
  page.hold((method) => method === 'POST');
  const refused = store.closeConversation('lobby', b);
  expect([page.tabs(), page.shown()]).toEqual([[a], a]);
  page.held[0]!.settle(new HttpError(409, { error: 'Not now.' }));
  expect(await refused).toBe(false);
  expect([page.tabs(), page.shown()]).toEqual([[a, b], b]);
  expect(state().tabErrors.lobby).toEqual({ id: b, reason: 'Not now.' });
  expect(state().drafts[`lobby/${b}`]).toBe('Draft of B');

  const opening = store.openConversation('lobby', past);
  expect([page.tabs(), page.shown()]).toEqual([[a, b, past], past]);
  page.held[1]!.settle(new Error('offline'));
  expect(await opening).toBe(false);
  expect(page.tabs()).toEqual([a, b]);
  expect(state().tabErrors.lobby).toEqual({ id: past, reason: true });

  // What was shown can still be read.
  expect(page.shown()).toBe(past);
  store.showConversation('lobby', a);
  page.release();
  expect(await store.closeConversation('lobby', b)).toBe(true);
  expect(await store.closeConversation('lobby', a)).toBe(true);
  await settled();
  // The last one leaves an empty conversation of the server.
  expect(page.tabs()).toEqual([conversationId(4)]);
  expect(page.shown()).toBe(conversationId(4));
  expect(page.posts.every(({ body }) => typeof body.open === 'boolean')).toBe(true);
});

it('puts quoted words into the conversation that was named, though another tab is shown before it opens', async () => {
  let a = '', b = '', past = '', gone = '';
  const page = await conversing({}, (server) => {
    a = server.add('lobby', [['A', 'a']]);
    b = server.add('lobby', [['B', 'b']]);
    past = server.add('lobby', [['P', 'p']], false);
    gone = server.add('lobby', [['G', 'g']], false);
  });
  const { store, state } = page;
  await page.open();
  page.hold((method) => method === 'POST');
  const quoting = store.quoteInLinked('lobby', past, 'Quoted');
  await settled();
  expect(page.shown()).toBe(past);
  store.showConversation('lobby', a);
  page.held[0]!.settle();
  await quoting;
  expect(state().drafts[`lobby/${past}`]).toBe('Quoted');
  expect(state().drafts[`lobby/${a}`]).toBeUndefined();

  // One that cannot be opened: the words go to the shown conversation.
  const failing = store.quoteInLinked('lobby', gone, 'Other');
  await settled();
  store.showConversation('lobby', b);
  page.held[1]!.settle(new Error('offline'));
  await failing;
  expect(state().drafts[`lobby/${gone}`]).toBeUndefined();
  expect(state().drafts[`lobby/${b}`]).toBe('Other');
});

it('follows the tabs another device opens and closes', async () => {
  let a = '', b = '';
  const page = await conversing({}, (server) => { a = server.add('lobby', [['A', 'a']]); b = server.add('lobby', [['B', 'b']]); });
  await page.open();
  page.server.post('/api/lobby/conversation', {});
  await settled();
  expect(page.tabs()).toEqual([a, b, conversationId(3)]);
  expect(page.shown()).toBe(b);
  page.server.post(`/api/lobby/conversations/${a}`, { open: false });
  await settled();
  expect(page.tabs()).toEqual([b, conversationId(3)]);
});

it('lists past conversations, reads one without a request that opens it, and makes it a tab with a message', async () => {
  let past = '', tab = '';
  const page = await conversing({}, (server) => {
    past = server.add('lobby', [['Old', 'old']], false);
    server.add('lobby', [['Older tab', 'x']]);
    tab = server.add('lobby', [['Tab', 'y']]);
  });
  const { store, state } = page;
  await page.open();
  await store.loadPast('lobby');
  await store.loadPast('lobby', true);
  expect(pastConversations(state(), 'lobby').map(({ title }) => title)).toEqual(['Tab', 'Older tab', 'Old']);
  expect(state().past.lobby).toMatchObject({ next: null, state: 'ready' });
  store.showConversation('lobby', past);
  await settled();
  expect(page.texts()).toEqual(['Old', 'old']);
  expect(page.posts).toEqual([]);
  expect(page.tabs()).not.toContain(past);

  page.hold(isFrame);
  const refused = page.type('Continue');
  await settled();
  expect(page.tabs()).toContain(past);
  page.held[0]!.settle(new HttpError(409, { error: 'Not now.' }));
  expect(await refused).toBe(false);
  expect(page.tabs()).not.toContain(past);
  expect(state().drafts[`lobby/${past}`]).toBe('Continue');
  // Entering again shows a tab.
  store.navigate(null);
  await page.open();
  expect(page.shown()).toBe(tab);
});

it('keeps the read results per conversation on the device, and counts what is there at first as read', async () => {
  const values: Record<string, string> = {};
  const storage = { getItem: (key: string) => values[key] ?? null, setItem: (key: string, value: string) => { values[key] = value; } };
  let a = '', b = '';
  const page = await conversing({ storage }, (server) => { a = server.add('lobby', [['A', 'a']]); b = server.add('lobby', [['B', 'b']]); });
  const unread = (from = page) => openTabs(from.state(), 'lobby').filter((record) => isUnreadConversation(from.state(), record)).map(({ id }) => id);
  await page.open();
  expect(unread()).toEqual([]);
  for (const id of [a, b]) {
    page.server.say('lobby', id, { type: 'start', text: 'More', speaker: 'claude' });
    page.server.say('lobby', id, { type: 'answer', text: 'Done' });
  }
  await settled();
  expect(unread()).toEqual([a]);
  page.store.showConversation('lobby', a);
  expect(unread()).toEqual([]);
  page.store.navigate(null);
  page.server.say('lobby', b, { type: 'start', text: 'Again', speaker: 'claude' });
  page.server.say('lobby', b, { type: 'answer', text: 'Done again' });
  await settled();
  expect(unread()).toEqual([b]);
  // A page that starts anew has the marks of the device, and the tab it showed last.
  const again = await conversing({ storage }, (server) => {
    server.add('lobby', [['A', 'a'], ['More', 'Done']]);
    server.add('lobby', [['B', 'b'], ['More', 'Done'], ['Again', 'Done again']]);
  });
  await again.open();
  expect(again.shown()).toBe(a);
});

it('writes nothing about conversations on the device of an external session', async () => {
  const setItem = vi.fn();
  let a = '';
  const page = await conversing({ external: true, storage: { getItem: () => null, setItem } }, (server) => {
    a = server.add('room:one', [['A', 'a']]);
    server.add('room:one', [['B', 'b']]);
  });
  await page.open('room:one');
  page.store.showConversation('room:one', a);
  await page.store.newRoomConversation('one');
  await page.type('Hello', 'room:one');
  await settled();
  expect(page.sends()).toEqual([[conversationId(3), 'Hello']]);
  expect(setItem).not.toHaveBeenCalled();
});

const external = {
  none: { plane: 'external', state: 'none', language: 'en' },
  waiting: {
    plane: 'external', state: 'waiting', confirm: '482913', device: 'Chrome on Android', minutes: 30, lobby: false,
    projects: [{ id: 'sample', name: 'Sample' }], language: 'en',
  },
  active: {
    plane: 'external', state: 'active', minutes: 30, lobby: true, projects: 'all',
    language: 'en',
  },
};

// The external listener behind a recording transport, and a page that hands the test its listeners.
function externalPlane(session: unknown) {
  const server = { session, now: 1_000_000 };
  const calls: string[] = [];
  const get = vi.fn(async (path: string): Promise<unknown> => {
    calls.push(`GET ${path}`);
    if (path === '/api/session') return server.session;
    if (path === '/api/rooms') return [{ id: 'sample', name: 'Sample', state: 'idle', status: '' }];
    throw new HttpError(404, null);
  });
  const post = vi.fn(async (path: string, _body: unknown): Promise<unknown> => {
    calls.push(`POST ${path}`);
    return path === '/api/external/enter' ? { confirm: '482913' } : undefined;
  });
  const stream = {} as { emit: Parameters<Transport['events']>[2]; state: Parameters<Transport['events']>[3]; close: ReturnType<typeof vi.fn> };
  const events = vi.fn<Transport['events']>((_streams, _after, onEvent, onState) => {
    Object.assign(stream, { emit: onEvent, state: onState, close: vi.fn() });
    onState('online');
    return stream.close as () => void;
  });
  const listeners = new Map<string, (event: Event) => void>();
  const page = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (type: string, listener: unknown) => { listeners.set(type, listener as (event: Event) => void); },
    removeEventListener: (type: string) => { listeners.delete(type); },
  };
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); }, events,
  }, undefined, { clock: () => server.now, page });
  const act = (event: unknown = { isTrusted: true }) => listeners.get('pointerdown')?.(event as Event);
  const touches = () => calls.filter((call) => call === 'POST /api/external/touch').length;
  return { server, calls, get, post, events, stream, listeners, page, store, act, touches };
}

it('shows only the code screen before an external session and reads nothing else', async () => {
  const plane = externalPlane(external.none);
  await plane.store.start();
  expect(plane.store.getState()).toMatchObject({
    phase: 'external', external: { state: 'none', notice: null, error: null }, rooms: [], notices: [],
  });
  expect(plane.calls).toEqual(['GET /api/session']);
  expect(plane.events).not.toHaveBeenCalled();
  expect(plane.listeners.size).toBe(0);
});

it('keeps what the server said about a code it did not take', async () => {
  const plane = externalPlane(external.none);
  await plane.store.start();
  const refusals: [number, { error: string; triesLeft?: number }][] = [[403, { error: 'The code is wrong.', triesLeft: 4 }],
    [429, { error: 'Too many entries.' }], [403, { error: 'The code is wrong.', triesLeft: 0 }]];
  for (const [status, data] of refusals) {
    plane.post.mockRejectedValueOnce(new HttpError(status, data));
    await plane.store.enterExternal('00000000');
    expect(plane.store.getState()).toMatchObject({
      phase: 'external',
      external: { state: 'none', entering: false, error: { status, refusal: data.error, triesLeft: data.triesLeft } },
    });
  }
  expect(plane.calls).toEqual(['GET /api/session']);
});

it('asks again while a request waits and stops when it ends or is approved', async () => {
  vi.useFakeTimers();
  try {
    const plane = externalPlane(external.none);
    const reads = () => plane.calls.filter((call) => call === 'GET /api/session').length;
    await plane.store.start();
    plane.server.session = external.waiting;
    await plane.store.enterExternal('12345678');
    expect(plane.post).toHaveBeenCalledWith('/api/external/enter', { code: '12345678' });
    expect(plane.store.getState()).toMatchObject({
      phase: 'external',
      external: { state: 'waiting', confirm: '482913', minutes: 30, lobby: false, projects: external.waiting.projects },
    });
    expect(reads()).toBe(2);
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs - 1);
    expect(reads()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads()).toBe(3);
    // A lost connection does not end the wait.
    plane.get.mockRejectedValueOnce(new TypeError('offline'));
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs * 2);
    expect(reads()).toBe(4);

    plane.server.session = external.none;
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs);
    expect(plane.store.getState()).toMatchObject({ phase: 'external', external: { state: 'none', notice: 'unapproved' } });
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs * 5);
    expect(reads()).toBe(5);

    plane.server.session = external.waiting;
    await plane.store.enterExternal('87654321');
    plane.server.session = external.active;
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs);
    expect(plane.store.getState()).toMatchObject({ phase: 'home', external: { state: 'active' } });
    const read = reads();
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs * 5);
    expect(reads()).toBe(read);
    expect(plane.touches()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('asks to reconnect only when the session answer offers it, and waits as after a code', async () => {
  vi.useFakeTimers();
  try {
    const offered = { ...external.none, reconnect: true };
    const plain = externalPlane(external.none);
    await plain.store.start();
    expect(plain.store.getState().external).toMatchObject({ reconnect: false });
    await plain.store.enterExternal();
    expect(plain.post).not.toHaveBeenCalled();

    const plane = externalPlane(offered);
    await plane.store.start();
    expect(plane.store.getState().external).toMatchObject({ state: 'none', reconnect: true, reconnecting: false });
    // The press shows before the server answers, and a second one sends nothing.
    let answer!: (value: unknown) => void;
    plane.post.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const asked = plane.store.enterExternal();
    expect(plane.store.getState().external).toMatchObject({ state: 'none', reconnect: true, reconnecting: true });
    await plane.store.enterExternal();
    await plane.store.enterExternal('12345678');
    expect(plane.post.mock.calls).toEqual([['/api/external/reconnect', {}]]);
    plane.server.session = external.waiting;
    answer({ confirm: '482913' });
    await asked;
    expect(plane.store.getState()).toMatchObject({
      phase: 'external',
      external: { state: 'waiting', confirm: '482913', device: 'Chrome on Android', minutes: 30, projects: external.waiting.projects, reconnect: false },
    });

    // No answer in time: the offer stays while the session answer keeps it.
    plane.server.session = offered;
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs);
    expect(plane.store.getState().external).toMatchObject({ state: 'none', notice: 'unapproved', reconnect: true });

    // Refused by the owner: the code entry alone.
    plane.server.session = external.waiting;
    await plane.store.enterExternal();
    plane.server.session = external.none;
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs);
    expect(plane.store.getState().external).toMatchObject({ state: 'none', notice: 'unapproved', reconnect: false });

    // Approved: home, as after a code.
    const approved = externalPlane(offered);
    await approved.store.start();
    approved.server.session = external.waiting;
    await approved.store.enterExternal();
    approved.server.session = external.active;
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.pollMs);
    expect(approved.store.getState()).toMatchObject({ phase: 'home', external: { state: 'active' } });
  } finally {
    vi.useRealTimers();
  }
});

it('takes a failed reconnect request back, and the offer with it only when the device may not reconnect', async () => {
  const plane = externalPlane({ ...external.none, reconnect: true });
  await plane.store.start();
  plane.post.mockRejectedValueOnce(new TypeError('offline'));
  await plane.store.enterExternal();
  expect(plane.store.getState().external).toMatchObject({
    reconnect: true, reconnecting: false, error: { status: 0, refusal: '', reconnect: true },
  });
  plane.post.mockRejectedValueOnce(new HttpError(429, { error: 'Too many entries. Try again in a minute.' }));
  await plane.store.enterExternal();
  expect(plane.store.getState().external).toMatchObject({ reconnect: true, error: { status: 429, reconnect: true } });
  // A refused code leaves the offer too.
  plane.post.mockRejectedValueOnce(new HttpError(403, { error: 'The code is wrong.', triesLeft: 4 }));
  await plane.store.enterExternal('00000000');
  expect(plane.store.getState().external).toMatchObject({ reconnect: true, error: { status: 403, reconnect: false, triesLeft: 4 } });
  plane.post.mockRejectedValueOnce(new HttpError(403, { error: 'This device cannot reconnect. Enter a code.' }));
  await plane.store.enterExternal();
  expect(plane.store.getState().external).toMatchObject({
    reconnect: false, reconnecting: false, error: { status: 403, refusal: 'This device cannot reconnect. Enter a code.' },
  });
});

it('offers Reconnect after a session ended while the page was open, without a reload', async () => {
  const plane = externalPlane(external.active);
  await plane.store.start();
  // The idle time passed: the next request is refused, and the session answer offers the reconnection.
  plane.server.session = { ...external.none, reconnect: true };
  plane.post.mockRejectedValueOnce(new HttpError(401, null));
  plane.act();
  await settled();
  expect(plane.store.getState()).toMatchObject({ phase: 'external', external: { state: 'none', notice: 'ended', reconnect: true } });

  // Ended another way: the code entry alone. A log-out asks nothing.
  const ended = externalPlane(external.active);
  await ended.store.start();
  ended.server.session = external.none;
  ended.stream.state('unpaired');
  await settled();
  expect(ended.store.getState().external).toMatchObject({ notice: 'ended', reconnect: false });
  const left = externalPlane(external.active);
  await left.store.start();
  const reads = left.calls.filter((call) => call === 'GET /api/session').length;
  await left.store.logout();
  await settled();
  expect(left.calls.filter((call) => call === 'GET /api/session')).toHaveLength(reads);
});

it('opens home in external mode with the grant and the event stream', async () => {
  const plane = externalPlane(external.active);
  await plane.store.start();
  await settled();
  plane.store.navigate({ stream: 'lobby' });
  plane.stream.state('lost');
  plane.stream.state('online');
  await settled();
  expect(plane.store.getState()).toMatchObject({
    phase: 'home', external: { projects: 'all', lobby: true, minutes: 30 },
    rooms: [{ id: 'sample' }],
  });
  expect(plane.events).toHaveBeenCalledOnce();
  // No version, upgrade or owner's screen: an external session has none of them.
  expect(new Set(plane.calls)).toEqual(new Set(['GET /api/session', 'GET /api/rooms', 'GET /api/notices',
    'GET /api/lobby/conversations?open=1', 'GET /api/theme']));
});

async function filled() {
  const plane = externalPlane(external.active);
  await plane.store.start();
  plane.stream.emit({ id: 1, stream: 'room:sample', kind: 'frame', data: { type: 'history', messages: [] } });
  plane.stream.emit({ id: 2, stream: 'lobby', kind: 'notice', data: { project: null, summary: 'Finished' } });
  plane.store.navigate({ stream: 'room:sample', id: 'sample' });
  plane.store.editDraft('room:sample', 'Not sent yet');
  expect(plane.store.getState().conversations['room:sample']).toBeDefined();
  expect(plane.store.getState().notices).toHaveLength(1);
  return plane;
}
const cleared = {
  phase: 'external', rooms: [], conversations: {}, notices: [], drafts: {}, view: null,
};

it('logs out of an external session and keeps nothing of it', async () => {
  const plane = await filled();
  // The server did not hear it: the session is still open, and the page says so by staying.
  plane.post.mockRejectedValueOnce(new TypeError('offline'));
  expect(await plane.store.logout()).toBe(false);
  expect(plane.store.getState().phase).toBe('home');

  expect(await plane.store.logout()).toBe(true);
  expect(plane.post).toHaveBeenLastCalledWith('/api/external/logout', {});
  expect(plane.store.getState()).toMatchObject({ ...cleared, external: { state: 'none', notice: null } });
  expect(plane.stream.close).toHaveBeenCalledOnce();
  expect(plane.listeners.size).toBe(0);
});

it('says that the session ended after a refusal of a request or of the stream', async () => {
  const refused = await filled();
  refused.post.mockRejectedValueOnce(new HttpError(401, null));
  await refused.store.send({ stream: 'room:sample', id: 'sample' });
  expect(refused.store.getState()).toMatchObject({ ...cleared, external: { state: 'none', notice: 'ended' } });
  expect(refused.stream.close).toHaveBeenCalledOnce();

  const dropped = await filled();
  dropped.stream.state('unpaired');
  expect(dropped.store.getState()).toMatchObject({ ...cleared, external: { state: 'none', notice: 'ended' } });
  expect(dropped.listeners.size).toBe(0);
});

it('reports the owner’s own pointer and keys, at most once in a while', async () => {
  vi.useFakeTimers();
  try {
    const plane = externalPlane(external.active);
    await plane.store.start();
    expect([...plane.listeners.keys()]).toEqual(['pointerdown', 'keydown', 'visibilitychange']);
    // A script's event is not trusted.
    plane.act(new Event('pointerdown'));
    expect(plane.touches()).toBe(0);
    // Nothing the page does by itself counts: time, a stream event or the return to the tab.
    plane.stream.emit({ id: 1, stream: 'system', kind: 'rooms', data: null });
    plane.stream.state('lost');
    plane.stream.state('online');
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.touchMs * 3);
    expect(plane.touches()).toBe(0);

    plane.act();
    plane.listeners.get('keydown')!({ isTrusted: true } as Event);
    plane.server.now += EXTERNAL_PAGE.touchMs - 1;
    plane.act();
    expect(plane.touches()).toBe(1);
    plane.server.now += 1;
    plane.listeners.get('keydown')!({ isTrusted: true } as Event);
    expect(plane.touches()).toBe(2);
    plane.store.stop();
    expect(plane.listeners.size).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('flushes only pending trusted actions, and drops them when the session stops', async () => {
  vi.useFakeTimers();
  try {
    const plane = externalPlane(external.active);
    await plane.store.start();
    const visibility = (value: DocumentVisibilityState) => {
      plane.page.visibilityState = value;
      plane.listeners.get('visibilitychange')?.(new Event('visibilitychange'));
    };
    visibility('hidden'); visibility('visible');
    expect(plane.touches()).toBe(0);
    plane.act(); plane.act(); plane.act();
    expect(plane.touches()).toBe(1);
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.touchMs - 1);
    expect(plane.touches()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(plane.touches()).toBe(2);
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.touchMs);
    expect(plane.touches()).toBe(2);
    plane.act();
    visibility('hidden'); visibility('visible');
    expect(plane.touches()).toBe(3);
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.touchMs);
    expect(plane.touches()).toBe(3);
    plane.act();
    plane.store.stop();
    await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.touchMs);
    expect(plane.touches()).toBe(3);
  } finally { vi.useRealTimers(); }
});

it('retries only on the next action after a touch did not arrive and ends on 401', async () => {
  const plane = externalPlane(external.active);
  await plane.store.start();
  plane.post.mockRejectedValueOnce(new TypeError('offline'));
  plane.act();
  await settled();
  plane.post.mockRejectedValueOnce(new HttpError(401, null));
  plane.act();
  await settled();
  expect(plane.post.mock.calls.filter(([path]) => path === '/api/external/touch')).toHaveLength(2);
  expect(plane.store.getState()).toMatchObject({ phase: 'external', external: { notice: 'ended' } });
});

it('drops a pending action on logout and session end', async () => {
  vi.useFakeTimers();
  try {
    for (const end of ['logout', 'session'] as const) {
      const plane = externalPlane(external.active);
      await plane.store.start();
      plane.act(); plane.act();
      if (end === 'logout') await plane.store.logout();
      else plane.stream.state('unpaired' as never);
      await vi.advanceTimersByTimeAsync(EXTERNAL_PAGE.touchMs);
      expect(plane.touches()).toBe(1);
    }
  } finally { vi.useRealTimers(); }
});

it('neither watches the page nor changes pairing on the control listener', async () => {
  for (const session of [{ paired: true }, { plane: 'control', paired: true }, { plane: 'control', paired: false }]) {
    const plane = externalPlane(session);
    await plane.store.start();
    expect(plane.store.getState()).toMatchObject({ phase: session.paired ? 'home' : 'pair', external: null });
    expect(plane.listeners.size).toBe(0);
  }
});

it('persists individual notice reads and starts external sessions from their snapshot', async () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const first = { id: 1, project: null, summary: 'old' };
  let emit!: Parameters<Transport['events']>[2];
  let external = false;
  const transport: Transport = {
    get: async <T,>(path: string) => (path === '/api/session' ? external ? { plane: 'external', state: 'active' } : { paired: true } : path === '/api/notices' ? [first] : { rooms: [] }) as T,
    post: async <T,>() => ({}) as T,
    del: async <T,>() => ({}) as T,
    events: (_streams, _id, onEvent) => { emit = onEvent; return () => {}; },
  };
  const store = createStore(transport, storage);
  await store.start();
  await settled();
  for (const id of [2, 3]) emit({ id, stream: 'lobby', kind: 'notice', data: { project: null, summary: String(id) } });
  expect(store.getState().unreadNotices.map(({ id }) => id)).toEqual([3, 2]);
  store.readNotice(store.getState().unreadNotices[0]);
  expect(store.getState().unreadNotices.map(({ id }) => id)).toEqual([2]);
  store.stop();
  const again = createStore(transport, storage);
  await again.start();
  await settled();
  for (const id of [2, 3]) emit({ id, stream: 'lobby', kind: 'notice', data: { project: null, summary: String(id) } });
  expect(again.getState().unreadNotices.map(({ id }) => id)).toEqual([2]);
  again.stop();
  external = true;
  const saved = values.get('hyper:notices-read');
  const guest = createStore(transport, storage);
  await guest.start();
  await settled();
  emit({ id: 2, stream: 'lobby', kind: 'notice', data: { project: null, summary: '2' } });
  guest.readNotice(guest.getState().unreadNotices[0]);
  expect(values.get('hyper:notices-read')).toBe(saved);
  guest.stop();
});

it('keeps notice reads in memory when storage throws', async () => {
  let emit!: Parameters<Transport['events']>[2];
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true } : path === '/api/notices' ? [{ id: 1, project: null, summary: 'old' }] : { rooms: [] }) as T,
    post: async <T,>() => ({}) as T,
    del: async <T,>() => ({}) as T,
    events: (_streams, _id, onEvent) => { emit = onEvent; return () => {}; },
  }, { getItem: () => { throw Error('unavailable'); }, setItem: () => { throw Error('full'); } });
  await store.start();
  await settled();
  emit({ id: 2, stream: 'lobby', kind: 'notice', data: { project: null, summary: 'new' } });
  store.readNotice(store.getState().unreadNotices[0]);
  expect(store.getState().unreadNotices).toEqual([]);
  store.stop();
});

async function outboxStore() {
  let emit!: Parameters<Transport['events']>[2];
  let connection!: Parameters<Transport['events']>[3];
  let id = 0;
  const rooms = ['first', 'second'].map((id) => ({ id, name: id, state: 'idle', status: '' }));
  const post = vi.fn(async (_path: string, _body: unknown): Promise<unknown> => ({}));
  const photo = { mediaType: 'image/png', data: 'AAAA' };
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true } : { rooms }) as T,
    post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _id, onEvent, onState) => {
      emit = onEvent;
      connection = onState;
      onState('online');
      return () => {};
    },
  }, undefined, { prepare: async () => ({ image: photo }) });
  await store.start();
  const first = { id: 'first', stream: 'room:first' };
  const second = { id: 'second', stream: 'room:second' };
  const frame = (data: ChatFrame, stream = first.stream) => emit({ id: ++id, stream, kind: 'frame', data });
  const send = (text: string, view = first) => {
    store.editDraft(view.stream, text);
    return store.send(view);
  };
  const holdPost = () => {
    let resolve!: (value: unknown) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise((done, failed) => { resolve = done; reject = failed; });
    post.mockImplementationOnce(() => promise);
    return { resolve, reject };
  };
  return { store, first, second, photo, post, send, frame, connection, holdPost };
}

it('serializes messages per conversation while other conversations and Stop can post', async () => {
  const { store, first, second, send, frame, holdPost, post } = await outboxStore();
  frame({ type: 'ready', waiting: true });
  const request = holdPost();
  const one = send('One');
  const two = send('Two');
  expect(store.getState().drafts[first.stream]).toBe('');
  expect(store.getState().outbox[first.stream].map(({ state }) => state)).toEqual(['posting', 'queued']);
  expect(await send('Independent', second)).toBe(true);
  frame({ type: 'start', text: 'One' });
  expect(store.getState().outbox[first.stream].map(({ text }) => text)).toEqual(['Two']);
  expect(await store.postFrame(first, { type: 'interrupt' })).toBe(true);
  expect(post.mock.calls.map(([, body]) => body)).toEqual([
    { type: 'send', text: 'One' }, { type: 'send', text: 'Independent' }, { type: 'interrupt' },
  ]);
  request.resolve({});
  expect(await one).toBe(true);
  expect(await two).toBe(true);
  expect(post.mock.calls.at(-1)).toEqual(['/api/rooms/first/frame', { type: 'send', text: 'Two' }]);
  frame({ type: 'passed', id: 'two', text: 'Two' });
  expect(store.getState().outbox[first.stream]).toBeUndefined();
  expect(store.getState().conversations[first.stream].messages.map(({ text }) => text)).toEqual(['One', 'Two']);
});

it('shows why a message was refused, and not the older status of its conversation', async () => {
  const { store, first, send, holdPost } = await outboxStore();
  const request = holdPost();
  const one = send('First');
  request.reject(new HttpError(409, { state: 'idle', status: 'An earlier turn failed', error: 'Update GUSTA first.' }));
  expect(await one).toBe(false);
  expect(store.getState().messageErrors).toEqual({ [first.stream]: 'Update GUSTA first.' });
  expect(store.getState().rooms.find(({ id }) => id === first.id)?.status).toBe('An earlier turn failed');
});

it('returns a refused message and the unsent tail with photos ahead of newer edits', async () => {
  const { store, first, photo, send, holdPost, post } = await outboxStore();
  await store.addImages(first.stream, [new Blob(['first'])]);
  post.mockResolvedValueOnce({});
  const request = holdPost();
  const one = send('First');
  await store.addImages(first.stream, [new Blob(['second'])]);
  const two = send('Second');
  store.editDraft(first.stream, 'New text');
  request.reject(new HttpError(409, { status: 'Room closed' }));
  expect(await one).toBe(false);
  expect(await two).toBe(false);
  expect(store.getState()).toMatchObject({
    drafts: { [first.stream]: 'First\nSecond\nNew text' },
    attachments: { [first.stream]: [photo, photo] },
    messageErrors: { [first.stream]: 'Room closed' },
    outbox: {},
  });
  expect(post.mock.calls.map(([, body]) => body)).toEqual([
    { type: 'attach', index: 0, ...photo }, { type: 'send', text: 'First', images: 1 },
  ]);
});

it('checks a queued command against the turn that just started', async () => {
  const { store, first, send, frame, holdPost, post } = await outboxStore();
  frame({ type: 'ready', waiting: true });
  const request = holdPost();
  const one = send('Start a turn');
  const command = send('/status');
  const last = send('Later');
  frame({ type: 'start', text: 'Start a turn' });
  request.resolve({});
  expect(await one).toBe(true);
  expect(await command).toBe(false);
  expect(await last).toBe(false);
  expect(post).toHaveBeenCalledOnce();
  expect(store.getState().drafts[first.stream]).toBe('/status\nLater');
  expect(store.getState().messageErrors[first.stream]).toMatch(/command/i);
});

// The answer to a message can come before the frames of its turn, which travel on the event stream.
it('keeps a command until a frame tells what became of the message before it', async () => {
  const { store, first, send, frame, post } = await outboxStore();
  frame({ type: 'ready', waiting: true });
  expect(await send('Start a turn')).toBe(true);
  const text = '/status';
  const refused = send(text);
  await settled();
  // An engine that opened for the first message sends these before the turn starts.
  frame({ type: 'ready', waiting: true });
  frame({ type: 'history', messages: [] });
  await settled();
  expect(post).toHaveBeenCalledOnce();
  expect(store.getState().outbox[first.stream]).toMatchObject([{ text, state: 'queued' }]);
  frame({ type: 'start', text: 'Start a turn' });
  expect(await refused).toBe(false);
  expect(post).toHaveBeenCalledOnce();
  expect(store.getState()).toMatchObject({
    outbox: {}, drafts: { [first.stream]: text },
    messageErrors: { [first.stream]: expect.stringMatching(/cannot wait/) },
  });
});

it('sends a message with photos during a turn, shows them while it waits and returns both when it is taken back', async () => {
  const { store, first, photo, send, frame, post } = await outboxStore();
  const waiting = () => store.getState().conversations[first.stream].waiting;
  frame({ type: 'ready', waiting: true });
  // The frame that starts the turn is still on its way, and the photos do not wait for it here.
  expect(await send('Start a turn')).toBe(true);
  await store.addImages(first.stream, [new Blob(['one']), new Blob(['two'])]);
  expect(await send('Look')).toBe(true);
  expect(post.mock.calls.slice(1).map(([, body]) => body)).toEqual([
    { type: 'attach', index: 0, ...photo }, { type: 'attach', index: 1, ...photo }, { type: 'send', text: 'Look', images: 2 },
  ]);
  frame({ type: 'start', text: 'Start a turn' });
  frame({ type: 'waiting', id: 'w', text: 'Look\n[Image 1] [Image 2]' });
  expect(store.getState()).toMatchObject({ outbox: {}, messageErrors: { [first.stream]: false } });
  expect(waiting()).toEqual([{ id: 'w', text: 'Look', photos: [photo, photo] }]);
  // A command sent now is refused as before.
  expect(await send('/status')).toBe(false);
  expect(store.getState().messageErrors[first.stream]).toMatch(/Commands cannot wait/);

  store.editDraft(first.stream, 'typed since');
  const newer = { mediaType: 'image/png', data: 'AAAA' };
  await store.addImages(first.stream, [new Blob(['newer'])]);
  expect(await store.postFrame(first, { type: 'withdraw', id: 'w' })).toBe(true);
  expect(store.getState().drafts[first.stream]).toBe('typed since');
  frame({ type: 'waiting', id: 'w', withdrawn: true });
  expect(store.getState()).toMatchObject({
    drafts: { [first.stream]: 'Look\ntyped since' }, attachments: { [first.stream]: [photo, photo, newer] },
  });
  expect(waiting()).toEqual([]);
});

it('returns no message that another page took back, that was delivered first or whose withdrawal was refused', async () => {
  const { store, first, send, frame, holdPost } = await outboxStore();
  frame({ type: 'ready', waiting: true });
  frame({ type: 'start', text: 'Work' });
  for (const [index, end] of (['other', 'delivered', 'refused'] as const).entries()) {
    const id = `w${index}`;
    await store.addImages(first.stream, [new Blob(['one'])]);
    expect(await send(end)).toBe(true);
    frame({ type: 'waiting', id, text: `${end}\n[Image 1]` });
    if (end !== 'other') {
      const request = holdPost();
      const pressed = store.postFrame(first, { type: 'withdraw', id });
      if (end === 'refused') request.reject(new HttpError(409, { error: 'The room was closed.' }));
      else frame({ type: 'waiting', id, delivered: true });
      request.resolve({});
      await pressed;
    }
    frame({ type: 'waiting', id, withdrawn: true });
    expect(store.getState()).toMatchObject({ drafts: { [first.stream]: '' }, attachments: { [first.stream]: [] } });
  }
});

it('keeps the photos of a waiting message that moves to another engine', async () => {
  const { store, first, photo, send, frame } = await outboxStore();
  const waiting = () => store.getState().conversations[first.stream].waiting;
  frame({ type: 'ready', waiting: true });
  frame({ type: 'start', text: 'Work' });
  await store.addImages(first.stream, [new Blob(['one'])]);
  await send('Look');
  frame({ type: 'waiting', id: 'w', text: 'Look\n[Image 1]' });
  frame({ type: 'waiting', id: 'w', withdrawn: true });
  frame({ type: 'ready', waiting: true });
  frame({ type: 'waiting', id: 'w', text: 'Look\n[Image 1]' });
  expect(waiting()).toEqual([{ id: 'w', text: 'Look', photos: [photo] }]);
});

it('returns the text and photos of a waiting message that a ready made the server show again', async () => {
  const { store, first, photo, send, frame } = await outboxStore();
  frame({ type: 'ready', waiting: true });
  frame({ type: 'start', text: 'Work' });
  await store.addImages(first.stream, [new Blob(['one'])]);
  await send('Look');
  frame({ type: 'waiting', id: 'w', text: 'Look\n[Image 1]' });
  frame({ type: 'ready', waiting: true });
  frame({ type: 'waiting', id: 'w', text: 'Look\n[Image 1]' });
  expect(await store.postFrame(first, { type: 'withdraw', id: 'w' })).toBe(true);
  frame({ type: 'waiting', id: 'w', withdrawn: true });
  expect(store.getState()).toMatchObject({ drafts: { [first.stream]: 'Look' }, attachments: { [first.stream]: [photo] } });
});

it('takes back no message from an external session that would lose the photos another device sent with it', async () => {
  let id = '';
  const page = await conversing({ external: true, prepare: async () => ({ image: photo }) }, (server) => {
    id = server.add('room:one', [['Q', 'A']]);
  });
  const { server, store, state } = page, key = `room:one/${id}`, view = { stream: 'room:one', id: 'one' };
  await page.open('room:one');
  const say = (frame: ChatFrame) => server.say('room:one', id, frame);
  const withdrawals = () => page.posts.filter(({ body }) => body.type === 'withdraw').map(({ body }) => body.id);
  say({ type: 'ready', waiting: true });
  say({ type: 'start', text: 'Work' });
  // The external stream leaves the count of the photos out.
  say({ type: 'waiting', id: 'theirs', text: '  Theirs\n[Image 1] [Image 2]' });
  expect(await store.postFrame(view, { type: 'withdraw', id: 'theirs' })).toBe(false);
  expect(withdrawals()).toEqual([]);
  expect(state().pressErrors[key]).toEqual({ 'withdraw:theirs': expect.stringMatching(/still waits/) });
  expect(state().pressed[key] ?? []).toEqual([]);
  expect(state().conversations[key].waiting).toHaveLength(1);
  expect(state().drafts[key] ?? '').toBe('');
  expect(page.gets.filter((path) => path.includes('/waiting/'))).toEqual([]);
  // Text alone, and photos this page sent itself, are taken back as before.
  say({ type: 'waiting', id: 'text', text: 'Theirs' });
  expect(await store.postFrame(view, { type: 'withdraw', id: 'text' })).toBe(true);
  await store.addImages(key, [new Blob(['one'])]);
  store.editDraft(key, 'Mine');
  expect(await store.send(view)).toBe(true);
  say({ type: 'waiting', id: 'mine', text: 'Mine\n[Image 1]' });
  expect(await store.postFrame(view, { type: 'withdraw', id: 'mine' })).toBe(true);
  say({ type: 'waiting', id: 'mine', withdrawn: true });
  expect(withdrawals()).toEqual(['text', 'mine']);
  expect(state()).toMatchObject({ drafts: { [key]: 'Mine' }, attachments: { [key]: [photo] } });
});

it.each(['still waits', 'is withdrawn', 'is withdrawn and its turn has ended'])('keeps a message with photos over a lost connection when it %s', async (how) => {
  let id = '';
  const page = await conversing({ prepare: async () => ({ image: photo }) }, (server) => { id = server.add('lobby', [['Q', 'A']]); });
  const { server, store, state } = page, key = `lobby/${id}`;
  await page.open();
  server.say('lobby', id, { type: 'ready', waiting: true });
  server.say('lobby', id, { type: 'start', text: 'Work', speaker: 'claude' });
  await store.addImages('lobby', [new Blob(['one'])]);
  expect(await page.type('Look')).toBe(true);
  server.say('lobby', id, { type: 'waiting', id: 'w', text: 'Look\n[Image 1]' });
  page.hold(isFrame);
  if (how !== 'still waits') void store.postFrame({ stream: 'lobby' }, { type: 'withdraw', id: 'w' });
  await settled();
  server.connect('lost');
  if (how !== 'still waits') server.say('lobby', id, { type: 'waiting', id: 'w', withdrawn: true });
  if (how.endsWith('ended')) server.say('lobby', id, { type: 'answer', text: 'Done' });
  server.connect('online', true);
  await settled();
  if (how === 'still waits') expect(state().conversations[key].waiting).toEqual([{ id: 'w', text: 'Look', photos: [photo] }]);
  else expect(state()).toMatchObject({ drafts: { [key]: 'Look' }, attachments: { [key]: [photo] } });
});

it.each(['lobby', 'room:one'])('reads the photos of a waiting message this page did not send, and returns them when it is taken back: %s', async (stream) => {
  let id = '';
  const view = stream === 'lobby' ? { stream } : { stream, id: 'one' };
  const page = await conversing({}, (server) => {
    id = server.add(stream, [['Q', 'A']]);
    server.say(stream, id, { type: 'ready', waiting: true });
    server.say(stream, id, { type: 'start', text: 'Work', speaker: 'claude' });
    server.say(stream, id, { type: 'waiting', id: 'w', text: 'Look\n[Image 1]', images: 1 });
  });
  const { server, store, state, gets } = page, key = `${stream}/${id}`;
  const path = (waiting: string) => `/api/${stream === 'lobby' ? 'lobby' : 'rooms/one'}/conversations/${id}/waiting/${waiting}`;
  server.waits.set(`${id}/w`, { text: 'Look', photos: [photo] });
  await page.open(stream);
  expect(state().conversations[key].waiting).toEqual([{ id: 'w', text: 'Look', images: 1, photos: [photo] }]);
  // Another device sends one now. Its first read fails.
  server.say(stream, id, { type: 'waiting', id: 'x', text: '[Image 1]', images: 1 });
  await settled();
  expect(state().conversations[key].waiting![1]).toEqual({ id: 'x', text: '[Image 1]', images: 1 });
  const withdrawals = () => page.posts.filter(({ body }) => body.type === 'withdraw').map(({ body }) => body.id);
  // Without its photos it is not taken back, and the page says so.
  expect(await store.postFrame(view, { type: 'withdraw', id: 'x' })).toBe(false);
  expect(withdrawals()).toEqual([]);
  expect(state().pressErrors[key]).toHaveProperty('withdraw:x');
  expect(state().conversations[key].waiting).toHaveLength(2);
  server.waits.set(`${id}/x`, { text: '', photos: [photo, photo] });
  expect(await store.postFrame(view, { type: 'withdraw', id: 'x' })).toBe(true);
  expect(await store.postFrame(view, { type: 'withdraw', id: 'w' })).toBe(true);
  expect(withdrawals()).toEqual(['x', 'w']);
  expect(gets.filter((path) => path.includes('/waiting/'))).toEqual([path('w'), path('x'), path('x'), path('x')]);
  server.say(stream, id, { type: 'waiting', id: 'x', withdrawn: true });
  server.say(stream, id, { type: 'waiting', id: 'w', withdrawn: true });
  expect(state()).toMatchObject({ drafts: { [key]: 'Look' }, attachments: { [key]: [photo, photo, photo] } });
  expect(state().messageErrors[key]).toBeFalsy();
});

it('sends a command that was kept once the engine refused the message before it', async () => {
  const { store, first, send, frame, post } = await outboxStore();
  frame({ type: 'ready', waiting: true });
  void send('/approve');
  await settled();
  const status = send('/status');
  await settled();
  expect(post).toHaveBeenCalledOnce();
  frame({ type: 'notice', text: 'Nothing waits for an approval.' });
  expect(await status).toBe(true);
  expect(post.mock.calls.map(([, body]) => body)).toEqual(['/approve', '/status'].map((text) => ({ type: 'send', text })));
  expect(store.getState().outbox[first.stream]).toMatchObject([{ text: '/status' }]);
});

it('returns a command with its reason when no frame comes in time, and does not keep the next one', async () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const { store, first, send, frame, post } = await outboxStore();
  frame({ type: 'ready', waiting: true });
  expect(await send('Start a turn')).toBe(true);
  const kept = send('/status');
  const behind = send('Later');
  await vi.advanceTimersByTimeAsync(OUTBOX.settleMs - 1);
  expect(store.getState().drafts[first.stream]).toBe('');
  await vi.advanceTimersByTimeAsync(1);
  expect(await Promise.all([kept, behind])).toEqual([false, false]);
  expect(store.getState().drafts[first.stream]).toBe('/status\nLater');
  expect(store.getState().messageErrors[first.stream]).toMatch(/cannot wait/);
  await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
  expect(post).toHaveBeenCalledOnce();
  expect(await send('/status')).toBe(true);
});

it('leaves no command behind whose notice came before the answer', async () => {
  const { store, send, frame, holdPost } = await outboxStore();
  frame({ type: 'ready', waiting: true });
  const request = holdPost();
  const command = send('/approve');
  frame({ type: 'notice', text: 'Nothing waits for an approval.' });
  request.resolve({});
  expect(await command).toBe(true);
  expect(store.getState().outbox).toEqual({});
});

it('does not take a passed message that comes back for a later one with the same text', async () => {
  const { store, first, send, frame, holdPost } = await outboxStore();
  frame({ type: 'ready', waiting: true });
  frame({ type: 'start', text: 'Work' });
  frame({ type: 'passed', id: 'p', text: 'continue' });
  const request = holdPost();
  const second = send('continue');
  frame({ type: 'passed', id: 'p', returned: true });
  frame({ type: 'waiting', id: 'p', text: 'continue' });
  expect(store.getState().outbox[first.stream]).toHaveLength(1);
  request.reject(new HttpError(409, { status: 'Room closed' }));
  expect(await second).toBe(false);
  expect(store.getState().drafts[first.stream]).toBe('continue');
  expect(store.getState().conversations[first.stream].waiting).toEqual([{ id: 'p', text: 'continue' }]);
});

it('returns a message whose photos hang when the connection is lost, and sends the next one', async () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const { store, first, photo, send, connection, holdPost, post } = await outboxStore();
  await store.addImages(first.stream, [new Blob(['photo'])]);
  const upload = holdPost();
  const pending = send('Look');
  connection('lost');
  connection('online');
  await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
  expect(await pending).toBe(false);
  expect(store.getState()).toMatchObject({
    outbox: {}, drafts: { [first.stream]: 'Look' }, attachments: { [first.stream]: [photo] },
  });
  store.removeImage(first.stream, 0);
  expect(await send('Next')).toBe(true);
  upload.resolve({});
  await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
  expect(post.mock.calls.map(([, body]) => body)).toEqual([
    { type: 'attach', index: 0, ...photo }, { type: 'decision', id: '', approve: false }, { type: 'send', text: 'Next' },
  ]);
});

it('keeps an unanswered request while offline and settles it from a replayed frame', async () => {
  const { store, first, send, frame, connection, holdPost, post } = await outboxStore();
  const request = holdPost();
  const pending = send('Before disconnect');
  connection('lost');
  request.reject(new TypeError('Connection lost'));
  await Promise.resolve();
  expect(store.getState().outbox[first.stream]?.[0].state).toBe('unsure');
  connection('online');
  frame({ type: 'start', text: 'Before disconnect' });
  expect(await pending).toBe(true);
  expect(store.getState().outbox[first.stream]).toBeUndefined();
  expect(store.getState().drafts[first.stream]).toBe('');
  expect(post).toHaveBeenCalledOnce();
});

it.each([false, true])('times out an unanswered request after reconnecting and respects later edits: %s', async (edited) => {
  vi.useFakeTimers();
  try {
    const { store, first, send, frame, connection, holdPost, post, photo } = await outboxStore();
    await store.addImages(first.stream, [new Blob(['photo'])]);
    post.mockResolvedValueOnce({});
    const request = holdPost();
    const pending = send('Before disconnect');
    await Promise.resolve();
    connection('lost');
    await vi.advanceTimersByTimeAsync(60000);
    expect(store.getState().outbox[first.stream]?.[0].state).toBe('unsure');
    connection('online');
    await vi.advanceTimersByTimeAsync(9999);
    expect(store.getState().drafts[first.stream]).toBe('');
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBe(false);
    expect(store.getState().drafts[first.stream]).toBe('Before disconnect');
    expect(store.getState().attachments[first.stream]).toEqual([photo]);
    if (edited) store.editDraft(first.stream, 'New edit');
    frame({ type: 'start', text: 'Before disconnect\n[Image 1]' });
    expect(store.getState().drafts[first.stream]).toBe(edited ? 'New edit' : '');
    expect(store.getState().attachments[first.stream]).toEqual(edited ? [photo] : []);
    request.resolve({});
    expect(post).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['before the answer', 'after the answer', 'after another cut'])(
  'settles a returned message that is sent again when its frame arrives %s', async (when) => {
    vi.useFakeTimers();
    try {
      const { store, first, send, frame, connection, holdPost, post } = await outboxStore();
      frame({ type: 'ready', waiting: true });
      const cut = (request: ReturnType<typeof holdPost>) => {
        connection('lost');
        request.reject(new TypeError('Connection lost'));
        connection('online');
      };
      const lost = holdPost();
      const returned = send('continue');
      cut(lost);
      await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
      expect(await returned).toBe(false);
      expect(store.getState().drafts[first.stream]).toBe('continue');

      const request = holdPost();
      const again = store.send(first);
      if (when === 'after the answer') request.resolve({});
      if (when === 'after another cut') cut(request);
      await vi.advanceTimersByTimeAsync(0);
      const state = { 'before the answer': 'posting', 'after the answer': 'taken', 'after another cut': 'unsure' }[when];
      expect(store.getState().outbox[first.stream]).toMatchObject([{ text: 'continue', state }]);
      frame({ type: 'start', text: 'continue' });
      expect(store.getState().outbox[first.stream]).toBeUndefined();
      request.resolve({});
      expect(await again).toBe(true);

      await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
      expect(store.getState()).toMatchObject({
        outbox: {}, drafts: { [first.stream]: '' }, messageErrors: { [first.stream]: false },
      });
      expect(store.getState().conversations[first.stream].messages.map(({ text }) => text)).toEqual(['continue']);
      expect(post).toHaveBeenCalledTimes(2);
      // Nothing holds back the next message.
      expect(await send('Next')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

it.each([false, true])('releases a message its frame confirmed when the connection is lost before the answer, sent again: %s', async (again) => {
  vi.useFakeTimers();
  try {
    const { store, first, send, frame, connection, holdPost, post } = await outboxStore();
    frame({ type: 'ready', waiting: true });
    if (again) {
      holdPost();
      const returned = send('continue');
      connection('lost');
      connection('online');
      await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
      expect(await returned).toBe(false);
    }
    const before = post.mock.calls.length;
    const request = holdPost();
    const confirmed = send('continue');
    const queued = send('Queued');
    frame({ type: 'start', text: 'continue' });
    connection('lost');
    expect(await confirmed).toBe(true);
    // Nothing is posted while the connection is lost.
    expect(post).toHaveBeenCalledTimes(before + 1);
    expect(store.getState().outbox[first.stream]).toMatchObject([{ text: 'Queued', state: 'queued' }]);
    connection('online');
    expect(await queued).toBe(true);
    expect(await send('Next')).toBe(true);
    // The late answer changes nothing.
    request.reject(new TypeError('Connection lost'));
    await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
    expect(store.getState()).toMatchObject({ drafts: { [first.stream]: '' }, messageErrors: { [first.stream]: false } });
    expect(post.mock.calls.slice(before).map(([, body]) => body)).toEqual(
      ['continue', 'Queued', 'Next'].map((text) => ({ type: 'send', text })));
  } finally {
    vi.useRealTimers();
  }
});

it('keeps an oversized draft without posting it', async () => {
  const { store, first, send, post } = await outboxStore();
  const text = 'x'.repeat(24_001);
  expect(await send(text)).toBe(false);
  expect(store.getState().drafts[first.stream]).toBe(text);
  expect(post).not.toHaveBeenCalled();
});

it('drops pending deliveries on unpair and ignores their later HTTP results', async () => {
  const { store, send, holdPost, connection, post } = await outboxStore();
  const request = holdPost();
  const pending = send('Pending');
  const queued = send('Queued');
  connection('unpaired');
  expect(await pending).toBe(false);
  expect(await queued).toBe(false);
  request.resolve({});
  await Promise.resolve();
  expect(store.getState()).toMatchObject({ phase: 'pair', outbox: {}, drafts: {} });
  expect(post).toHaveBeenCalledOnce();
});

// One tab over its reloads: `load` is the page as a client of the given build.
function tab(build: string | undefined, { external, limit = Infinity }: { external?: boolean; limit?: number } = {}) {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (value.length > limit) throw new Error('QuotaExceededError');
      kept.set(key, value);
    },
    removeItem: (key: string) => { kept.delete(key); },
  };
  let reloaded = false;
  const reload = vi.fn(() => { reloaded = true; });
  const session: Record<string, unknown> = external
    ? { plane: 'external', state: 'active', projects: 'all', lobby: true, minutes: 30, build } : { paired: true, build };
  const load = (own: string | null) => {
    const client = createClientBuild({ build: own, storage, reload, reloaded });
    // Without another reload the next page is one the owner opens.
    reloaded = false;
    return conversing({
      external, prepare: async () => ({ image: photo }), client, answers: { '/api/session': () => ({ ...session }) },
    }, (server) => { for (const stream of ['lobby', 'room:one']) server.add(stream, [['Ask', 'Answer']]); });
  };
  return { kept, storage, reload, session, load };
}
const OLD = 'gusta 1.2.0 aaaaaaaaaaaa', NEW = 'gusta 1.2.0 bbbbbbbbbbbb';

it.each([false, true])('loads the page again once when the server came back as another build (external: %s)', async (external) => {
  const { reload, session, load } = tab(OLD, { external });
  const page = await load(OLD);
  await settled();
  page.server.connect('lost');
  page.server.connect('online');
  await settled();
  // The same build: nothing happens.
  expect(reload).not.toHaveBeenCalled();
  // Another build of the same version counts too.
  session.build = NEW;
  page.server.connect('lost');
  page.server.connect('online');
  await settled();
  expect(reload).toHaveBeenCalledTimes(1);
  // The reload brought the earlier client again: not another one for this server.
  const again = await load(OLD);
  await settled();
  again.server.connect('lost');
  again.server.connect('online');
  await settled();
  expect(reload).toHaveBeenCalledTimes(1);
  expect(again.state().phase).toBe('home');
  // A move back is another build than the client that came meanwhile.
  await load(NEW);
  expect(reload).toHaveBeenCalledTimes(1);
  session.build = OLD;
  const back = await load(NEW);
  expect(reload).toHaveBeenCalledTimes(2);
  expect(back.state().phase).toBe('loading');
});

it('compares no build where the client names none, and makes no reload it could not remember', async () => {
  const { reload, load, storage } = tab(NEW);
  const dev = await load(null);
  dev.server.connect('lost');
  dev.server.connect('online');
  await settled();
  expect(dev.gets.filter((path) => path === '/api/session')).toHaveLength(1);
  storage.setItem = () => { throw new Error('full'); };
  expect((await load(OLD)).state().phase).toBe('home');
  expect(reload).not.toHaveBeenCalled();
});

it('has the text being typed, its photos and the view after the reload', async () => {
  const { reload, session, load, kept } = tab(OLD);
  const page = await load(OLD);
  page.store.editDraft('lobby', 'For the lobby');
  await page.open('room:one');
  page.store.editDraft('room:one', 'Half a sent');
  await page.store.addImages('room:one', [new Blob()]);
  session.build = NEW;
  page.server.connect('lost');
  page.server.connect('online');
  await settled();
  expect(reload).toHaveBeenCalledTimes(1);
  // The page can be typed in until the new one comes, and sends nothing that the reload would cut.
  page.store.editDraft('room:one', 'Half a sentence');
  expect(await page.store.send({ stream: 'room:one', id: 'one' })).toBe(false);

  const next = await load(NEW);
  await settled();
  const key = (stream: string) => `${stream}/${next.shown(stream)}`;
  expect(next.state().view).toMatchObject({ stream: 'room:one', id: 'one' });
  expect(next.state().drafts).toEqual({ [key('lobby')]: 'For the lobby', [key('room:one')]: 'Half a sentence' });
  expect(next.state().attachments[key('room:one')]).toEqual([photo]);
  expect(kept.size).toBe(0);
  await next.store.send({ stream: 'room:one', id: 'one' });
  await settled();
  expect(next.posts.filter(({ body }) => ['attach', 'send'].includes(String(body.type))).map(({ body }) => body.text ?? body.data)).toEqual(['AAAA', 'Half a sentence']);
});

it('keeps the handover through a second reload, and drops it when the pairing is over', async () => {
  const { reload, session, load, kept } = tab(OLD);
  const page = await load(OLD);
  page.store.editDraft('lobby', 'Typed');
  session.build = NEW;
  page.server.connect('lost');
  page.server.connect('online');
  await settled();
  session.build = 'gusta 1.3.0 cccccccccccc';
  await load(NEW);
  expect(reload).toHaveBeenCalledTimes(2);
  expect(kept.get('hyper:handover')).toContain('Typed');
  Object.assign(session, { paired: false, build: undefined });
  await load('gusta 1.3.0 cccccccccccc');
  expect(kept.has('hyper:handover')).toBe(false);
});

it.each([
  ['a server from before builds were named', false, undefined], ['an external session', true, NEW], ['both', true, undefined],
])('reloads for %s only when nothing is typed, and writes none of it on the device', async (_, external, build) => {
  const { reload, session, load, kept, storage } = tab(OLD, { external });
  const written: string[] = [];
  const setItem = storage.setItem;
  storage.setItem = (key, value) => { written.push(key); setItem(key, value); };
  const page = await load(OLD);
  await page.open();
  page.store.editDraft('lobby', 'Half a sentence');
  await page.store.addImages('lobby', [new Blob()]);
  session.build = build;
  page.server.connect('lost');
  page.server.connect('online');
  await settled();
  page.store.editDraft('lobby', '');
  await settled();
  expect(reload).not.toHaveBeenCalled();
  expect(page.state().attachments[`lobby/${page.shown()}`]).toEqual([photo]);
  page.store.removeImage('lobby', 0);
  await settled();
  expect(reload).toHaveBeenCalledTimes(1);
  // Nothing can be typed or attached any more: the new page would not have it.
  expect(page.state().phase).toBe('loading');
  await page.store.addImages('lobby', [new Blob()]);
  expect(page.state().attachments[`lobby/${page.shown()}`]).toEqual([]);
  // An external session's device does not even keep that the reload was made.
  expect(written).toEqual(external ? [] : ['hyper:reloaded-for']);
  // The same client came again: no second reload for this server.
  await load(OLD);
  expect(reload).toHaveBeenCalledTimes(1);
  // Its own server came back, and then the other one again: that is another move.
  session.build = OLD;
  await load(OLD);
  expect(kept.size).toBe(0);
  session.build = build;
  await load(OLD);
  expect(reload).toHaveBeenCalledTimes(2);
});

it('takes a build met after the start of a reloaded external page for a new one', async () => {
  vi.useFakeTimers();
  try {
    const { reload, session, load, kept } = tab(OLD, { external: true });
    // The owner loaded the page again where the code is entered. No build is told there.
    reload();
    session.state = 'none';
    const page = await load(OLD);
    expect(page.state().phase).toBe('external');
    // The server came back as another version, and a session is opened on it.
    Object.assign(session, { state: 'active', build: NEW });
    await page.store.enterExternal('12345678');
    expect(reload).toHaveBeenCalledTimes(2);
    expect(page.state().phase).not.toBe('home');
    // The reload brought the same client: it stays, and nothing was kept to know that.
    const again = await load(OLD);
    expect(again.state().phase).toBe('home');
    expect(reload).toHaveBeenCalledTimes(2);
    expect(kept.size).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('takes back what was handed over before it waits for a server that names no build', async () => {
  const { reload, session, load, kept } = tab(OLD);
  const page = await load(OLD);
  page.store.editDraft('lobby', 'Typed');
  session.build = NEW;
  page.server.connect('lost');
  page.server.connect('online');
  await settled();
  expect(reload).toHaveBeenCalledTimes(1);
  // The server went back to an earlier version while the page was loading.
  session.build = undefined;
  const next = await load(NEW);
  await settled();
  expect(next.state().drafts[`lobby/${next.shown()}`]).toBe('Typed');
  expect(kept.has('hyper:handover')).toBe(false);
  expect(reload).toHaveBeenCalledTimes(1);
});

it.each([
  ['an unpaired device', { paired: false }], ['an external page without a session', { plane: 'external', state: 'none' }],
])('takes no missing build for another one on %s', async (_, answer) => {
  const { reload, session, load } = tab(undefined);
  Object.assign(session, answer);
  await load(OLD);
  expect(reload).not.toHaveBeenCalled();
});

it('waits with the reload for a message on its way and for a new conversation', async () => {
  const { reload, session, load } = tab(OLD);
  const page = await load(OLD);
  await page.open();
  session.build = NEW;
  page.hold(isFrame);
  page.server.connect('lost');
  page.server.connect('online');
  void page.type('On its way');
  page.store.editDraft('lobby', 'The next one');
  await settled();
  expect(page.sends()).toHaveLength(1);
  expect(reload).not.toHaveBeenCalled();
  // Nor while the device is offline: the browser would show an error in place of the page.
  page.server.connect('lost');
  page.store.editDraft('lobby', 'The next one, longer');
  await settled();
  expect(reload).not.toHaveBeenCalled();
  page.server.connect('online');
  page.release();
  for (const { settle } of page.held.splice(0)) settle();
  page.server.say('lobby', page.shown(), { type: 'start', text: 'On its way', speaker: 'claude' });
  await settled();
  expect(reload).toHaveBeenCalledTimes(1);

  const other = tab(OLD);
  const lobby = await other.load(OLD);
  await lobby.open();
  other.session.build = NEW;
  lobby.hold(isCreation);
  lobby.server.connect('lost');
  lobby.server.connect('online');
  void lobby.store.newLobbyConversation();
  lobby.store.editDraft('lobby', 'First words');
  await settled();
  expect(other.reload).not.toHaveBeenCalled();
  lobby.release();
  for (const { settle } of lobby.held.splice(0)) settle();
  await settled();
  expect(other.reload).toHaveBeenCalledTimes(1);
  expect(JSON.parse(other.kept.get('hyper:handover')!).drafts).toEqual({ [`lobby/${lobby.shown()}`]: 'First words' });
});

it('stays while the device cannot keep the photos, and reloads once they are gone', async () => {
  const { reload, session, load, kept } = tab(OLD, { limit: 150 });
  const page = await load(OLD);
  await page.open();
  for (let count = 0; count < 4; count++) await page.store.addImages('lobby', [new Blob()]);
  session.build = NEW;
  page.server.connect('lost');
  page.server.connect('online');
  await settled();
  page.store.editDraft('lobby', 'More');
  await settled();
  expect(reload).not.toHaveBeenCalled();
  expect(kept.size).toBe(0);
  for (let count = 0; count < 4; count++) page.store.removeImage('lobby', 0);
  await settled();
  expect(reload).toHaveBeenCalledTimes(1);
});

it('follows a move by its events and after a lost connection', async () => {
  const starting = { state: 'starting', from: '1.2.0', to: '1.3.0', undo: false };
  const owner: Record<string, unknown> = { '/api/move': starting };
  const { store, emit, connection } = await ownerStore(owner);
  expect(store.getState().move).toEqual({ state: 'starting' });
  owner['/api/move'] = { state: 'idle' };
  await emit({ stream: 'system', kind: 'move', data: { state: 'idle' } });
  expect(store.getState().move?.state).toBe('idle');
  // A replayed event does not outlast the server's answer.
  await emit({ stream: 'system', kind: 'move', data: starting });
  expect(store.getState().move?.state).toBe('idle');

  owner['/api/move'] = starting;
  connection('lost');
  connection('connecting');
  connection('online');
  await settled();
  expect(store.getState().move?.state).toBe('starting');
});

const deadline = '2030-01-01T00:00:00.000Z';
const proposal = (conversation: string, number: number, work: YammyProposal['state'] = 'working'): YammyProposal =>
  ({ conversation, number, title: null, state: work });
const yammyNow = (proposals: YammyProposal[], rest: Partial<YammyNow> = {}): YammyNow =>
  ({ conversation: proposals.at(-1)?.conversation ?? '', deadline, step: 'sketching', proposals, ...rest });
const ONE = { stream: 'room:one', id: 'one' };
const STOP_ALL = '/api/rooms/one/yammy/stop';

const startChoices = { hours: 2, level: 'ux', text: '  speed  ' };
const roomTabs = '/api/rooms/one/conversations?open=1';

async function startingRoom(kind: 'sole' | 'middle' | 'used' | 'external' = 'sole') {
  const { stream } = ONE;
  const answers: Record<string, () => unknown> = {};
  let source = '';
  const page = await conversing({ answers, external: kind === 'external', prepare: async () => ({ image: photo }) }, (server) => {
    if (kind === 'middle') server.add(stream, [['Left', 'Answer']]);
    source = server.add(stream, kind === 'used' ? [['Question', 'Answer']] : []);
    if (kind === 'middle') server.add(stream, [['Right', 'Answer']]);
  });
  const { server, store, state } = page;
  await page.open(stream);
  store.showConversation(stream, source);
  await settled();
  const key = stream + '/' + source;
  const original = page.tabs(stream);
  const first = server.add(stream);
  server.change(stream, first, { mark: 'yammy' });
  const record = server.record(stream, first);
  const reply = (replace: boolean, extra: string[] = []) => {
    const order = replace ? original.map((id) => id === source ? first : id) : [...original, first];
    answers[roomTabs] = () => ({ conversations: [...order, ...extra].map((id) => server.record(stream, id)) });
    return { conversation: record, yammy: yammyNow([proposal(first, 1)]), ...(replace && { replaced: source }) };
  };
  return {
    ...page, source, first, key, original, reply,
    async sheet() {
      await store.openYammy(ONE);
      const request = state().yammy[key]?.pending;
      if (request !== undefined) server.say(stream, source, { type: 'setup', request, result: { levels: ['ux'], yammyLevel: 'ux' } });
    },
  };
}

it.each(['button', '/gusta-yammy', '/gusta-yammy speed'])('replaces just the starting tab for %s (WEB-64)', async (start) => {
  const button = start === 'button';
  const page = await startingRoom(button ? 'sole' : 'middle');
  const { store, state, server, source, first, original, key } = page;
  const { stream } = ONE;
  if (button) await page.sheet();
  const seen: string[][] = [];
  const unsubscribe = store.subscribe(() => seen.push(page.tabs(stream)));
  page.hold((method) => method === 'POST');
  const started = button ? store.startYammy(ONE, startChoices, () => true) : page.type(start, stream);
  await settled();
  expect(page.posts.at(-1)?.body).toEqual(button ? { ...startChoices, text: 'speed', replaceEmpty: source }
    : { type: 'send', text: start, conversation: source, replaceEmpty: source });
  const reply = page.reply(true);
  if (start.endsWith('speed')) {
    server.tell(stream, 'conversations', reply.conversation);
    await settled();
    expect(page.tabs(stream)).toContain(first);
  }
  vi.spyOn(server, 'post').mockReturnValueOnce(button ? reply : { yammy: reply.yammy, replaced: source });
  page.release();
  page.held[0]!.settle();
  await started;
  await settled();
  unsubscribe();
  const expected = original.map((id) => id === source ? first : id);
  expect(seen.every((ids) => ids.join() === original.join() || ids.join() === expected.join())).toBe(true);
  expect(page.tabs(stream)).toEqual(expected);
  expect(page.shown(stream)).toBe(first);
  expect(state().places[stream].records[first].mark).toBe('yammy');
  expect(state().drafts[key] || '').toBe('');
  expect(state().outbox).toEqual({});
  expect(page.posts.some(({ body }) => body.open !== undefined)).toBe(false);
});

it.each(['used', 'draft', 'photo', 'external', 'unconfirmed'] as const)('keeps the source for a %s start (WEB-64)', async (kind) => {
  const page = await startingRoom(kind === 'used' || kind === 'external' ? kind : 'sole');
  const { store, server, key, first, source, state } = page;
  const { stream } = ONE;
  if (kind === 'draft') store.editDraft(stream, 'Keep');
  if (kind === 'photo') await store.addImages(stream, [new Blob()]);
  await page.sheet();
  vi.spyOn(server, 'post').mockReturnValueOnce(page.reply(false));
  await store.startYammy(ONE, startChoices, () => true);
  await settled();
  expect(page.posts.at(-1)?.body).toEqual({ ...startChoices, text: 'speed', ...(kind === 'unconfirmed' && { replaceEmpty: source }) });
  expect(page.tabs(stream)).toEqual([source, first]);
  expect(page.shown(stream)).toBe(first);
  if (kind === 'draft') expect(state().drafts).toEqual({ [key]: 'Keep' });
  if (kind === 'photo') expect(state().attachments).toEqual({ [key]: [photo] });
  if (kind === 'used') expect(state().conversations[key].messages.map(({ text }) => text)).toEqual(['Question', 'Answer']);
});

it('sends the command alone and leaves the held draft in the ordinary chat', async () => {
  const page = await startingRoom();
  const { store, server, key, state } = page;
  store.editDraft(ONE.stream, 'Keep');
  store.quoteInDraft(ONE.stream, '/gusta-yammy', true);
  vi.spyOn(server, 'post').mockReturnValueOnce({ yammy: page.reply(false).yammy });
  expect(await store.send(ONE)).toBe(true);
  expect(page.posts.at(-1)?.body).toEqual({ type: 'send', text: '/gusta-yammy', conversation: page.source });
  expect(state().drafts).toEqual({ [key]: 'Keep' });
  expect(page.shown(ONE.stream)).toBe(page.first);
  expect(state().outbox).toEqual({});
});

it('leaves the tab and choices in place when the sheet start fails', async () => {
  const page = await startingRoom();
  await page.sheet();
  page.hold((_, path) => path.endsWith('/yammy'));
  const started = page.store.startYammy(ONE, startChoices, () => true);
  page.held[0]!.settle(new Error('offline'));
  await started;
  expect(page.tabs(ONE.stream)).toEqual([page.source]);
  expect(page.shown(ONE.stream)).toBe(page.source);
  expect(page.state().yammy[page.key]).toMatchObject({ choices: startChoices, error: 'yammyNoAnswer' });
  expect(page.state().outbox).toEqual({});
});

it('keeps a refused command ahead of new input in the same tab (WEB-35)', async () => {
  const page = await startingRoom();
  page.hold(isFrame);
  const sent = page.type('/gusta-yammy', ONE.stream);
  page.store.editDraft(ONE.stream, 'Later');
  page.held[0]!.settle(new HttpError(409, { error: 'Busy' }));
  expect(await sent).toBe(false);
  expect(page.tabs(ONE.stream)).toEqual([page.source]);
  expect(page.shown(ONE.stream)).toBe(page.source);
  expect(page.state().drafts[page.key]).toBe('/gusta-yammy\nLater');
  expect(page.state().outbox).toEqual({});
  expect(page.state().messageErrors[page.key]).toBe('Busy');
});

it('sends a message written during a sheet start only to the new ordinary tab', async () => {
  const page = await startingRoom();
  const { store, server, first } = page;
  await page.sheet();
  page.hold((_, path) => path.endsWith('/yammy'));
  const started = store.startYammy(ONE, startChoices, () => true);
  store.closeYammy(ONE.stream);
  const sent = page.type('Later', ONE.stream);
  expect(page.sends()).toEqual([]);
  const fresh = server.add(ONE.stream);
  vi.spyOn(server, 'post').mockReturnValueOnce(page.reply(true, [fresh]))
    .mockReturnValueOnce(server.record(ONE.stream, fresh));
  page.held[0]!.settle();
  await started;
  expect(await sent).toBe(true);
  expect(page.shown(ONE.stream)).toBe(first);
  expect(page.sends()).toEqual([[fresh, 'Later']]);
});

it('keeps later input in an ordinary chat without leaving the tab selected during the start', async () => {
  const page = await startingRoom('middle');
  const { store, server, state, source, first, original } = page;
  const { stream } = ONE;
  page.hold(isFrame);
  const sent = page.type('/gusta-yammy', stream);
  store.editDraft(stream, 'Later');
  store.showConversation(stream, original[0]);
  const fresh = server.add(stream);
  const reply = page.reply(true, [fresh]);
  vi.spyOn(server, 'post').mockReturnValueOnce({ yammy: reply.yammy, replaced: source })
    .mockReturnValueOnce(server.record(stream, fresh));
  page.release();
  page.held[0]!.settle();
  expect(await sent).toBe(true);
  await settled();
  expect(page.shown(stream)).toBe(original[0]);
  expect(page.tabs(stream)).toEqual([original[0], first, original[2], fresh]);
  expect(state().drafts).toEqual({ [stream + '/' + fresh]: 'Later' });
  expect(state().outbox).toEqual({});
});

it('reads the run of a room with its proposals, and one that works from a server that tells none (WEB-64)', () => {
  const room = (yammy: YammyNow | null) => ({ id: 'one', name: 'One', state: 'working', status: '', yammy }) as Room;
  const older = { conversation: 'a', deadline, step: 'looking' };
  expect(runOf(room(null))).toBeUndefined();
  expect(runOf(room(older))!.proposals).toEqual([proposal('a', 1)]);
  expect(runIn(room(older), 'a')).toBeDefined();
  expect(runOf(room(yammyNow([])))!.proposals).toEqual([]);
  const run = yammyNow([proposal('a', 1, 'waiting'), proposal('b', 2)]);
  expect(runOf(room(run))!.proposals).toEqual(run.proposals);
  expect(runIn(room(run), 'b')?.proposals).toEqual(run.proposals);
  expect(runIn(room(run), 'a')).toBeUndefined();
  expect(runIn(room({ ...run, step: 'next' }), 'b')).toBeUndefined();
});

/** A room with an ordinary conversation and the tab of a run's first proposal, `first`. */
async function yammyRoom() {
  let talk = '', first = '';
  const room = { id: 'one', name: 'One', state: 'working', status: '', yammy: null as YammyNow | null };
  const page = await conversing({ answers: { '/api/rooms': () => [{ ...room }] } }, (server) => {
    talk = server.add('room:one', [['Q', 'A']]);
    first = server.add('room:one');
    server.change('room:one', first, { mark: 'yammy' });
  });
  await page.open('room:one');
  return {
    ...page, talk, first,
    async tell(yammy: YammyNow | null) {
      room.yammy = yammy;
      page.server.tell('lobby', 'rooms', { id: 'one' });
      await settled();
    },
  };
}

it('clears the Stop of a proposal when it ends, also when the next one has begun already', async () => {
  const page = await yammyRoom();
  const { first, store, state } = page;
  await page.tell(yammyNow([proposal(first, 1)]));
  store.showConversation('room:one', first);
  await store.postFrame(ONE, { type: 'stopRun' });
  const pressed = () => state().pressed[`room:one/${first}`];
  await page.tell(yammyNow([proposal(first, 1)], { step: 'showcase' }));
  expect(pressed()).toEqual(['stopRun']);
  await page.tell(yammyNow([proposal(first, 1, 'stopped'), proposal(page.server.add('room:one'), 2)]));
  expect(pressed()).toEqual([]);
});

it('shows Stop all at once, takes it back with a reason and clears it when the run ends', async () => {
  const page = await yammyRoom();
  const { first, store, state } = page;
  const run = yammyNow([proposal(first, 1)]);
  await page.tell(run);
  page.hold((_method, path) => path === STOP_ALL);
  const refused = store.stopYammyRun('one');
  expect(state().yammyStopping).toEqual({ one: true });
  expect(await store.stopYammyRun('one')).toBe(false);
  expect(page.posts.filter(({ path }) => path === STOP_ALL)).toHaveLength(1);
  page.held[0]!.settle(new HttpError(409, { error: 'Not now.' }));
  expect(await refused).toBe(false);
  await settled();
  expect(state()).toMatchObject({ yammyStopping: {}, yammyStopErrors: { one: 'Not now.' } });
  const silent = store.stopYammyRun('one');
  expect(state().yammyStopErrors).toEqual({});
  page.held[1]!.settle(new Error('No network'));
  expect(await silent).toBe(false);
  expect(state().yammyStopErrors).toEqual({ one: true });
  // The reason goes with its run, also when another one has begun already.
  await page.tell({ ...run, deadline: '2030-01-01T01:00:00.000Z' });
  expect(state().yammyStopErrors).toEqual({});
  page.release();
  expect(await store.stopYammyRun('one')).toBe(true);
  await page.tell({ ...run, deadline: '2030-01-01T01:00:00.000Z', step: 'next' });
  expect(state().yammyStopping).toEqual({ one: true });
  await page.tell(null);
  expect(state().yammyStopping).toEqual({});
});

it('lets the press of Stop all go when the connection is lost', async () => {
  const page = await yammyRoom();
  await page.tell(yammyNow([proposal(page.first, 1)]));
  page.hold((_method, path) => path === STOP_ALL);
  const stopped = page.store.stopYammyRun('one');
  page.server.connect('lost');
  expect(page.state().yammyStopping).toEqual({});
  page.held[0]!.settle(new Error('No network'));
  expect(await stopped).toBe(false);
  expect(page.state().yammyStopErrors).toEqual({});
});

it('leaves the owner where they write when the tab of the next proposal opens (WEB-64)', async () => {
  const page = await yammyRoom();
  const { first, server, store, state } = page;
  await page.tell(yammyNow([proposal(first, 1)]));
  store.showConversation('room:one', first);
  store.editDraft('room:one', 'Half a sentence');
  const second = server.add('room:one');
  server.change('room:one', second, { mark: 'yammy' });
  server.tell('room:one', 'conversations', server.record('room:one', second));
  await page.tell(yammyNow([proposal(first, 1, 'waiting'), proposal(second, 2)]));
  expect(page.tabs('room:one')).toEqual([page.talk, first, second]);
  expect(page.shown('room:one')).toBe(first);
  expect(state().drafts).toEqual({ [`room:one/${first}`]: 'Half a sentence' });
});

it('asks for no setup while a run works, and closes that empty sheet when the run ends', async () => {
  const page = await yammyRoom();
  const { first, store, state } = page;
  const setups = () => page.posts.filter(({ body }) => body.type === 'setup');
  const run = yammyNow([proposal(first, 1)]);
  await page.tell(run);
  await store.openYammy(ONE);
  const key = `room:one/${page.shown('room:one')}`;
  await page.tell({ ...run, step: 'next' });
  expect(state().yammy).toEqual({ [key]: {} });
  expect(setups()).toEqual([]);
  await page.tell(null);
  expect(state().yammy).toEqual({});
  // A sheet that asked for its setup stays.
  await store.openYammy(ONE);
  await page.tell(run);
  await page.tell(null);
  expect(setups()).toHaveLength(1);
  expect(state().yammy[key]?.pending).toBeDefined();
});

// Rooms of omakase projects in the given states, with each sent language held until the test answers it.
async function omakaseRooms(states: Record<string, OmakaseState>, session: object = { paired: true, language: 'en' }) {
  const roomOf = ([id, work]: [string, OmakaseState]) => ({
    id, name: id, state: 'working', status: '', omakase: { ...omakaseFixture.rooms.discussing, state: work, step: work === 'discussing' ? 'waiting' : work },
  });
  const now = { states, session };
  const sent: { room: string; body: unknown; answer: () => Promise<unknown>; fail: (error: unknown) => Promise<unknown> }[] = [];
  let connect!: Parameters<Transport['events']>[3];
  let emit!: Parameters<Transport['events']>[2];
  const store = createStore({
    get: async <T,>(path: string) => {
      if (path === '/api/session') return now.session as T;
      if (path === '/api/rooms') return [...Object.entries(now.states).map(roomOf), { id: 'plain', name: 'plain', state: 'idle', status: '' }] as T;
      return [] as T;
    },
    post: (<T,>(path: string, body: unknown) => {
      const room = /^\/api\/rooms\/([^/]+)\/omakase\/language$/.exec(path)?.[1];
      if (!room) return Promise.resolve({} as T);
      return new Promise<T>((resolve, reject) => {
        sent.push({
          room, body,
          answer: () => { resolve({ changed: true } as T); return settled(); },
          fail: (error) => { reject(error); return settled(); },
        });
      });
    }) as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => { emit = onEvent; connect = onState; onState('online'); return () => {}; },
  });
  await store.start();
  await settled();
  return {
    store, now, sent, connect: (state: Parameters<typeof connect>[0]) => connect(state),
    list: () => sent.map(({ room, body }) => [room, (body as { language: string }).language]),
    async move(next: Record<string, OmakaseState>) {
      now.states = next;
      emit({ id: 1, stream: 'lobby', kind: 'rooms', data: null });
      await settled();
    },
  };
}

it('tells a changed language to omakase work outside its chat, and never at the start, on opening or unchanged', async () => {
  const page = await omakaseRooms({
    talk: 'discussing', plan: 'planning', build: 'building', check: 'checking', publish: 'publishing', rest: 'resting',
    ask: 'asking', took: 'taken', gone: 'away',
  });
  page.store.navigate({ stream: 'room:talk', id: 'talk' });
  await settled();
  page.store.navigate(null);
  page.store.setLanguage('en');
  expect(page.list()).toEqual([]);
  page.store.setLanguage('ko');
  expect(page.list()).toEqual(['talk', 'plan', 'build', 'check', 'publish', 'rest'].map((room) => [room, 'ko']));
});

it('sends one language at a time to a room, and then only the latest choice', async () => {
  const page = await omakaseRooms({ talk: 'resting' });
  for (const lang of ['ko', 'en', 'ko', 'en'] as const) page.store.setLanguage(lang);
  expect(page.list()).toEqual([['talk', 'ko']]);
  await page.sent[0]!.answer();
  expect(page.list()).toEqual([['talk', 'ko'], ['talk', 'en']]);
  await page.sent[1]!.answer();
  expect(page.sent).toHaveLength(2);
});

it('keeps the language of the device when omakase work was not told, and sends the next choice', async () => {
  const page = await omakaseRooms({ talk: 'building' });
  page.store.setLanguage('ko');
  await page.sent[0]!.fail(new TypeError('Failed to fetch'));
  expect(page.store.getState()).toMatchObject({ lang: 'ko', phase: 'home', connection: 'online' });
  expect(page.sent).toHaveLength(1);
  page.store.setLanguage('en');
  await page.sent[1]!.fail(new HttpError(424, { reason: 'failed' }));
  expect(page.store.getState()).toMatchObject({ lang: 'en', phase: 'home' });
  page.store.setLanguage('ko');
  expect(page.list().at(-1)).toEqual(['talk', 'ko']);
});

it('sends no choice of an offline time or from before it after reconnecting', async () => {
  const page = await omakaseRooms({ talk: 'building' });
  page.store.setLanguage('ko');
  page.store.setLanguage('en');
  page.connect('lost');
  page.store.setLanguage('ko');
  page.connect('online');
  await page.sent[0]!.fail(new TypeError('Failed to fetch'));
  await settled();
  expect(page.sent).toHaveLength(1);
  expect(page.store.getState().lang).toBe('ko');
});

it('drops a waiting choice once the work has ended or the session has', async () => {
  const ended = await omakaseRooms({ talk: 'publishing' });
  ended.store.setLanguage('ko');
  ended.store.setLanguage('en');
  await ended.move({ talk: 'asking' });
  await ended.sent[0]!.answer();
  expect(ended.sent).toHaveLength(1);

  const left = await omakaseRooms({ talk: 'building' });
  left.store.setLanguage('ko');
  left.store.setLanguage('en');
  await left.sent[0]!.fail(new HttpError(401, null));
  expect(left.store.getState().phase).toBe('pair');
  expect(left.sent).toHaveLength(1);
});

it.each([
  ['an external session', { plane: 'external', state: 'active', minutes: 30, lobby: true, projects: 'all', language: 'en' }],
  ['the dev instance', { paired: true, instance: 'dev', language: 'en' }],
])('tells omakase work no language from %s', async (_name, session) => {
  const page = await omakaseRooms({ talk: 'building' }, session);
  expect(page.store.getState().phase).toBe('home');
  page.store.setLanguage('ko');
  await settled();
  expect(page.store.getState().lang).toBe('ko');
  expect(page.sent).toEqual([]);
});

it('lights the dot of an omakase room only for answers to the owner', async () => {
  const omakase = { ...omakaseFixture.rooms.discussing, conversation: conversationId(1) };
  const { store, event } = await chattedRooms(twoRooms().map((room): Room => ({ ...room, omakase: omakase as Room['omakase'] })));
  const told = (room: string, id: number, result: number, mark: 'yammy' | null = null) => event('conversations', room,
    { id: conversationId(id), title: 'Hello', state: 'idle', status: '', open: true, at: chatAt(4), result, mark });
  told('first', 1, 5);
  told('first', 2, 6, 'yammy');
  expect(store.getState().unread.first).toBe(false);
  told('first', 3, 7);
  expect(store.getState().unread).toEqual({ first: true, second: false });
  const notice = (id: number, omakase?: true) => ({ id, stream: 'lobby', kind: 'notice', data: { project: { id: 'second', name: 'Second' }, summary: String(id), omakase } }) as ServerEvent;
  const { store: noticed, emit } = await noticedRooms();
  emit(notice(8, true));
  expect(noticed.getState()).toMatchObject({ unread: { second: false }, unreadNotices: [{ summary: '8' }] });
  emit(notice(9));
  expect(noticed.getState().unread.second).toBe(true);
});

async function noticedRooms() {
  let emit!: Parameters<Transport['events']>[2];
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true } : path === '/api/rooms' ? twoRooms() : []) as T,
    post: async <T,>() => ({}) as T,
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _id, onEvent, onState) => { emit = onEvent; onState('online'); return () => {}; },
  });
  await store.start();
  await settled();
  return { store, emit };
}
