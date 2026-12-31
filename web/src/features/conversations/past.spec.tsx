import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { conversationServer } from '../../api/conversations.fake';
import { HttpError, lobbyStream, type ServerEvent, type Transport } from '../../api/transport';
import { createStore, type View } from '../../app/store';

const ROOM = { stream: 'room:sample', id: 'sample' };
const places: [string, View][] = [['the lobby', { stream: lobbyStream }], ['a room', ROOM]];

/** The list of every conversation of a place, not the one of its tabs. */
const isPast = (path: string) => /\/conversations(\?before=.*)?$/.test(path);

async function mount(server: ReturnType<typeof conversationServer>, { language = 'en', states = {}, answer }: {
  language?: string;
  /** Conversation ids whose records say another state. */
  states?: Record<string, string>;
  /** Changes or holds what a GET answers. */
  answer?: (path: string, value: unknown) => unknown;
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const values = new Map<string, string>();
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/api/session') return { paired: true, language };
    if (path === '/api/rooms') return [{ id: 'sample', name: 'Sample project', state: 'idle', status: '' }];
    if (path === '/api/notices') return [];
    const found = server.get(path) as { conversations?: { id: string; state: string }[] } | undefined;
    if (found === undefined) throw new HttpError(404, null);
    const value = found.conversations ? { ...found, conversations: found.conversations
      .map((record) => ({ ...record, state: states[record.id] ?? record.state })) } : found;
    return answer ? answer(path, value) : value;
  });
  const post = vi.fn(async (path: string, body: unknown): Promise<unknown> => server.post(path, body as Record<string, unknown>) ?? null);
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent: (event: ServerEvent) => void, onState) => {
      server.listen(onEvent, onState);
      return () => {};
    },
  }, { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } });
  const initialHistory = window.history.state;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} />));
  const button = () => host.querySelector<HTMLButtonElement>('.tab-strip [aria-haspopup="dialog"]')!;
  const sheet = () => document.querySelector<HTMLElement>('.sheet-backdrop:not([inert]) [role="dialog"]');
  const titles = () => [...sheet()!.querySelectorAll('.past-title')].map((title) => title.textContent);
  const press = (target: HTMLElement) => act(async () => target.click());
  const named = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((entry) => entry.textContent === name)!;
  return {
    host, store, get, post, button, sheet, titles, press, named,
    row: (title: string) => [...sheet()!.querySelectorAll<HTMLButtonElement>('li button')]
      .find((row) => row.querySelector('.past-title')!.textContent === title)!,
    tabs: () => [...host.querySelectorAll('.tab-title')].map((title) => title.textContent),
    lit: () => host.querySelector('[role="tab"][aria-selected="true"] .tab-title')?.textContent,
    // The text of each message without the line under an answer, which tells its time and what answered it.
    messages: () => [...host.querySelectorAll('.message-list article')].map((message) => {
      const body = message.cloneNode(true) as Element;
      body.querySelector('.answer-time')?.remove();
      return body.textContent;
    }),
    details: () => [...host.querySelectorAll('.message-list .answer-time')].map((line) => line.textContent),
    chat: () => host.querySelector<HTMLElement>('.chat-scroll')!,
    scroll: (target: HTMLElement, top: number) => act(async () => {
      target.scrollTop = top;
      target.dispatchEvent(new Event('scroll'));
    }),
    open: (view: View) => act(async () => store.navigate(view)),
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
      document.querySelectorAll('.sheet-backdrop').forEach((node) => node.remove());
      window.history.replaceState(initialHistory, '');
    },
  };
}

let app: Awaited<ReturnType<typeof mount>>;
afterEach(async () => {
  await app.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The path of the POST that opens or closes the tab of a conversation. */
const opening = ({ id }: View, conversation: string) =>
  `/api/${id ? `rooms/${id}` : 'lobby'}/conversations/${conversation}`;

const turns = (name: string, count: number) =>
  Array.from({ length: count }, (_, at): [string, string] => [`${name} ${at + 1}`, `Answer ${at + 1}`]);

/** Three closed conversations before one tab, two to a page. */
function four(stream: string, pageSize = 2) {
  const server = conversationServer([lobbyStream, ROOM.stream], { pageSize });
  const ids = ['Oldest', 'Older', 'Closed'].map((name) => server.add(stream, [[name, 'Done']], false));
  ids.push(server.add(stream, [['Open', 'Done']]));
  return { server, ids };
}

function heights(scrollHeight: (element: HTMLElement) => number) {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return scrollHeight(this);
  });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200);
}

