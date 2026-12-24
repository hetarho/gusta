// @vitest-environment node
import { expect, it, onTestFinished, vi } from 'vitest';
import { createStore, EXTERNAL_PAGE, orderRooms, ownerView, shownConversation } from './store';
import type { ChatFrame } from '../chat/reduce';
import { HttpError, type Room, type Transport } from '../api/transport';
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
  // Until the stream empties it, the empty conversation lies over the real one.
  expect(shownConversation(store.getState(), 'room:one')!.messages).toEqual([]);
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

// A room with an earlier conversation, and posts that answer when the test says so.
async function startingAnew() {
  let emit!: Parameters<Transport['events']>[2];
  let connection!: Parameters<Transport['events']>[3];
  const answers: { path: string; body: unknown; resolve: () => void; reject: (error: Error) => void }[] = [];
  const post = vi.fn((path: string, body: unknown) => new Promise((resolve, reject) => {
    answers.push({ path, body, resolve: () => resolve({}), reject });
  }));
  let now = 0;
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: true }
      : path === '/api/rooms' ? [{ id: 'one', name: 'One', state: 'idle', status: '' }] : []) as T,
    post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _id, onEvent, onState) => { emit = onEvent; connection = onState; onState('online'); return () => {}; },
  }, undefined, { clock: () => now });
  await store.start();
  const view = { id: 'one', stream: 'room:one' };
  let id = 0;
  const frame = (data: ChatFrame) => emit({ id: ++id, stream: view.stream, kind: 'frame', data });
  frame({ type: 'history', messages: [{ who: 'user', text: 'Earlier' }] });
  return {
    store, view, frame, post, answers, connection: (state: Parameters<typeof connection>[0]) => connection(state),
    advance: (ms: number) => { now += ms; },
    send(text: string) {
      store.editDraft(view.stream, text);
      return store.send(view);
    },
    shown: () => shownConversation(store.getState(), view.stream)!.messages.map(({ text }) => text),
    posted: () => answers.map(({ path, body }) => (body as { text?: string }).text ?? path.split('/').at(-1)),
  };
}

it('shows a new conversation before the server answers and sends into it only after the confirmation', async () => {
  const { store, frame, answers, posted, shown, send, view } = await startingAnew();
  const started = store.newRoomConversation('one');
  expect(shown()).toEqual([]);
  expect(await store.newRoomConversation('one')).toBe(false);
  const sent = send('First');
  await settled();
  expect(posted()).toEqual(['conversation']);
  // What arrives meanwhile goes into the earlier conversation, and nothing of it settles the waiting message.
  frame({ type: 'notice', text: 'Arrived meanwhile' });
  expect(shown()).toEqual([]);
  expect(store.getState().outbox[view.stream]).toHaveLength(2);

  answers[0]!.resolve();
  expect(await started).toBe(true);
  await settled();
  expect(posted()).toEqual(['conversation', 'First']);
  answers[1]!.resolve();
  expect(await sent).toBe(true);
  // The ready of the new conversation can come after the message was taken: the message stays until its echo.
  frame({ type: 'ready' });
  expect(store.getState().outbox[view.stream]).toHaveLength(1);
  frame({ type: 'history', messages: [] });
  expect(store.getState().fresh).toEqual({});
  expect(store.getState().outbox[view.stream]).toHaveLength(1);
  frame({ type: 'start', text: 'First' });
  expect(shown()).toEqual(['First']);
  expect(store.getState().outbox).toEqual({});
});

