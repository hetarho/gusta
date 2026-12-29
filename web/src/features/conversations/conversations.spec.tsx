import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { HttpError, lobbyStream, type ServerEvent, type Transport } from '../../api/transport';
import { createStore, type View } from '../../app/store';
import { conversationServer } from '../../api/conversations.fake';
import type { Speech } from '../voice/speech';

const ROOM = { stream: 'room:sample', id: 'sample' };
const places: [string, View][] = [['the lobby', { stream: lobbyStream }], ['a room', ROOM]];

function memory() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}

async function mount(server: ReturnType<typeof conversationServer>, { language = 'en', storage = memory(), speech }: {
  language?: string; storage?: ReturnType<typeof memory>; speech?: Speech;
} = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const states = new Map<string, string>();
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/api/session') return { paired: true, language };
    if (path === '/api/rooms') return [{ id: 'sample', name: 'Sample project', state: 'idle', status: '' }];
    if (path === '/api/notices') return [];
    const answer = server.get(path) as { conversations?: { id: string; state: string }[] } | undefined;
    if (answer?.conversations) return { ...answer, conversations: answer.conversations
      .map((record) => ({ ...record, state: states.get(record.id) ?? record.state })) };
    if (answer !== undefined) return answer;
    throw new HttpError(404, null);
  });
  const post = vi.fn(async (path: string, body: unknown): Promise<unknown> => server.post(path, body as Record<string, unknown>) ?? null);
  let deliver!: (event: ServerEvent) => void;
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => {
      deliver = onEvent;
      server.listen(onEvent, onState);
      return () => {};
    },
  }, storage);
  const initialHistory = window.history.state;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} speech={speech} />));
  const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  return {
    host, store, post, tabs,
    names: () => tabs().map((tab) => tab.textContent),
    tab: (name: string) => tabs().find((tab) => tab.querySelector('.tab-title')!.textContent === name)!,
    shown: () => host.querySelector('[role="tab"][aria-selected="true"] .tab-title')?.textContent,
    messages: () => [...host.querySelectorAll('.message-list article')].map((message) => message.textContent),
    draft: () => host.querySelector<HTMLTextAreaElement>('#draft')!,
    control: (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!,
    /** The server says that a conversation has another state. */
    setState(stream: string, id: string, state: string) {
      states.set(id, state);
      deliver({ id: 1000, stream, kind: 'conversations', data: { id, state, open: true }, conversation: id } as unknown as ServerEvent);
    },
    open: (view: View | null) => act(async () => store.navigate(view)),
    press: (target: HTMLElement) => act(async () => target.click()),
    key: (key: string) => act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }),
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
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

const twoTabs = (stream: string) => {
  const server = conversationServer([lobbyStream, ROOM.stream], { pageSize: 9 });
  const ids = [server.add(stream, [['First', 'One']]), server.add(stream, [['Second', 'Two']])];
  return { server, ids };
};