it.each(places)('lists every conversation of %s from the end of the tab line, more while scrolling', async (_name, view) => {
  heights(() => 1000);
  const { server, ids } = four(view.stream);
  app = await mount(server, { states: { [ids[2]!]: 'stopped' } });
  await app.open(view);
  // Beside the line that scrolls, so it keeps its place.
  const line = app.host.querySelector('.conversation-tabs')!;
  expect(line.contains(app.button())).toBe(false);
  expect(line.closest('.tab-line')!.lastElementChild!.contains(app.button())).toBe(true);
  await app.press(app.button());
  expect(app.sheet()!.getAttribute('aria-label')).toBe('Past conversations');
  expect(app.titles()).toEqual(['Open', 'Closed']);
  const row = app.row('Closed');
  expect(row.querySelector('.past-time')!.textContent).toMatch(/1970/);
  expect(row.querySelector('.past-state')!.textContent).toBe('Stopped');
  expect(app.row('Open').querySelector('.past-state')).toBeNull();
  const list = app.sheet()!.querySelector<HTMLElement>('.past-list')!;
  await app.scroll(list, 100);
  expect(app.titles()).toEqual(['Open', 'Closed']);
  await app.scroll(list, 800);
  expect(app.titles()).toEqual(['Open', 'Closed', 'Older', 'Oldest']);
  expect(app.post).not.toHaveBeenCalled();
});

it('loads the next page by itself while the rows do not fill the list', async () => {
  const { server } = four(lobbyStream, 1);
  app = await mount(server);
  await app.open({ stream: lobbyStream });
  await app.press(app.button());
  expect(app.titles()).toEqual(['Open', 'Closed', 'Older', 'Oldest']);
});

it.each(places)('reads a past conversation of %s to its first message without sending anything', async (_name, view) => {
  // Each message and each line above them is 100 high.
  heights((element) => element.querySelectorAll('.message-list article, :scope > .chat-card').length * 100);
  const server = conversationServer([lobbyStream, ROOM.stream], { pageSize: 2 });
  const long = server.add(view.stream, turns('Long', 5), false);
  server.add(view.stream, [['Open', 'Done']]);
  app = await mount(server);
  await app.open(view);
  await app.press(app.button());
  await app.press(app.row('Long 1'));
  expect(app.sheet()).toBeNull();
  expect(app.messages()).toEqual(['Long 4', 'Answer 4', 'Long 5', 'Answer 5']);
  expect(app.details()).toEqual(['claude', 'claude']);
  expect(app.tabs()).toEqual(['Open', 'Long 1']);
  expect(app.host.querySelector('#draft')).not.toBeNull();
  expect(app.chat().scrollTop).toBe(400);
  await app.scroll(app.chat(), 0);
  // The two earlier turns came above: the message that was at the top stays there.
  expect(app.messages()[0]).toBe('Long 2');
  expect(app.chat().scrollTop).toBe(400);
  await app.scroll(app.chat(), 50);
  expect(app.messages()[0]).toBe('Long 1');
  expect(app.messages()).toHaveLength(10);
  expect(app.chat().scrollTop).toBe(250);
  const requests = app.get.mock.calls.length;
  await app.scroll(app.chat(), 0);
  expect(app.get.mock.calls).toHaveLength(requests);
  expect(app.post.mock.calls).toEqual([[opening(view, long), { open: true }]]);
});

it.each(places)('opens the tab of a closed conversation of %s with the press, before its messages are there', async (_name, view) => {
  const { server, ids } = four(view.stream, 9);
  let arrive = () => {};
  app = await mount(server, { answer: (path, value) => path.endsWith(ids[0]!)
    ? new Promise((resolve) => { arrive = () => resolve(value); }) : value });
  // Neither the answer to the press nor the messages have come.
  let accept = () => {};
  app.post.mockImplementationOnce((path, body) => new Promise((resolve) => {
    accept = () => resolve(server.post(path, body as Record<string, unknown>));
  }));
  await app.open(view);
  await app.press(app.button());
  await app.press(app.row('Oldest'));
  expect(app.sheet()).toBeNull();
  expect(app.tabs()).toEqual(['Open', 'Oldest']);
  expect(app.lit()).toBe('Oldest');
  expect(app.chat().querySelector('[role="status"]')!.textContent).toBe('Loading…');
  await act(async () => { accept(); arrive(); });
  expect(app.tabs()).toEqual(['Open', 'Oldest']);
  expect(app.lit()).toBe('Oldest');
  expect(app.messages()).toEqual(['Oldest', 'Done']);
  expect(app.post.mock.calls).toEqual([[opening(view, ids[0]!), { open: true }]]);
});

it.each(places)('only shows a conversation of %s that is a tab already', async (_name, view) => {
  const { server } = four(view.stream, 9);
  server.add(view.stream, [['Newest', 'Done']]);
  app = await mount(server);
  await app.open(view);
  expect(app.lit()).toBe('Newest');
  await app.press(app.button());
  await app.press(app.row('Open'));
  expect(app.sheet()).toBeNull();
  expect(app.lit()).toBe('Open');
  expect(app.tabs()).toEqual(['Open', 'Newest']);
  expect(app.post).not.toHaveBeenCalled();
});

