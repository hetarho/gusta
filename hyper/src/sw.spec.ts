// @vitest-environment node
// The worker is a plain script: it runs here on injected worker globals.
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

type Client = { visibilityState: string; focus: () => Promise<unknown>; postMessage: (data: unknown) => void };
const client = (visibilityState: string) => ({ visibilityState, focus: vi.fn(async () => {}), postMessage: vi.fn() });

function worker(clients: Client[] = []) {
  const listeners: Record<string, (event: unknown) => void> = {};
  const scope = {
    addEventListener: (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; },
    skipWaiting: vi.fn(),
    clients: { matchAll: vi.fn(async () => clients), openWindow: vi.fn(async () => {}) },
    registration: { showNotification: vi.fn(async () => {}) },
  };
  new Function('self', source)(scope);
  async function dispatch(type: string, event: Record<string, unknown> = {}) {
    let work: Promise<unknown> | undefined;
    listeners[type]({ ...event, waitUntil: (promise: Promise<unknown>) => { work = promise; } });
    await work;
  }
  return {
    scope, listeners,
    push: (payload: unknown) => dispatch('push', { data: { json: () => payload } }),
    async press(room: string, conversation?: string) {
      const notification = { data: { room, conversation }, close: vi.fn() };
      await dispatch('notificationclick', { notification });
      return notification;
    },
  };
}

const payload = { title: 'Sample project', body: 'Asks you a question', room: 'sample' };

it('handles notifications only', () => {
  expect(Object.keys(worker().listeners).sort()).toEqual(['install', 'notificationclick', 'push']);
  expect(source).not.toMatch(/\bcaches\b/);
});

it('shows one notification per room', async () => {
  const { scope, push } = worker([client('hidden')]);
  await push(payload);
  expect(scope.registration.showNotification).toHaveBeenCalledWith('Sample project', {
    body: 'Asks you a question', tag: 'sample', renotify: true, icon: '/icon-192.png', data: { room: 'sample' },
  });
});

it('shows none while a client window is in the foreground', async () => {
  const { scope, push } = worker([client('hidden'), client('visible')]);
  await push(payload);
  expect(scope.clients.matchAll).toHaveBeenCalledWith({ type: 'window', includeUncontrolled: true });
  expect(scope.registration.showNotification).not.toHaveBeenCalled();
});

it('focuses an open client on a press and tells it the room', async () => {
  const open = client('hidden');
  const { scope, press } = worker([open, client('hidden')]);
  const notification = await press('sample');
  expect(notification.close).toHaveBeenCalled();
  expect(open.postMessage).toHaveBeenCalledWith({ room: 'sample' });
  expect(open.focus).toHaveBeenCalled();
  expect(scope.clients.openWindow).not.toHaveBeenCalled();
});

it('opens a new client at the room when none is open', async () => {
  const { scope, press } = worker();
  await press('a room');
  expect(scope.clients.openWindow).toHaveBeenCalledWith('/?room=a%20room');
});

it('keeps two notifications for two conversations of one room', async () => {
  const { scope, push } = worker();
  await push({ ...payload, conversation: 'first' });
  await push({ ...payload, conversation: 'second' });
  expect(scope.registration.showNotification.mock.calls.map((call) => (call as unknown[])[1])).toMatchObject([
    { tag: 'first', data: { room: 'sample', conversation: 'first' } },
    { tag: 'second', data: { room: 'sample', conversation: 'second' } },
  ]);
});

it('tells an open client the conversation of a pressed notification', async () => {
  const open = client('hidden');
  await worker([open]).press('sample', 'first');
  expect(open.postMessage).toHaveBeenCalledWith({ room: 'sample', conversation: 'first' });
  expect(open.focus).toHaveBeenCalled();
});

it('opens a new client at the conversation when none is open', async () => {
  const { scope, press } = worker();
  await press('sample', 'a talk');
  expect(scope.clients.openWindow).toHaveBeenCalledWith('/?room=sample&conversation=a%20talk');
});
