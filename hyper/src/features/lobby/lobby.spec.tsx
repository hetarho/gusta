import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { HttpError, lobbyStream, type Connection, type HyperEvent, type Transport } from '../../api/transport';
import { createStore, type View } from '../../app/store';
import type { ChatFrame } from '../../chat/reduce';
import { conversationServer } from '../../test/conversations';

const ROUTE = '/api/lobby/conversation';
const BUSY = 'The lobby is answering a message. Start a new conversation when it is done.';
const QUESTION = 'The new conversation starts empty. Memory and procedures stay, and the earlier conversation is not deleted.';
const ROOM_ROUTE = '/api/rooms/sample/conversation';
const ROOM_BUSY = 'The room is working. Start a new conversation when it is done.';
const ROOM_QUESTION = 'The new conversation starts empty. The earlier conversation is not deleted.';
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
  const button = () => host.querySelector<HTMLButtonElement>('.conversation-heading button[aria-label="New conversation"]');
  const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
  const answers = () => [...(dialog()?.querySelectorAll('button') ?? [])];
  const press = (target: HTMLElement) => act(async () => target.click());
  let id = 0;
  return {
    host, store, post, header, button, dialog, press,
    buttons: () => answers().map((element) => element.textContent),
    answer: (name: string) => answers().find((element) => element.textContent === name)!,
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

it('asks in a sheet of the page and posts nothing on cancel or dismissal', async () => {
  const confirm = vi.fn(() => true);
  vi.stubGlobal('confirm', confirm);
  await open();
  expect(app!.button()!.hasAttribute('aria-disabled')).toBe(false);
  await app!.press(app!.button()!);
  expect(app!.dialog()!.textContent).toContain(QUESTION);
  expect(app!.buttons()).toEqual(['Cancel', 'Start']);
  // The header's rules for its buttons and lines do not reach the sheet.
  expect(app!.header().contains(app!.dialog())).toBe(false);

  await app!.press(app!.answer('Cancel'));
  expect(app!.dialog()).toBeNull();
  await app!.press(app!.button()!);
  await act(async () => app!.dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(app!.dialog()).toBeNull();
  await app!.press(app!.button()!);
  await app!.press(document.querySelector<HTMLElement>('.sheet-backdrop')!);
  expect(app!.dialog()).toBeNull();
  expect(app!.post).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
});

it('posts once on start and closes the sheet', async () => {
  await open();
  await app!.press(app!.button()!);
  await app!.press(app!.answer('Start'));
  expect(app!.posted()).toEqual([[ROUTE, {}]]);
  expect(app!.post).toHaveBeenCalledOnce();
  expect(app!.dialog()).toBeNull();
});

const shown = () => [...app!.host.querySelectorAll('.message-list article')].map((message) => message.textContent);

it.each([
  ['the lobby', { stream: lobbyStream } as View, ROUTE],
  ['a room', ROOM as View, ROOM_ROUTE],
  ['a room in an external session', ROOM as View, ROOM_ROUTE],
])('closes the sheet and shows the empty conversation of %s before the server answers', async (name, view, route) => {
  const server = conversationServer([lobbyStream, ROOM.stream]);
  server.add(view.stream, [['Earlier', 'Answer']]);
  await open({ external: name.endsWith('session'), server });
  await app!.open(view);
  app!.post.mockImplementation((path) => path === route ? new Promise(() => {}) : Promise.resolve(null));
  expect(shown()).toHaveLength(2);
  await app!.press(app!.button()!);
  await app!.press(app!.answer('Start'));
  expect(app!.dialog()).toBeNull();
  expect(shown()).toEqual([]);
  expect(app!.posted(route)).toHaveLength(1);
});

it('brings the earlier conversation back and opens the sheet with the reason when the server refuses', async () => {
  const server = conversationServer([lobbyStream]);
  const earlier = server.add(lobbyStream, [['Earlier', 'Answer']]);
  await open({ server });
  const reason = 'The hyper orchestrator is stopping.';
  let refuse!: () => void;
  app!.post.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = () => reject(new HttpError(409, { error: reason })); }));
  await app!.press(app!.button()!);
  await app!.press(app!.answer('Start'));
  await act(async () => server.say(lobbyStream, earlier, { type: 'notice', text: 'Arrived meanwhile' }));
  expect(shown()).toEqual([]);
  await act(async () => refuse());
  expect(shown()).toHaveLength(3);
  expect(app!.dialog()!.querySelector('[role="alert"]')!.textContent).toBe(reason);
  expect(app!.buttons()).toEqual(['Cancel', 'Start']);
  await app!.press(app!.answer('Cancel'));
  expect(app!.dialog()).toBeNull();
  // The next opening is a plain question again.
  await app!.press(app!.button()!);
  expect(app!.dialog()!.querySelector('[role="alert"]')).toBeNull();
  await app!.press(app!.answer('Start'));
  expect(app!.posted()).toHaveLength(2);
  expect(app!.dialog()).toBeNull();
});

it('is dimmed while a lobby turn runs and gives the reason on a press', async () => {
  await open();
  await app!.frame({ type: 'start', text: 'work' });
  expect(app!.button()!.getAttribute('aria-disabled')).toBe('true');
  expect(app!.button()!.disabled).toBe(false);
  expect(app!.button()!.classList.contains('aria-disabled:opacity-45')).toBe(true);
  expect(app!.description()).toBe(BUSY);

  await app!.press(app!.button()!);
  expect(app!.dialog()!.textContent).toContain(BUSY);
  expect(app!.buttons()).toEqual(['Close']);
  await app!.press(app!.answer('Close'));
  expect(app!.post).not.toHaveBeenCalled();

  await app!.frame({ type: 'answer', text: 'Done.' });
  expect(app!.button()!.hasAttribute('aria-disabled')).toBe(false);
  expect(app!.button()!.hasAttribute('aria-describedby')).toBe(false);
});