it('takes the tab away with the reason when the server refuses it, and still shows the conversation', async () => {
  const { server } = four(lobbyStream, 9);
  app = await mount(server);
  await app.open({ stream: lobbyStream });
  await app.press(app.button());
  app.post.mockRejectedValueOnce(new HttpError(409, { error: 'Not now.' }));
  await app.press(app.row('Oldest'));
  expect(app.tabs()).toEqual(['Open']);
  expect(app.host.textContent).toContain('Not now.');
  expect(app.messages()).toEqual(['Oldest', 'Done']);
});

it('shows a closed conversation without a tab while the connection is lost', async () => {
  const { server } = four(lobbyStream, 9);
  app = await mount(server);
  await app.open({ stream: lobbyStream });
  await app.press(app.button());
  await act(async () => server.connect('lost'));
  await app.press(app.row('Oldest'));
  expect(app.sheet()).toBeNull();
  expect(app.tabs()).toEqual(['Open']);
  expect(app.lit()).toBeUndefined();
  await act(async () => server.connect('online'));
  expect(app.messages()).toEqual(['Oldest', 'Done']);
  expect(app.tabs()).toEqual(['Open']);
  expect(app.post).not.toHaveBeenCalled();
});

it('says that earlier messages did not load and tries again', async () => {
  let fail = true;
  const server = conversationServer([lobbyStream], { pageSize: 2 });
  server.add(lobbyStream, turns('Long', 3));
  app = await mount(server, { answer: (path, value) => {
    if (fail && path.includes('before=')) throw new HttpError(500, null);
    return value;
  } });
  // The list is not filled, so it asks without a scroll.
  await app.open({ stream: lobbyStream });
  expect(app.chat().textContent).toContain('Could not load earlier messages.');
  fail = false;
  await app.press(app.named('Try again'));
  expect(app.messages()[0]).toBe('Long 1');
  expect(app.chat().textContent).not.toContain('Could not load');
});

it('says that a conversation is loading or could not be read', async () => {
  let reply: (value: unknown) => Promise<unknown> = () => new Promise(() => {});
  const server = conversationServer([lobbyStream]);
  const past = server.add(lobbyStream, [['Read me', 'Done']], false);
  server.add(lobbyStream, [['Open', 'Done']]);
  app = await mount(server, { answer: (path, value) => path.endsWith(past) ? reply(value) : value });
  await app.open({ stream: lobbyStream });
  await app.press(app.button());
  await app.press(app.row('Read me'));
  expect(app.chat().querySelector('[role="status"]')!.textContent).toBe('Loading…');
  await app.unmount();
  reply = async () => { throw new HttpError(500, null); };
  app = await mount(server, { answer: (path, value) => path.endsWith(past) ? reply(value) : value });
  await app.open({ stream: lobbyStream });
  await app.press(app.button());
  await app.press(app.row('Read me'));
  expect(app.chat().querySelector('[role="alert"]')!.textContent).toBe('Could not load this conversation. Trying again…');
});

it.each([
  ['en', ['Failed without an answer', 'Stopped before an answer', 'Cut by a server stop or restart']],
  ['ko', ['실패해 답이 없습니다', '답하기 전에 중단했습니다', '서버가 멈추거나 다시 시작해 끊겼습니다']],
])('shows in %s the message of a turn without an answer and how it ended', async (language, marks) => {
  const server = conversationServer([lobbyStream], { pageSize: 3 });
  server.add(lobbyStream, turns('Ask', 3), false);
  server.add(lobbyStream, [['Open', 'Done']]);
  const endings = ['failed', 'stopped', 'cut'];
  app = await mount(server, { language, answer: (_path, value) => {
    const page = value as { turns?: { request: string; answer?: string }[]; standing: unknown[] };
    if (!page.turns || page.turns[0]?.request !== 'Ask 1') return value;
    return { ...page, standing: [], turns: page.turns.map(({ answer, ...turn }, at) => ({ ...turn, ended: endings[at] })) };
  } });
  await app.open({ stream: lobbyStream });
  await app.press(app.button());
  await app.press(app.row('Ask 1'));
  expect(app.messages()).toEqual(marks.map((mark, at) => `Ask ${at + 1}${mark}`));
});

it.each(places)('continues a past conversation of %s in the tab its press opened', async (_name, view) => {
  const { server, ids } = four(view.stream, 9);
  app = await mount(server);
  await app.open(view);
  await app.press(app.button());
  await app.press(app.row('Closed'));
  expect(app.tabs()).toEqual(['Open', 'Closed']);
  await act(async () => app.store.editDraft(`${view.stream}/${ids[2]}`, 'Go on'));
  await app.press(app.host.querySelector<HTMLButtonElement>('.tool-send')!);
  expect(app.tabs()).toEqual(['Open', 'Closed']);
  expect(app.post.mock.calls.map(([, body]) => body)).toContainEqual({ type: 'send', text: 'Go on', conversation: ids[2] });
});

