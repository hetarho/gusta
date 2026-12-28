import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { conversationId, conversationServer } from '../../api/conversations.fake';
import { HttpError, lobbyStream, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';
import { pressTab } from '../../test/harness';
import { browserPush, type PushPermission, type PushPort, type PushScope } from './push';

const rooms = [
  { id: 'sample', name: 'Sample project', state: 'idle', status: '' },
  { id: 'other', name: 'Other project', state: 'idle', status: '' },
];
const settings = { stream: 'settings', screen: 'settings' } as const;
const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/device', keys: { p256dh: 'key', auth: 'secret' } };

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
  vi.restoreAllMocks();
});

function fakeBrowser(permission: PushPermission = 'default', answer: PushPermission = 'granted') {
  const state = { permission, subscribed: false, open: undefined as Parameters<PushPort['onOpenRoom']>[0] | undefined,
    place: undefined as Parameters<PushPort['onOpenPlace']>[0] | undefined };
  const port = {
    permission: () => state.permission,
    requestPermission: vi.fn(async () => (state.permission = answer)),
    current: vi.fn(async () => state.subscribed ? subscription : null),
    subscribe: vi.fn(async (_key: string) => { state.subscribed = true; return subscription; }),
    unsubscribe: vi.fn(async () => { state.subscribed = false; }),
    onOpenRoom: (open: Parameters<PushPort['onOpenRoom']>[0]) => { state.open = open; return () => { state.open = undefined; }; },
    onOpenPlace: (open: Parameters<PushPort['onOpenPlace']>[0]) => { state.place = open; return () => { state.place = undefined; }; },
  } satisfies PushPort;
  return { port, state };
}

async function mount({ push, session = { paired: true, language: 'en' }, on = false, talks }: {
  push?: PushPort; session?: Record<string, unknown>; on?: boolean; talks?: ReturnType<typeof conversationServer>;
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const server = { on, refuses: null as HttpError | null };
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/api/session') return session;
    if (path === '/api/rooms') return rooms;
    if (path === '/api/notices') return [];
    if (path === '/api/push') return { publicKey: 'server-key', on: server.on };
    const found = talks?.get(path);
    if (found !== undefined) return found;
    throw new HttpError(404, null);
  });
  const post = vi.fn(async (path: string, _body: unknown): Promise<unknown> => {
    if (path !== '/api/push') return talks?.post(path, _body as Record<string, unknown>) ?? {};
    if (server.refuses) throw server.refuses;
    server.on = true;
    return undefined;
  });
  const del = vi.fn(async (_path: string): Promise<unknown> => {
    if (server.refuses) throw server.refuses;
    server.on = false;
    return undefined;
  });
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'], del: del as Transport['del'],
    events: (_streams, _after, _onEvent, onState) => { onState('online'); return () => {}; },
  }, undefined, { push });
  const initialHistory = window.history.state;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} />));
  // A test that mounts more than once leaves none of them on the page.
  const earlier = close;
  close = async () => {
    await earlier?.();
    await act(async () => root.unmount());
    host.remove();
    window.history.replaceState(initialHistory, '', '/');
    vi.unstubAllGlobals();
  };
  const section = () => host.querySelector<HTMLElement>('[aria-label="Notifications"], [aria-label="기기 알림"]');
  const control = () => {
    const buttons = section()!.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    return buttons[0];
  };
  return {
    host, store, server, get, post, del, section, control,
    press: () => act(async () => control().click()),
    open: () => act(async () => store.navigate(settings)),
    saved: () => post.mock.calls.filter(([path]) => path === '/api/push').map(([, body]) => body),
    heading: () => host.querySelector('.conversation-heading h1')?.textContent,
  };
}