it.each(places)('shows every open conversation of %s with its title and its state', async (_name, view) => {
  const { stream } = view;
  const { server } = twoTabs(stream);
  const [works, asks, stops, reads] = ['Works', 'Asks', 'Stops', 'Reads'].map((title) => server.add(stream, [[title, 'Answer']]));
  server.add(stream);
  app = await mount(server);
  await app.open(view);
  // The first list read on a device marks what is there as read.
  expect(app.names()).toEqual(['First', 'Second', 'Works', 'Asks', 'Stops', 'Reads', 'New conversation']);
  await act(async () => {
    server.say(stream, works, { type: 'start', text: 'Go on', speaker: 'claude' });
    server.say(stream, reads, { type: 'start', text: 'Go on', speaker: 'claude' });
    server.say(stream, reads, { type: 'answer', text: 'Done' });
    app.setState(stream, asks, 'question');
    app.setState(stream, stops, 'stopped');
  });
  expect(app.names()).toEqual(['First', 'Second', 'Works, Working', '?Asks, Needs an answer', 'Stops, Stopped',
    'Reads, Unread result', 'New conversation']);
  const marks = [...app.host.querySelectorAll<HTMLElement>('.tab-mark')];
  expect(marks.map(({ dataset }) => dataset.state)).toEqual(['working', 'question', 'stopped', 'unread']);
  expect(marks.every((mark) => mark.getAttribute('aria-hidden') === 'true')).toBe(true);
  // The marks and the still drawing of the others have one place, so that no title moves when work starts or ends.
  expect(app.tabs().every((tab) => tab.firstElementChild!.className === 'tab-slot' && tab.firstElementChild!.childElementCount === 1)).toBe(true);
  // One line, right under the header, which has the views of the room.
  const line = app.host.querySelector('.tab-strip')!;
  expect(line.previousElementSibling!.className).toBe('conversation-heading');
  expect(Boolean(line.previousElementSibling!.querySelector('.room-tabs'))).toBe(Boolean(view.id));
  expect(line.querySelector('[role="tablist"]')!.getAttribute('aria-label')).toBe('Open conversations');
  // After the tabs the plus, and at the end the past conversations.
  expect([...line.querySelectorAll('.tab-new button, .tab-end button')].map((button) => button.getAttribute('aria-label')))
    .toEqual(['New conversation', 'Past conversations']);
  // A result is read once its conversation is shown.
  await app.press(app.tab('Reads'));
  expect(app.tab('Reads').textContent).toBe('Reads');
});

it.each(places)('changes the conversation of %s with one press and keeps the draft with it', async (_name, view) => {
  const { server } = twoTabs(view.stream);
  app = await mount(server);
  await app.open(view);
  expect(app.shown()).toBe('Second');
  await act(async () => app.store.editDraft(view.stream, 'For the second'));
  await app.press(app.tab('First'));
  expect(app.messages().join()).toContain('One');
  expect(app.messages().join()).not.toContain('Two');
  expect(app.draft().value).toBe('');
  const panel = app.host.querySelector('[role="tabpanel"]')!;
  expect(panel.getAttribute('aria-labelledby')).toBe(app.tab('First').id);
  expect(app.tab('First').getAttribute('aria-controls')).toBe(panel.id);
  await app.press(app.tab('Second'));
  expect(app.draft().value).toBe('For the second');
  expect(app.post).not.toHaveBeenCalled();
});

it('comes back to the reading place and follows the end where the owner was at the end', async () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200);
  const { server, ids } = twoTabs(lobbyStream);
  app = await mount(server);
  await app.open({ stream: lobbyStream });
  const list = () => app.host.querySelector<HTMLElement>('.chat-scroll')!;
  const scroll = (top: number) => act(async () => {
    list().scrollTop = top;
    list().dispatchEvent(new Event('scroll'));
  });
  await scroll(300);
  await app.press(app.tab('First'));
  expect(list().scrollTop).toBe(1000);
  await scroll(800);
  await app.press(app.tab('Second'));
  expect(list().scrollTop).toBe(300);
  // The chat knows that the owner is not at the end: what arrives does not move the list.
  await act(async () => server.say(lobbyStream, ids[1], { type: 'notice', text: 'Arrived' }));
  expect(list().scrollTop).toBe(300);
  await app.press(app.tab('First'));
  expect(list().scrollTop).toBe(1000);
  // Leaving the lobby keeps it too.
  await app.press(app.tab('Second'));
  await app.open(null);
  await app.open({ stream: lobbyStream });
  expect(list().scrollTop).toBe(300);
});

it.each(places)('closes a tab of %s by its button and by keyboard, without a Stop and without a question', async (_name, view) => {
  const { server, ids } = twoTabs(view.stream);
  server.say(view.stream, ids[0], { type: 'start', text: 'Work', speaker: 'claude' });
  app = await mount(server);
  await app.open(view);
  const nested = app.host.querySelectorAll('[role="tab"] button, button button');
  expect(nested).toHaveLength(0);
  await app.press(app.control('Close “First”'));
  expect(app.names()).toEqual(['Second']);
  expect(app.shown()).toBe('Second');

  app.tab('Second').focus();
  await app.key('Delete');
  // The last one leaves an empty conversation, and the focus stays in the line.
  expect(app.names()).toEqual(['New conversation']);
  expect(document.activeElement).toBe(app.tab('New conversation'));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(app.post.mock.calls.map(([, body]) => body).filter((body) => (body as { type?: string }).type)).toEqual([]);
  expect(app.post.mock.calls.filter(([, body]) => (body as { open?: boolean }).open === false)).toHaveLength(2);
});