it('returns a refused message to the input box and keeps the tab the press opened', async () => {
  const { server, ids } = four(lobbyStream, 9);
  app = await mount(server);
  await app.open({ stream: lobbyStream });
  await app.press(app.button());
  await app.press(app.row('Closed'));
  await act(async () => app.store.editDraft(`lobby/${ids[2]}`, 'Go on'));
  app.post.mockRejectedValueOnce(new HttpError(409, { error: 'Not now.' }));
  await app.press(app.host.querySelector<HTMLButtonElement>('.tool-send')!);
  expect(app.host.querySelector<HTMLTextAreaElement>('#draft')!.value).toBe('Go on');
  expect(app.host.textContent).toContain('Not now.');
  expect(app.tabs()).toEqual(['Open', 'Closed']);
});

it('marks the button while a closed conversation needs an answer', async () => {
  const { server, ids } = four(lobbyStream, 9);
  app = await mount(server, { states: { [ids[2]!]: 'question' } });
  await app.open({ stream: lobbyStream });
  // Known on entering, before the sheet was opened.
  expect(app.button().querySelector('.past-mark')).not.toBeNull();
  expect(app.button().getAttribute('aria-label'))
    .toBe('Past conversations, a closed one needs an answer or has an unread result');
});

it('marks the button for an unread result of a closed conversation until it is read', async () => {
  const { server, ids } = four(lobbyStream, 9);
  app = await mount(server);
  await app.open({ stream: lobbyStream });
  expect(app.button().querySelector('.past-mark')).toBeNull();
  await act(async () => {
    server.say(lobbyStream, ids[2]!, { type: 'start', text: 'Go on', speaker: 'claude' });
    server.say(lobbyStream, ids[2]!, { type: 'answer', text: 'Later' });
  });
  expect(app.button().querySelector('.past-mark')).not.toBeNull();
  await app.press(app.button());
  expect(app.row('Closed').querySelector('.past-state')!.textContent).toBe('Unread result');
  await app.press(app.row('Closed'));
  await act(async () => {});
  expect(app.button().querySelector('.past-mark')).toBeNull();
});

it('has its own text for loading, an empty list, a failed request and a lost connection', async () => {
  let reply: (value: unknown) => unknown = () => new Promise(() => {});
  const server = conversationServer([lobbyStream]);
  const options = { answer: (path: string, value: unknown) => isPast(path) ? reply(value) : value };
  app = await mount(server, options);
  await app.open({ stream: lobbyStream });
  await app.press(app.button());
  expect(app.sheet()!.querySelector('[role="status"]')!.textContent).toBe('Loading…');
  await app.unmount();

  reply = (value) => value;
  app = await mount(server, options);
  await app.open({ stream: lobbyStream });
  await app.press(app.button());
  expect(app.sheet()!.textContent).toContain('No conversations yet.');
  await app.unmount();

  server.add(lobbyStream, [['Saved', 'Done']]);
  reply = () => { throw new HttpError(500, null); };
  app = await mount(server, options);
  await app.open({ stream: lobbyStream });
  await app.press(app.button());
  expect(app.sheet()!.querySelector('[role="alert"]')!.textContent).toBe('Could not load the conversations.');
  reply = (value) => value;
  await app.press(app.named('Try again'));
  expect(app.titles()).toEqual(['Saved']);
  expect(app.sheet()!.querySelector('[role="alert"]')).toBeNull();

  await act(async () => server.connect('lost'));
  expect(app.sheet()!.querySelector('[role="status"]')!.textContent).toBe('Connection lost. Reconnecting…');
  expect(app.titles()).toEqual(['Saved']);
  server.add(lobbyStream, [['Meanwhile', 'Done']], false);
  await act(async () => server.connect('online'));
  expect(app.titles()).toEqual(['Meanwhile', 'Saved']);
});

it('closes and gives the focus back to its button', async () => {
  const { server } = four(lobbyStream, 9);
  app = await mount(server);
  await app.open({ stream: lobbyStream });
  const openSheet = async () => {
    app.button().focus();
    await app.press(app.button());
    expect(document.activeElement).toBe(app.sheet());
  };
  const closed = () => {
    expect(app.sheet()).toBeNull();
    expect(document.activeElement).toBe(app.button());
  };
  await openSheet();
  await act(async () => {
    app.sheet()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  closed();
  await openSheet();
  await app.press(app.named('Close'));
  closed();
  await openSheet();
  await app.press(document.querySelector<HTMLElement>('.sheet-backdrop:not([inert])')!);
  closed();
  await openSheet();
  await app.press(app.row('Closed'));
  closed();
});