it('asks the permission only on the press and turns this device on', async () => {
  const { port } = fakeBrowser();
  const app = await mount({ push: port });
  await app.open();
  expect(app.control().textContent).toBe('Turn on');
  expect(app.section()!.textContent).toContain('Off for this device.');
  expect(port.requestPermission).not.toHaveBeenCalled();
  expect(port.subscribe).not.toHaveBeenCalled();

  await app.press();
  expect(port.requestPermission).toHaveBeenCalledTimes(1);
  expect(port.subscribe).toHaveBeenCalledWith('server-key');
  expect(app.saved()).toEqual([{ subscription, language: 'en' }]);
  expect(app.section()!.textContent).toContain('On for this device.');
  expect(app.control().textContent).toBe('Turn off');
});

it('stays off when the permission is not given', async () => {
  const { port } = fakeBrowser('default', 'default');
  const app = await mount({ push: port });
  await app.open();
  await app.press();
  expect(port.subscribe).not.toHaveBeenCalled();
  expect(app.saved()).toEqual([]);
  expect(app.control().textContent).toBe('Turn on');
});

it('turns off in the browser and on the server', async () => {
  const { port, state } = fakeBrowser('granted');
  state.subscribed = true;
  const app = await mount({ push: port, on: true });
  await app.open();
  await app.press();
  expect(app.del).toHaveBeenCalledWith('/api/push');
  expect(port.unsubscribe).toHaveBeenCalled();
  expect(app.section()!.textContent).toContain('Off for this device.');
});

it('shows what the server has after a failed request and says so', async () => {
  const { port, state } = fakeBrowser('granted');
  state.subscribed = true;
  const app = await mount({ push: port, on: true });
  await app.open();
  app.server.refuses = new HttpError(500, null);
  await app.press();
  expect(app.section()!.textContent).toContain('On for this device.');
  expect(app.section()!.querySelector('[role="alert"]')!.textContent).toBe('Could not change notifications.');
  expect(port.unsubscribe).not.toHaveBeenCalled();
});

it('gives up the browser subscription when the server refuses it, with the server’s reason', async () => {
  const { port } = fakeBrowser();
  const app = await mount({ push: port });
  await app.open();
  app.server.refuses = new HttpError(400, { error: 'This browser\'s notification service is not supported.' });
  await app.press();
  expect(app.section()!.textContent).toContain('Off for this device.');
  expect(app.section()!.querySelector('[role="alert"]')!.textContent).toBe('This browser\'s notification service is not supported.');
  expect(port.unsubscribe).toHaveBeenCalled();
});

it.each([
  ['without HTTPS', 'Notifications need HTTPS.'],
  ['without browser support', 'This browser cannot show notifications from a server.'],
  ['with permission blocked', 'Allow them in the browser’s settings for this site'],
  ['on dev', 'dev sends no notifications.'],
])('is disabled %s, with the reason', async (situation, reason) => {
  const { port } = fakeBrowser(situation === 'with permission blocked' ? 'denied' : 'default');
  if (situation === 'without HTTPS') vi.stubGlobal('isSecureContext', false);
  const app = await mount({
    push: situation === 'without browser support' ? undefined : port,
    session: { paired: true, language: 'en', instance: situation === 'on dev' ? 'dev' : 'prod' },
  });
  await app.open();
  expect(app.control().disabled).toBe(true);
  expect(app.section()!.textContent).toContain(reason);
  await app.press();
  expect(port.requestPermission).not.toHaveBeenCalled();
  if (situation === 'on dev') expect(app.get).not.toHaveBeenCalledWith('/api/push');
});

it('sends the subscription again with the new language of a device that is on', async () => {
  const { port, state } = fakeBrowser('granted');
  state.subscribed = true;
  const app = await mount({ push: port, on: true });
  await app.open();
  await act(async () => app.store.setLanguage('ko'));
  expect(app.saved()).toEqual([{ subscription, language: 'ko' }]);
  expect(port.subscribe).not.toHaveBeenCalled();
});

it('sends nothing at a new language while the server has the device off', async () => {
  const { port, state } = fakeBrowser('granted');
  state.subscribed = true;
  const app = await mount({ push: port });
  await act(async () => app.store.setLanguage('ko'));
  expect(app.saved()).toEqual([]);
});

