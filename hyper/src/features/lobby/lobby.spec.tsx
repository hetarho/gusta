import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { HttpError, lobbyStream, type Connection, type HyperEvent, type Transport } from '../../api/transport';
import { createStore, type View } from '../../app/store';
import type { ChatFrame } from '../../chat/reduce';
import { conversationServer } from '../../api/conversations.fake';

const ROUTE = '/api/lobby/conversation';
const ROOM_ROUTE = '/api/rooms/sample/conversation';
const ROOM = { stream: 'room:sample', id: 'sample' };

async function mount({ language = 'en', instance, external, server }: {
  language?: string; instance?: string; external?: boolean;
  /** Keeps several conversations per place. Without it the server has one. */
  server?: ReturnType<typeof conversationServer>;
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  let connection!: (state: Connection) => void;
  let deliver!: (event: HyperEvent) => void;
  const room = { id: 'sample', name: 'Sample project', state: 'idle', status: '' };
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/api/session') return external
      ? { plane: 'external', state: 'active', projects: 'all', lobby: true, minutes: 30, language }
      : { paired: true, language, instance };
    if (path === '/api/rooms') return [{ ...room }];
    if (path === '/api/notices') return [];
    if (path === '/api/owner/screens') return { screens: [{ id: 'own', title: 'Own screen', definition: {} }] };
    const answer = server?.get(path);
    if (answer !== undefined) return answer;
    throw new HttpError(404, null);
  });
  const post = vi.fn(async (path: string, body: unknown): Promise<unknown> => server?.post(path, body as Record<string, unknown>) ?? null);
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => {
      deliver = onEvent;
      connection = onState;
      if (server) server.listen(onEvent, onState);
      else onState('online');
      return () => {};
    },
  });
  const initialHistory = window.history.state;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} />));

  const header = () => host.querySelector('.conversation-heading')!;
  const menu = () => host.querySelector<HTMLButtonElement>('.conversation-heading button[aria-label="Room menu"]');
  const row = () => [...document.body.querySelectorAll<HTMLButtonElement>('.menu-row')]
    .find((element) => element.querySelector('.menu-name')!.textContent === 'New conversation');
  /** The control for a new conversation: the button of the lobby's header, or the row of a room's menu. */
  const button = () => row()
    ?? host.querySelector<HTMLButtonElement>('.conversation-heading button[aria-label="New conversation"]');
  const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
  const press = (target: HTMLElement) => act(async () => target.click());
  let id = 0;
  return {
    host, store, post, header, button, dialog, press,
    /** Opens the menu of a room, where its control is. The lobby has none. */
    reveal: async () => { if (menu() && !row()) await press(menu()!); },
    /** What a screen reader reads after the button's name. */
    description: () => document.getElementById(button()!.getAttribute('aria-describedby') ?? '')?.textContent,
    open: (view: View = { stream: lobbyStream }) => act(async () => store.navigate(view)),
    frame: (data: ChatFrame, stream: string = lobbyStream) => act(async () => deliver({ id: ++id, stream, kind: 'frame', data })),
    roomState: (state: string) => act(async () => {
      room.state = state;
      deliver({ id: ++id, stream: lobbyStream, kind: 'rooms', data: null });
    }),
    connect: (state: Connection) => act(async () => connection(state)),
    posted: (route = ROUTE) => post.mock.calls.filter(([path]) => path === route),
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
      window.history.replaceState(initialHistory, '');
    },
  };
}

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.unstubAllGlobals();
});

async function open(options: Parameters<typeof mount>[0] = {}) {
  app = await mount(options);
  await app.open();
  return app;
}

it('has the button at the end of the lobby header in every state and none in accounts, settings and owner screens', async () => {
  await open();
  const inPlace = () => {
    const buttons = app!.header().querySelectorAll('button');
    expect(buttons[buttons.length - 1]).toBe(app!.button());
    expect(app!.button()!.classList.contains('ml-auto')).toBe(true);
  };
  inPlace();
  await app!.frame({ type: 'start', text: 'work' });
  inPlace();
  await app!.connect('lost');
  inPlace();

  for (const view of [{ stream: 'accounts', screen: 'accounts' as const }, { stream: 'settings', screen: 'settings' as const },
    { stream: 'screen:own', screen: 'owner' as const, screenId: 'own' }]) {
    await app!.open(view);
    expect(app!.header()).not.toBeNull();
    expect(app!.host.querySelector('[aria-label="New conversation"]')).toBeNull();
  }
  expect(app!.header().querySelector('h1')!.textContent).toBe('Own screen');
});

const shown = () => [...app!.host.querySelectorAll('.message-list article')].map((message) => message.textContent);

it.each([
  ['the lobby', { stream: lobbyStream } as View, ROUTE],
  ['a room', ROOM as View, ROOM_ROUTE],
  ['a room in an external session', ROOM as View, ROOM_ROUTE],
])('opens no sheet and shows the empty conversation of %s before the server answers', async (name, view, route) => {
  const server = conversationServer([lobbyStream, ROOM.stream]);
  server.add(view.stream, [['Earlier', 'Answer']]);
  await open({ external: name.endsWith('session'), server });
  await app!.open(view);
  app!.post.mockImplementation((path) => path === route ? new Promise(() => {}) : Promise.resolve(null));
  expect(shown()).toHaveLength(2);
  await app!.reveal();
  await app!.press(app!.button()!);
  expect(app!.dialog()).toBeNull();
  expect(shown()).toEqual([]);
  expect(app!.posted(route)).toEqual([[route, {}]]);
});

