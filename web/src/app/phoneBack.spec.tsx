import { act, StrictMode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { HttpError, lobbyStream, type Transport } from '../api/transport';
import { Sheet } from '../features/accounts/Sheet';
import type { PushPort } from '../features/push/push';
import { mount, project, roomView } from '../test/harness';
import { browserWatcher, watchBack } from './phoneBack';
import { createStore } from './store';

const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36';

/** A `CloseWatcher` that hears one close. `back` is a press of the phone's key, which only a living one hears. */
function closeWatchers() {
  const made: Fake[] = [];
  class Fake {
    onclose: ((event: Event) => void) | null = null;
    spent = false;
    constructor() { made.push(this); }
    destroy() { this.spent = true; }
  }
  vi.stubGlobal('CloseWatcher', Fake);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ANDROID);
  const living = () => made.filter((watcher) => !watcher.spent).length;
  const back = () => act(async () => {
    expect(living()).toBe(1);
    const watcher = made.find((other) => !other.spent)!;
    watcher.spent = true;
    // A request that the page may not cancel tells nothing but `close`.
    watcher.onclose?.(new Event('close', { cancelable: false }));
  });
  return { living, back };
}

let app: Awaited<ReturnType<typeof mount>> | undefined;
let cleanup: (() => Promise<void>) | undefined;
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(async () => {
  await cleanup?.();
  await app?.unmount();
  app = cleanup = undefined;
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const press = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());
const button = (name: string) => [...document.querySelectorAll('button')]
  .find((entry) => entry.getAttribute('aria-label') === name || entry.textContent?.includes(name));
const enterRoom = () => press(button(project.name));
/** One finger from the left edge to the right. */
async function swipeFromEdge() {
  const view = document.querySelector('.conversation')!;
  for (const [type, clientX, buttons] of [['pointerdown', 8, 1], ['pointermove', 80, 1], ['pointermove', 160, 1], ['pointerup', 160, 0]] as const) {
    await act(async () => {
      view.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, button: 0, buttons, clientX, clientY: 400 }));
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
  }
}

/** The client with a notification port, for the presses that open a room or a place while the page lives. */
async function client(url = '/') {
  // A view that slid out leaves the page at once.
  MotionGlobalConfig.skipAnimations = true;
  window.history.replaceState(null, '', url);
  const pressed: { room?: (room: string) => void; place?: (place: 'external') => void } = {};
  const push = {
    permission: () => 'default' as const, requestPermission: async () => 'default' as const,
    current: async () => null, subscribe: async () => { throw new Error('unused'); }, unsubscribe: async () => {},
    onOpenRoom: (open) => { pressed.room = open; return () => {}; },
    onOpenPlace: (open) => { pressed.place = open; return () => {}; },
  } satisfies PushPort;
  const get = async (path: string): Promise<unknown> => {
    if (path === '/api/session') return { paired: true, language: 'en' };
    if (path === '/api/rooms') return [{ ...project, state: 'idle', status: '' }];
    if (path === '/api/notices') return [];
    throw new HttpError(404, null);
  };
  const store = createStore({
    get: get as Transport['get'], post: (async () => ({})) as Transport['post'], del: (async () => ({})) as Transport['del'],
    events: (_streams, _after, _onEvent, onState) => { onState('online'); return () => {}; },
  }, undefined, { push });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<StrictMode><App store={store} /></StrictMode>));
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return {
    host, store,
    openRoom: () => act(async () => pressed.room!('sample')),
    openPlace: () => act(async () => pressed.place!('external')),
  };
}

it('goes home with one press after a chain of screens, without a step through the history', async () => {
  const phone = closeWatchers();
  const { store, openRoom, openPlace } = await client();
  expect(phone.living()).toBe(0);
  const traversals = [vi.spyOn(window.history, 'back'), vi.spyOn(window.history, 'go')];
  await press(button('Lobby'));
  expect(store.getState().view?.stream).toBe(lobbyStream);
  await openRoom();
  // What a framed page adds to the history is not counted.
  window.history.pushState(window.history.state, '');
  window.history.pushState(window.history.state, '');
  await openPlace();
  expect(store.getState().view?.stream).toBe('settings');

  await phone.back();
  expect(store.getState().view).toBeNull();
  expect(phone.living()).toBe(0);
  for (const traversal of traversals) expect(traversal).not.toHaveBeenCalled();
});