it('registers no worker and shows no section on the external page', async () => {
  const register = vi.fn();
  const push = browserPush({
    Notification: { permission: 'default', requestPermission: vi.fn() },
    PushManager: {},
    navigator: { serviceWorker: {
      register, getRegistration: async () => undefined, addEventListener: () => {}, removeEventListener: () => {},
    } as unknown as ServiceWorkerContainer },
  });
  const app = await mount({
    push, session: { plane: 'external', state: 'active', language: 'en', projects: 'all', lobby: false, minutes: 30 },
  });
  await app.open();
  expect(app.host.querySelector('[aria-label="Language"]')).not.toBeNull();
  expect(app.section()).toBeNull();
  await act(async () => app.store.setLanguage('ko'));
  expect(register).not.toHaveBeenCalled();
});

it('opens the room of the address once and takes it out of the address', async () => {
  window.history.replaceState(null, '', '/?room=other');
  const app = await mount();
  expect(window.location.search).toBe('');
  expect(app.heading()).toBe('Other project');
});

it('opens Settings, where the external access section is, for the place of the address or of a pressed notification', async () => {
  window.history.replaceState(null, '', '/?open=external');
  const first = await mount();
  expect(window.location.search).toBe('');
  expect(first.store.getState().view?.screen).toBe('settings');
  expect(first.host.querySelector('section[aria-label="External access"]')).not.toBeNull();
  // Opened by hand afterwards, Settings starts at its first tab again.
  await act(async () => first.store.navigate(null));
  await vi.waitFor(() => expect(first.host.querySelector('[role="tablist"]')).toBeNull());
  await first.open();
  expect(first.host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toBe('Screen');

  window.history.replaceState(null, '', '/?open=accounts');
  const unknown = await mount();
  expect(window.location.search).toBe('');
  expect(unknown.store.getState().view).toBeNull();

  const { port, state } = fakeBrowser('granted');
  const open = await mount({ push: port });
  await act(async () => state.place!('external'));
  expect(open.store.getState().view?.screen).toBe('settings');
});

it('shows the external access section at every press and keeps it in view while the content above still loads', async () => {
  const observed = new Set<() => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private changed: () => void) {}
    observe() { observed.add(this.changed); }
    disconnect() { observed.delete(this.changed); }
  });
  // How far below the top of the screen the section is drawn.
  let below = 300;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { top: this.getAttribute('aria-label') === 'External access' ? below : 0 } as DOMRect;
  });
  const { port, state } = fakeBrowser('granted');
  const app = await mount({ push: port });
  await act(async () => state.place!('external'));
  const scroll = app.host.querySelector<HTMLElement>('section[aria-label="External access"]')!.closest<HTMLElement>('.chat-scroll')!;
  expect(scroll.scrollTop).toBe(300);

  // A list above arrives and pushes the section down.
  below = 120;
  await act(async () => { for (const changed of observed) changed(); });
  expect(scroll.scrollTop).toBe(420);

  // The owner scrolls away: the screen is theirs from there.
  await act(async () => { scroll.dispatchEvent(new Event('wheel')); });
  expect(observed.size).toBe(0);
  scroll.scrollTop = 0;

  // Settings is already in front: the next press shows the section again.
  below = 420;
  await act(async () => state.place!('external'));
  expect(scroll.scrollTop).toBe(420);
  expect(observed.size).toBe(1);

  // Also from another tab.
  await pressTab(app.host, 'Screen');
  expect(app.host.querySelector('section[aria-label="External access"]')).toBeNull();
  await act(async () => state.place!('external'));
  expect(app.host.querySelector('section[aria-label="External access"]')).not.toBeNull();
});

it('opens home when the room of the address is no longer there', async () => {
  window.history.replaceState(null, '', '/?room=gone');
  const app = await mount();
  expect(window.location.search).toBe('');
  expect(app.store.getState().view).toBeNull();
  expect(app.host.querySelector('.room-index')).not.toBeNull();
});