it('starts nothing while offline', async () => {
  await open();
  await app!.connect('lost');
  await app!.press(app!.button()!);
  expect((app!.answer('Start') as HTMLButtonElement).disabled).toBe(true);
  await app!.press(app!.answer('Start'));
  expect(app!.post).not.toHaveBeenCalled();
});

it('starts nothing on the dev instance and gives the dev banner’s reason', async () => {
  await open({ instance: 'dev' });
  expect(app!.button()!.getAttribute('aria-disabled')).toBe('true');
  expect(app!.description()).toContain('to view only');
  await app!.press(app!.button()!);
  expect(app!.dialog()!.textContent).toContain('to view only');
  expect(app!.buttons()).toEqual(['Close']);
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

it('speaks Korean', async () => {
  await open({ language: 'ko' });
  const button = app!.header().querySelector<HTMLButtonElement>('button[aria-label="새 대화"]')!;
  await app!.press(button);
  expect(app!.dialog()!.textContent).toContain('이전 대화는 삭제되지 않습니다');
  expect(app!.buttons()).toEqual(['취소', '시작']);
  await app!.press(app!.answer('취소'));
  await app!.frame({ type: 'start', text: '작업' });
  await app!.press(button);
  expect(app!.dialog()!.textContent).toContain('답변이 끝난 뒤 새 대화를 시작하세요');
  expect(app!.buttons()).toEqual(['닫기']);
});

it('has the button at the right end of a room header in each of its three views', async () => {
  await open();
  await app!.open(ROOM);
  for (const tab of ['Chat', 'Previews', 'Report']) {
    await app!.press([...app!.host.querySelectorAll<HTMLButtonElement>('.room-tabs button')]
      .find((element) => element.textContent === tab)!);
    expect(app!.header().lastElementChild).toBe(app!.button());
    expect(app!.button()!.classList.contains('ml-auto')).toBe(true);
    expect(app!.button()!.classList.contains('tool')).toBe(true);
  }
});

it('asks about a room in the sheet, posts nothing on cancel or dismissal and once on start', async () => {
  const confirm = vi.fn(() => true);
  vi.stubGlobal('confirm', confirm);
  await open();
  await app!.open(ROOM);
  await app!.press(app!.button()!);
  expect(app!.dialog()!.querySelector('p')!.textContent).toBe(ROOM_QUESTION);
  expect(app!.dialog()!.textContent).not.toContain('Memory');
  expect(app!.buttons()).toEqual(['Cancel', 'Start']);

  await app!.press(app!.answer('Cancel'));
  await app!.press(app!.button()!);
  await act(async () => app!.dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await app!.press(app!.button()!);
  await app!.press(document.querySelector<HTMLElement>('.sheet-backdrop')!);
  expect(app!.dialog()).toBeNull();
  expect(app!.posted(ROOM_ROUTE)).toEqual([]);

  await app!.press(app!.button()!);
  await app!.press(app!.answer('Start'));
  expect(app!.posted(ROOM_ROUTE)).toEqual([[ROOM_ROUTE, {}]]);
  expect(app!.posted()).toEqual([]);
  expect(app!.dialog()).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});

it('opens a room’s sheet again with the server’s reason when it refuses', async () => {
  await open();
  await app!.open(ROOM);
  app!.post.mockImplementation(async (path) => {
    if (path === ROOM_ROUTE) throw new HttpError(409, { error: ROOM_BUSY });
    return null;
  });
  await app!.press(app!.button()!);
  await app!.press(app!.answer('Start'));
  expect(app!.dialog()!.querySelector('[role="alert"]')!.textContent).toBe(ROOM_BUSY);
  expect(app!.posted(ROOM_ROUTE)).toHaveLength(1);
});

it.each([
  ['a turn', () => app!.frame({ type: 'start', text: 'work' }, ROOM.stream)],
  ['a turn on a server that keeps messages waiting', async () => {
    await app!.frame({ type: 'ready', waiting: true }, ROOM.stream);
    await app!.frame({ type: 'start', text: 'work' }, ROOM.stream);
  }],
  ['a run', () => app!.frame({ type: 'run', state: 'working' }, ROOM.stream)],
  ['a working room', () => app!.roomState('working')],
  ['a locked room', () => app!.roomState('locked')],
])('dims a room’s button during %s and gives the reason on a press', async (_name, work) => {
  await open();
  await app!.open(ROOM);
  expect(app!.button()!.hasAttribute('aria-disabled')).toBe(false);
  await work();
  expect(app!.button()!.getAttribute('aria-disabled')).toBe('true');
  expect(app!.button()!.disabled).toBe(false);
  expect(app!.description()).toBe(ROOM_BUSY);
  await app!.press(app!.button()!);
  expect(app!.dialog()!.textContent).toContain(ROOM_BUSY);
  expect(app!.buttons()).toEqual(['Close']);
  expect(app!.posted(ROOM_ROUTE)).toEqual([]);
});

it('starts no room conversation on the dev instance or while offline', async () => {
  await open({ instance: 'dev' });
  await app!.open(ROOM);
  expect(app!.button()!.getAttribute('aria-disabled')).toBe('true');
  await app!.press(app!.button()!);
  expect(app!.buttons()).toEqual(['Close']);
  await app!.unmount();

  await open();
  await app!.open(ROOM);
  await app!.connect('lost');
  await app!.press(app!.button()!);
  expect((app!.answer('Start') as HTMLButtonElement).disabled).toBe(true);
  await app!.press(app!.answer('Start'));
  expect(app!.post).not.toHaveBeenCalled();
});