it('brings a tab back with the reason when the server refuses to close it', async () => {
  const { server } = twoTabs(lobbyStream);
  app = await mount(server);
  await app.open({ stream: lobbyStream });
  app.post.mockRejectedValueOnce(new HttpError(409, { error: 'Not now.' }));
  await app.press(app.control('Close “Second”'));
  expect(app.names()).toEqual(['First', 'Second']);
  const error = () => app.host.querySelector('.tab-error');
  expect(error()!.querySelector('[role="alert"]')!.textContent).toBe('Not now.');
  await app.press(error()!.querySelector('button')!);
  expect(error()).toBeNull();
});

it('moves the focus with the arrow keys and shows a conversation on a press only', async () => {
  const { server } = twoTabs(lobbyStream);
  app = await mount(server);
  await app.open({ stream: lobbyStream });
  expect(app.tabs().map(({ tabIndex }) => tabIndex)).toEqual([-1, 0]);
  app.tab('Second').focus();
  for (const [key, name] of [['ArrowRight', 'First'], ['ArrowLeft', 'Second'], ['Home', 'First'], ['End', 'Second'], ['ArrowLeft', 'First']]) {
    await app.key(key);
    expect(document.activeElement, key).toBe(app.tab(name));
  }
  expect(app.shown()).toBe('Second');
  await app.press(document.activeElement as HTMLElement);
  expect(app.shown()).toBe('First');
});

it.each(places)('keeps the tab line of %s with the new tab selected while the text field has the focus', async (_name, view) => {
  const { server } = twoTabs(view.stream);
  app = await mount(server);
  await app.open(view);
  // The second press finds the empty conversation shown and keeps its field.
  for (let press = 0; press < 2; press++) {
    app.draft().focus();
    await app.press(app.control('New conversation'));
    const line = app.host.querySelector('.tab-strip')!;
    expect(line.querySelector('[role="tab"][aria-selected="true"] .tab-title')!.textContent).toBe('New conversation');
  }
});

it('keeps the input box and its focus when the server names a new conversation', async () => {
  const { server } = twoTabs(lobbyStream);
  app = await mount(server);
  await app.open({ stream: lobbyStream });
  let answer!: () => void;
  app.post.mockImplementationOnce((path, body) => new Promise((resolve) => {
    answer = () => resolve(server.post(path, body as Record<string, unknown>));
  }));
  await app.press(app.control('New conversation'));
  const field = app.draft(), tab = app.tab('New conversation');
  field.focus();
  await act(async () => app.store.editDraft(lobbyStream, 'Typed early'));
  const before = tab.id;
  await act(async () => answer());
  expect(app.tab('New conversation').id).not.toBe(before);
  expect(app.tab('New conversation')).toBe(tab);
  expect(app.draft()).toBe(field);
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe('Typed early');
});

it('ends voice mode with the change of the tab and reads no old answer aloud', async () => {
  const { server, ids } = twoTabs(lobbyStream);
  const speak = vi.fn(() => () => {}), stop = vi.fn();
  const speech = { recognizer: { listen: vi.fn(() => stop) }, speaker: { speak } } as unknown as Speech;
  app = await mount(server, { speech });
  await app.open({ stream: lobbyStream });
  // A turn that ended while the page was open is one voice mode counts.
  await act(async () => {
    server.say(lobbyStream, ids[1], { type: 'start', text: 'Go on', speaker: 'claude' });
    server.say(lobbyStream, ids[1], { type: 'answer', text: 'An old answer.' });
  });
  await app.press(app.tab('First'));
  const voice = () => app.control('Voice mode');
  await app.press(voice());
  expect(voice().getAttribute('aria-pressed')).toBe('true');
  await app.press(app.tab('Second'));
  expect(stop).toHaveBeenCalled();
  expect(voice().getAttribute('aria-pressed')).toBe('false');
  expect(speak).not.toHaveBeenCalled();
});

