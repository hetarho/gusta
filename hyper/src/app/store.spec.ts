// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createStore, orderRooms } from './store';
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