it.each([
  ['the server refuses', new HttpError(409, { error: 'The room is working.' }), 'The room is working.'],
  ['nothing says in time that the server started it', new Error('offline'), true],
])('brings the earlier conversation back and returns the message when %s', async (_name, error, reason) => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const { store, frame, answers, posted, shown, send, view, advance } = await startingAnew();
  const started = store.newRoomConversation('one');
  const sent = send('Into the new one');
  store.editDraft(view.stream, 'typed since');
  frame({ type: 'notice', text: 'Arrived meanwhile' });
  answers[0]!.reject(error);
  if (!(error instanceof HttpError)) {
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState()).toMatchObject({ conversationErrors: {}, outbox: { [view.stream]: [{ state: 'unsure' }, { state: 'queued' }] } });
    advance(OUTBOX.settleMs);
    await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
  }
  expect(await started).toBe(false);
  expect(await sent).toBe(false);
  expect(shown()).toEqual(['Earlier', 'Arrived meanwhile']);
  expect(posted()).toEqual(['conversation']);
  expect(store.getState()).toMatchObject({
    fresh: {}, outbox: {}, conversationErrors: { [view.stream]: reason }, messageErrors: { [view.stream]: false },
    drafts: { [view.stream]: 'Into the new one\ntyped since' },
  });
  store.dismissConversationError(view.stream);
  expect(store.getState().conversationErrors).toEqual({});
});

it('takes the empty history as the confirmation when the answer is lost', async () => {
  const { store, frame, answers, posted, send } = await startingAnew();
  const started = store.newRoomConversation('one');
  void send('First');
  frame({ type: 'ready' });
  frame({ type: 'history', messages: [] });
  answers[0]!.reject(new Error('cut off'));
  expect(await started).toBe(true);
  await settled();
  expect(posted()).toEqual(['conversation', 'First']);
  expect(store.getState().conversationErrors).toEqual({});
});

it.each(['fails', 'never ends'])('lets the empty history decide after a reconnection when the request of a new conversation %s', async (request) => {
  const { store, frame, answers, posted, shown, send, connection } = await startingAnew();
  const started = store.newRoomConversation('one');
  const sent = send('First');
  connection('lost');
  if (request === 'fails') answers[0]!.reject(new TypeError('Load failed'));
  await settled();
  expect(store.getState().conversationErrors).toEqual({});
  connection('online');
  await settled();
  expect(posted()).toEqual(['conversation']);
  frame({ type: 'ready' });
  frame({ type: 'history', messages: [] });
  expect(await started).toBe(true);
  await settled();
  expect(posted()).toEqual(['conversation', 'First']);
  answers[1]!.resolve();
  expect(await sent).toBe(true);
  frame({ type: 'start', text: 'First' });
  expect(shown()).toEqual(['First']);
  expect(store.getState()).toMatchObject({ outbox: {}, fresh: {}, conversationErrors: {} });
  // Neither the late answer nor an earlier start stands in the way of another one.
  answers[0]!.resolve();
  void store.newRoomConversation('one');
  await settled();
  expect(posted()).toEqual(['conversation', 'First', 'conversation']);
});

it('counts a new conversation as started when its empty history came before the connection was lost', async () => {
  const { store, frame, posted, send, connection } = await startingAnew();
  const started = store.newRoomConversation('one');
  void send('First');
  frame({ type: 'history', messages: [] });
  connection('lost');
  expect(await started).toBe(true);
  expect(posted()).toEqual(['conversation']);
  connection('online');
  await settled();
  expect(posted()).toEqual(['conversation', 'First']);
});

it('takes the reason back when an unconfirmed new conversation turns out to have started', async () => {
  vi.useFakeTimers();
  onTestFinished(() => { vi.useRealTimers(); });
  const { store, frame, shown, view, connection, advance } = await startingAnew();
  void store.newRoomConversation('one');
  connection('lost');
  connection('online');
  advance(OUTBOX.settleMs);
  await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
  expect(shown()).toEqual(['Earlier']);
  expect(store.getState().conversationErrors).toEqual({ [view.stream]: true });
  frame({ type: 'history', messages: [] });
  expect(shown()).toEqual([]);
  expect(store.getState().conversationErrors).toEqual({});
});

it('keeps a new conversation behind the messages sent before it, and takes it back with one that fails', async () => {
  const { store, frame, answers, posted, shown, send, view } = await startingAnew();
  const first = send('Earlier one');
  await settled();
  const started = store.newRoomConversation('one');
  // An empty history while the request still waits is not the answer to it.
  frame({ type: 'history', messages: [] });
  expect(store.getState().fresh[view.stream]).toBeDefined();
  expect(posted()).toEqual(['Earlier one']);
  answers[0]!.reject(new HttpError(409, { error: 'Not now.' }));
  expect([await first, await started]).toEqual([false, false]);
  expect(posted()).toEqual(['Earlier one']);
  expect(shown()).toEqual([]);
  expect(store.getState()).toMatchObject({
    fresh: {}, conversationErrors: { [view.stream]: 'Not now.' }, drafts: { [view.stream]: 'Earlier one' },
  });
});