it('dims the Yammy button for the shown conversation only', async () => {
  const { server, ids } = twoTabs(ROOM.stream);
  server.say(ROOM.stream, ids[0], { type: 'start', text: 'Work', speaker: 'claude' });
  app = await mount(server);
  await app.open(ROOM);
  const yammy = () => app.host.querySelector('.yammy-button')!;
  expect(yammy().hasAttribute('aria-disabled')).toBe(false);
  await app.press(app.tab('First'));
  expect(yammy().getAttribute('aria-disabled')).toBe('true');
  await app.press(app.tab('Second'));
  expect(yammy().hasAttribute('aria-disabled')).toBe(false);
});

it.each(places)('enters %s at the tab this device showed last, else at the conversation used last', async (_name, view) => {
  const { server } = twoTabs(view.stream);
  const storage = memory();
  app = await mount(server, { storage });
  await app.open(view);
  expect(app.shown()).toBe('Second');
  await app.press(app.tab('First'));
  await app.unmount();
  app = await mount(server, { storage });
  await app.open(view);
  expect(app.shown()).toBe('First');
  await app.unmount();
  app = await mount(server);
  await app.open(view);
  expect(app.shown()).toBe('Second');
});

it('brings the shown tab into view inside the line', async () => {
  const WIDTH = 100;
  const isTab = (element: HTMLElement) => element.classList.contains('conversation-tab');
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(WIDTH);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(WIDTH * 1.5);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(WIDTH * 3);
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
    return isTab(this) ? [...this.parentElement!.children].indexOf(this) * WIDTH : 0;
  });
  const { server } = twoTabs(lobbyStream);
  server.add(lobbyStream, [['Third', 'Three']]);
  app = await mount(server);
  await app.open({ stream: lobbyStream });
  const line = () => app.host.querySelector('.conversation-tabs')!;
  expect(line().scrollLeft).toBe(150);
  // The stylesheet draws the tabs under the edge where the line goes on.
  const ends = () => ['data-before', 'data-after'].map((end) => line().parentElement!.hasAttribute(end));
  expect(ends()).toEqual([true, false]);
  await app.press(app.tab('First'));
  expect(line().scrollLeft).toBe(0);
  await app.press(app.tab('Second'));
  // Beside a tab in the middle its neighbours stay in sight a little.
  expect(line().scrollLeft).toBe(74);
  expect(ends()).toEqual([true, true]);
});

