// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createStore, orderRooms } from './store';
import type { ChatFrame } from '../chat/reduce';
import { HttpError, type Room, type Transport } from '../api/transport';

it('prioritizes questions, active work and unread results in order', () => {
  const rooms = [
    { id: 'idle', state: 'idle' }, { id: 'unread', state: 'idle' },
    { id: 'locked', state: 'locked' }, { id: 'question', state: 'question' },
  ].map((room) => ({ ...room, name: room.id, status: '' })) as Room[];
  expect(orderRooms(rooms, { unread: true }).map(({ id }) => id)).toEqual(['question', 'locked', 'unread', 'idle']);
  expect(rooms[0].id).toBe('idle');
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
  expect(store.getState()).toMatchObject({ latestNotice: 'Finished', unread: { sample: true } });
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