it('brings the earlier conversation back with the reason when the server refuses', async () => {
  const server = conversationServer([lobbyStream]);
  const earlier = server.add(lobbyStream, [['Earlier', 'Answer']]);
  await open({ server });
  const reason = 'The hyper orchestrator is stopping.';
  let refuse!: () => void;
  app!.post.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = () => reject(new HttpError(409, { error: reason })); }));
  await app!.press(app!.button()!);
  await act(async () => server.say(lobbyStream, earlier, { type: 'notice', text: 'Arrived meanwhile' }));
  expect(shown()).toEqual([]);
  await act(async () => refuse());
  expect(shown()).toHaveLength(3);
  expect(app!.dialog()).toBeNull();
  const error = () => app!.host.querySelector('.tab-error');
  expect(error()!.querySelector('[role="alert"]')!.textContent).toBe(reason);
  await app!.press(error()!.querySelector('button')!);
  expect(error()).toBeNull();
  await app!.press(app!.button()!);
  expect(app!.posted()).toHaveLength(2);
});

it.each([
  ['the lobby', { stream: lobbyStream } as View, ROUTE],
  ['a room', ROOM as View, ROOM_ROUTE],
])('starts one in %s while another conversation works and goes back to the empty one', async (_name, view, route) => {
  const server = conversationServer([lobbyStream, ROOM.stream]);
  const busy = server.add(view.stream);
  server.say(view.stream, busy, { type: 'start', text: 'Work', speaker: 'claude' });
  await open({ server });
  await app!.open(view);
  await app!.roomState('locked');
  await app!.reveal();
  expect(app!.button()!.hasAttribute('aria-disabled')).toBe(false);
  await app!.press(app!.button()!);
  expect(shown()).toEqual([]);
  expect(app!.posted(route)).toHaveLength(1);
  await act(async () => app!.store.showConversation(view.stream, busy));
  expect(shown()).toEqual(['Work']);
  await app!.reveal();
  await app!.press(app!.button()!);
  expect(shown()).toEqual([]);
  expect(app!.host.querySelectorAll('[role="tab"]')).toHaveLength(2);
  expect(app!.posted(route)).toHaveLength(1);
  expect(app!.post).toHaveBeenCalledOnce();
});

it.each([
  ['offline', {}, 'Connection lost'],
  ['on the dev instance', { instance: 'dev' }, 'to view only'],
])('starts nothing %s and tells the reason', async (name, options, reason) => {
  await open(options);
  for (const view of [{ stream: lobbyStream }, ROOM]) {
    await app!.open(view);
    if (name === 'offline') await app!.connect('lost');
    await app!.reveal();
    expect(app!.button()!.getAttribute('aria-disabled')).toBe('true');
    expect(app!.button()!.disabled).toBe(false);
    expect(app!.description()).toContain(reason);
    await app!.press(app!.button()!);
  }
  // A press on a dimmed row leaves the room's menu open and opens nothing else.
  expect(app!.dialog()!.getAttribute('aria-label')).toBe('Room menu');
  expect(app!.post).not.toHaveBeenCalled();
});

it('draws the icon at the input box’s icon and pressing sizes', async () => {
  await open();
  const icon = app!.button()!.querySelector('svg')!;
  expect(icon.getAttribute('aria-hidden')).toBe('true');
  expect(icon.classList.contains('icon')).toBe(true);
  expect(app!.button()!.classList.contains('tool')).toBe(true);
  const theme = readFileSync('src/theme.css', 'utf8');
  expect(theme).toMatch(/^ *\.tool \{ @apply [^;]*size-\(--size-target\)/m);
  expect(theme).toMatch(/^ *\.icon \{ @apply size-\(--size-icon\)/m);
});

it('shows the Chat view of a room from its other views, also when the room was opened at a report', async () => {
  const server = conversationServer([lobbyStream, ROOM.stream]);
  server.add(ROOM.stream, [['Earlier', 'Answer']]);
  await open({ server });
  const tab = (name: string) => [...app!.host.querySelectorAll<HTMLButtonElement>('.room-tabs button')]
    .find((element) => element.textContent === name)!;
  await app!.open({ ...ROOM, report: 'a-report' });
  expect(tab('Progress').getAttribute('aria-pressed')).toBe('true');
  for (const from of ['Progress', 'Previews', 'Progress']) {
    await app!.press(tab(from));
    expect(app!.host.querySelector('[role="tablist"]')).toBeNull();
    await app!.reveal();
    await app!.press(app!.button()!);
    expect(tab('Chat').getAttribute('aria-pressed')).toBe('true');
    expect(app!.host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toBe('New conversation');
  }
  expect(app!.posted(ROOM_ROUTE)).toHaveLength(1);
});