it('draws one line that scrolls, stays in sight, turns while it works and differs by shape and colour', () => {
  const theme = readFileSync('src/theme.css', 'utf8');
  const rule = (selector: string) => {
    const at = theme.indexOf(`  ${selector} {`);
    expect(at, selector).toBeGreaterThan(-1);
    return theme.slice(at, theme.indexOf('}', at));
  };
  expect(rule('.conversation-tabs')).toMatch(/flex-nowrap .*overflow-x-auto/);
  // A tab gives way down to its least width, and then the line scrolls.
  expect(rule('.conversation-tab')).toMatch(/ shrink [^]*width: var\(--tab-width\);\s*min-width: var\(--tab-least\);\s*border-radius: var\(--radius-tab\) var\(--radius-tab\) 0 0;/);
  expect(rule('.conversation-tab button')).toContain('min-width: var(--size-target)');
  // A tab is 36 px high and is pressed with the 8 px of the strip above it: together a finger's 44.
  expect(theme).toMatch(/--tab-height: 2\.25rem;\s*--tab-air: 0\.5rem;/);
  expect(rule('.conversation-tab button::before')).toContain('top: calc(0px - var(--tab-air))');
  // Neither the tab line nor the Yammy line gives way to the focus, the pointer or the keyboard.
  const lines = /\.(?:tab-strip|tab-line|tab-window|conversation-tabs|foot-line|yammy-line)(?![\w-])/;
  const rules = theme.replace(/\/\*[^]*?\*\//g, '').match(/[^{}]+\{[^{}]*\}/g)!.filter((found) => lines.test(found.split('{')[0]));
  expect(rules.length).toBeGreaterThan(0);
  for (const found of rules) {
    expect(found).not.toMatch(/:focus|:has\(|visibility|opacity|grid-template|display: none|(?<![\w-])(?:height|max-height): 0/);
  }
  const marks = ['working', 'question', 'stopped', 'unread'].map((state) => rule(`.tab-mark[data-state="${state}"]`));
  const colours = marks.map((mark) => /(?:border|bg)-(accent|warning|muted|positive)/.exec(mark)![1]);
  expect(new Set(colours).size).toBe(4);
  // The ring turns evenly and without an end, and only without reduced motion.
  const turning = /@media \(prefers-reduced-motion: no-preference\) \{(?:[^{}]*\{[^{}]*\})*?\s*\.tab-mark\[data-state="working"\] \{ animation: pending-spin [\d.]+s linear infinite; \}/;
  expect(theme).toMatch(turning);
  expect(theme.match(/\.tab-mark[^{}]*\{[^}]*animation/g)).toHaveLength(1);
});

it('speaks Korean', async () => {
  const { server, ids } = twoTabs(lobbyStream);
  server.add(lobbyStream);
  server.say(lobbyStream, ids[0], { type: 'start', text: '작업', speaker: 'claude' });
  app = await mount(server, { language: 'ko' });
  await app.open({ stream: lobbyStream });
  expect(app.names()).toEqual(['First, 작업 중', 'Second', '새 대화']);
  expect(app.control('“First” 닫기')).not.toBeNull();
  expect(app.host.querySelector('[role="tablist"]')!.getAttribute('aria-label')).toBe('열린 대화');
});

it.each(places)('opens the marked tab of a Yammy run in %s by itself and moves nothing the owner sees (WEB-64)', async (_name, view) => {
  const { stream } = view;
  const { server } = twoTabs(stream);
  app = await mount(server);
  await app.open(view);
  await act(async () => app.store.editDraft(stream, 'In the middle of'));
  app.draft().focus();
  const list = app.host.querySelector<HTMLElement>('.chat-scroll')!;
  Object.defineProperties(list, { scrollHeight: { value: 1000 }, clientHeight: { value: 200 } });
  list.scrollTop = 300;
  await act(async () => { list.dispatchEvent(new Event('scroll')); });
  const run = server.add(stream);
  const tell = (now: object = {}) => act(async () => {
    server.change(stream, run, now);
    server.tell(stream, 'conversations', server.record(stream, run));
  });
  await tell({ mark: 'yammy' });
  await act(async () => server.say(stream, run, { type: 'ready', waiting: true }));
  await act(async () => server.say(stream, run, { type: 'start', text: 'Look around', author: 'planner', speaker: 'claude' }));
  expect(app.names()).toEqual(['First', 'Second', 'Look around, Yammy, Working']);
  expect(app.shown()).toBe('Second');
  expect(app.draft().value).toBe('In the middle of');
  expect(document.activeElement).toBe(app.draft());
  expect(app.host.querySelector('.chat-scroll')).toBe(list);
  expect(list.scrollTop).toBe(300);

  // Reading it leaves the mark. The server ends it when it took the owner's message.
  const marked = () => app.host.querySelectorAll('.conversation-tab[data-mark="yammy"]').length;
  await app.press(app.tab('Look around'));
  expect(marked()).toBe(1);
  expect(app.host.querySelector('.planner-message')!.textContent).toContain('Look around');
  await act(async () => app.store.editDraft(stream, 'Wait'));
  await act(async () => { void app.store.send(view); });
  expect(app.post).toHaveBeenCalledWith(expect.stringMatching(/frame$/), expect.objectContaining({ text: 'Wait', conversation: run }));
  expect(marked()).toBe(1);
  await tell({ mark: undefined });
  expect(marked()).toBe(0);
  expect(app.tab('Look around').textContent).not.toContain('Yammy');
});