it('opens the room a pressed notification names in an open client, or home', async () => {
  const { port, state } = fakeBrowser('granted');
  const app = await mount({ push: port });
  await app.open();
  await act(async () => state.open!('sample'));
  expect(app.store.getState().view?.stream).toBe('room:sample');
  await act(async () => state.open!('other'));
  expect(app.store.getState().view?.stream).toBe('room:other');
  await act(async () => state.open!('gone'));
  expect(app.store.getState().view).toBeNull();
});

it('opens the conversation a pressed notification names, in a new client and in an open one', async () => {
  const stream = 'room:sample';
  const talks = conversationServer([lobbyStream, stream]);
  const tab = talks.add(stream, [['Tab', 'Done']]);
  const [closed, other] = ['Closed', 'Other'].map((name) => talks.add(stream, [[name, 'Done']], false));
  window.history.replaceState(null, '', `/?room=sample&conversation=${closed}`);
  const { port, state } = fakeBrowser('granted');
  const app = await mount({ push: port, talks });
  const shown = () => app.store.getState().places[stream]?.shown;
  expect(window.location.search).toBe('');
  expect(app.store.getState().view?.stream).toBe(stream);
  expect(shown()).toBe(closed);
  // The room is in front already, at another view: it turns to the chat of the conversation.
  const view = (name: string) => [...app.host.querySelectorAll<HTMLButtonElement>('.room-tabs button')]
    .find((button) => button.textContent === name)!;
  await act(async () => view('Sketch').click());
  await act(async () => state.open!('sample', other));
  expect(shown()).toBe(other);
  expect(view('Chat').getAttribute('aria-pressed')).toBe('true');
  await act(async () => state.open!('sample', tab));
  expect(shown()).toBe(tab);
  await act(async () => state.open!('sample', conversationId(99)));
  expect(shown()).toBe(tab);
  expect(app.store.getState().tabErrors).toEqual({});
});

it('registers the worker and subscribes only when asked to', async () => {
  const old = { unsubscribe: vi.fn(async () => true) };
  const pushManager = {
    getSubscription: vi.fn(async () => old),
    subscribe: vi.fn(async (_options: unknown) => ({ toJSON: () => subscription })),
  };
  const events = new EventTarget();
  const workers = Object.assign(events, {
    register: vi.fn(async () => ({})),
    ready: Promise.resolve({ pushManager }),
    getRegistration: vi.fn(async () => undefined),
  });
  const scope: PushScope = {
    Notification: { permission: 'default', requestPermission: vi.fn(async () => 'granted' as const) },
    PushManager: {},
    navigator: { serviceWorker: workers as unknown as ServiceWorkerContainer },
  };
  const push = browserPush(scope)!;
  expect(await push.current()).toBeNull();
  expect(workers.register).not.toHaveBeenCalled();
  expect(await push.subscribe('server-key')).toEqual(subscription);
  expect(workers.register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
  expect(old.unsubscribe).toHaveBeenCalled();
  expect(pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: 'server-key' });

  const open = vi.fn();
  const stop = push.onOpenRoom(open);
  events.dispatchEvent(new MessageEvent('message', { data: { room: 'sample' } }));
  stop();
  events.dispatchEvent(new MessageEvent('message', { data: { room: 'other' } }));
  expect(open.mock.calls).toEqual([['sample']]);

  const place = vi.fn();
  const stopPlace = push.onOpenPlace(place);
  for (const data of [{ open: 'external' }, { open: 'accounts' }, { room: 'sample' }, null]) events.dispatchEvent(new MessageEvent('message', { data }));
  stopPlace();
  events.dispatchEvent(new MessageEvent('message', { data: { open: 'external' } }));
  expect(place.mock.calls).toEqual([['external']]);
  expect(open.mock.calls).toEqual([['sample']]);
  expect(browserPush({ navigator: {} })).toBeUndefined();
});