it.each(['the address it was opened at', 'the open page'])(
  'goes home from a room that a notification opened by %s, before any press', async (way) => {
    const phone = closeWatchers();
    const { store, openRoom } = await client(way === 'the open page' ? '/' : '/?room=sample');
    if (way === 'the open page') await openRoom();
    expect(store.getState().view?.id).toBe('sample');
    await phone.back();
    expect(store.getState().view).toBeNull();
    expect(phone.living()).toBe(0);
  });

it('keeps a watcher only away from the uncovered room list, however it is reached', async () => {
  const phone = closeWatchers();
  const { store } = await client();
  for (const leave of [
    () => press(button('Back to rooms')),
    () => act(async () => store.navigate(null)),
  ]) {
    await enterRoom();
    expect(phone.living()).toBe(1);
    await leave();
    expect(phone.living()).toBe(0);
  }
});

it('closes one sheet for each press, then leaves the screen', async () => {
  const phone = closeWatchers();
  const leave = vi.fn();
  let shown = true;
  let busy = true;
  function Layers() {
    const [open, setOpen] = useState(['first', 'second']);
    const close = (name: string) => setOpen((all) => all.filter((other) => other !== name));
    return (
      <>
        {/* The first one ignores a tap outside, and the second one refuses to close while it is busy. */}
        {open.includes('first') && <Sheet title="first" close={() => close('first')}><p>Words</p></Sheet>}
        {open.includes('second') && (
          <Sheet title="second" dismissable close={() => { if (!busy) close('second'); }}><p>Words</p></Sheet>
        )}
      </>
    );
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root: Root = createRoot(host);
  const watched = watchBack(browserWatcher()!, { shown: () => shown, leave: () => { shown = false; leave(); watched.sync(); } });
  cleanup = async () => {
    watched.stop();
    await act(async () => root.unmount());
    host.remove();
  };
  await act(async () => root.render(<StrictMode><Layers /></StrictMode>));
  const sheets = () => [...document.querySelectorAll('[role="dialog"]')]
    .filter((dialog) => !dialog.closest('[inert]')).map((dialog) => dialog.getAttribute('aria-label'));

  await phone.back();
  expect(sheets()).toEqual(['first', 'second']);
  busy = false;
  await phone.back();
  expect(sheets()).toEqual(['first']);
  await phone.back();
  expect(sheets()).toEqual([]);
  expect(leave).not.toHaveBeenCalled();
  await phone.back();
  expect(leave).toHaveBeenCalledOnce();
  expect(phone.living()).toBe(0);
});

it('closes the notice panel alone and marks what closing it marks', async () => {
  const phone = closeWatchers();
  const notice = {
    id: 1, stream: 'lobby', kind: 'notice', at: '2026-01-05T01:00:00.000Z', data: { project, kind: 'done', summary: 'Summary' },
  };
  app = await mount({
    storage: { getItem: () => JSON.stringify({ before: 0, read: [] }), setItem: () => {} },
    answers: { '/api/notices': [notice] },
  });
  await app.open({ stream: lobbyStream });
  await press(document.querySelector('.notice-line'));
  const panel = () => document.querySelector('.notice-backdrop:not([inert])');
  expect(panel()).not.toBeNull();
  expect(app.store.getState().unreadNotices).toHaveLength(1);

  await phone.back();
  expect(panel()).toBeNull();
  expect(app.store.getState().view?.stream).toBe(lobbyStream);
  expect(app.store.getState().unreadNotices).toHaveLength(0);
  await phone.back();
  expect(app.store.getState().view).toBeNull();
});

it('leaves desktop browsers and those without a close watcher to the history', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ANDROID);
  expect(browserWatcher()).toBeUndefined();
  vi.stubGlobal('CloseWatcher', class {});
  expect(browserWatcher()).toBeDefined();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0 Safari/537.36');
  expect(browserWatcher()).toBeUndefined();
});

it('keeps one history step above home where there is no close watcher', async () => {
  const { store, openRoom, openPlace } = await client();
  const step = () => act(async () => {
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    window.history.back();
    await popped;
  });
  await enterRoom();
  const { length } = window.history;
  await openPlace();
  await openRoom();
  await act(async () => store.editDraft(roomView.stream, 'Keep this draft'));
  await openPlace();
  expect(window.history.length).toBe(length);

  await step();
  expect(store.getState().view).toBeNull();
  expect(store.getState().drafts[roomView.stream]).toBe('Keep this draft');
  await enterRoom();
  expect(window.history.length).toBe(length);
  await press(button('Back to rooms'));
  expect(store.getState().view).toBeNull();
  await enterRoom();
  expect(window.history.length).toBe(length);
  await openPlace();
  await swipeFromEdge();
  expect(store.getState().view).toBeNull();
});