it('keeps a Yammy message marked after a lost answer, then lets it leave the input box alone and reopens its sheet', async () => {
  vi.useFakeTimers();
  try {
    const { store, frame, answers, view, advance } = await startingAnew();
    const openSheet = () => {
      void store.openYammy(view);
      const { request } = answers.at(-1)!.body as { request: number };
      answers.at(-1)!.resolve();
      frame({ type: 'setup', request, result: { levels: ['ux'], yammyLevel: 'ux' } });
    };
    const choices = { hours: 2, level: 'ux', text: 'speed' };
    openSheet();
    void store.startYammy(view, choices);
    expect(store.getState().yammy).toEqual({});
    answers.at(-1)!.reject(new Error('cut off'));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().outbox[view.stream]).toMatchObject([{ state: 'unsure', origin: 'yammy' }]);
    advance(OUTBOX.settleMs);
    await vi.advanceTimersByTimeAsync(OUTBOX.settleMs);
    expect(store.getState()).toMatchObject({
      outbox: {}, drafts: { [view.stream]: '' }, yammy: { [view.stream]: { choices } },
    });
    // The echo that comes late says that the run was taken after all.
    frame({ type: 'start', text: '/gusta-yammy 2h level:ux\nspeed' });
    expect(store.getState().yammy).toEqual({});
    expect(store.getState().drafts[view.stream]).toBe('');
  } finally { vi.useRealTimers(); }
});

const external = {
  none: { plane: 'external', state: 'none', language: 'en' },
  waiting: {
    plane: 'external', state: 'waiting', confirm: '482913', minutes: 30, lobby: false,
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
  expect(new Set(plane.calls)).toEqual(new Set(['GET /api/session', 'GET /api/rooms', 'GET /api/notices']));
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
  phase: 'external', rooms: [], conversations: {}, notices: [], latestNotice: '', drafts: {}, view: null,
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
it.each(['command', 'photo'])('keeps a %s until a frame tells what became of the message before it', async (kind) => {
  const { store, first, photo, send, frame, post } = await outboxStore();
  frame({ type: 'ready', waiting: true });
  expect(await send('Start a turn')).toBe(true);
  if (kind === 'photo') await store.addImages(first.stream, [new Blob(['photo'])]);
  const text = kind === 'photo' ? 'Look' : '/status';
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
    outbox: {}, drafts: { [first.stream]: text }, attachments: { [first.stream]: kind === 'photo' ? [photo] : [] },
    messageErrors: { [first.stream]: expect.stringMatching(/cannot wait/) },
  });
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

it('keeps a Yammy run behind a message whose turn has not shown, then reopens its sheet with the choices', async () => {
  const { store, frame, answers, posted, send, view } = await startingAnew();
  frame({ type: 'ready', waiting: true });
  void store.openYammy(view);
  const { request } = answers[0]!.body as { request: number };
  answers[0]!.resolve();
  frame({ type: 'setup', request, result: { levels: ['ux'], yammyLevel: 'ux' } });
  const sent = send('Start a turn');
  await settled();
  answers.at(-1)!.resolve();
  expect(await sent).toBe(true);
  const before = posted().length;
  const choices = { hours: 2, level: 'ux', text: 'speed' };
  const run = store.startYammy(view, choices);
  await settled();
  expect(posted()).toHaveLength(before);
  frame({ type: 'start', text: 'Start a turn' });
  await run;
  expect(posted()).toHaveLength(before);
  expect(store.getState()).toMatchObject({
    outbox: {}, drafts: { [view.stream]: '' }, yammy: { [view.stream]: { choices, error: { text: expect.stringMatching(/working/) } } },
  });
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
