import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { conversationServer } from '../../api/conversations.fake';
import { lobbyStream } from '../../api/transport';
import { mount, project, roomView } from '../../test/harness';

const ALL = ['New conversation', 'Project settings', 'Learned defaults', 'Inbox', 'Start Yammy', 'Past conversations'];
const BUSY = 'The room is working. Start Yammy when it is done.';
const EXTERNAL = { answers: { '/api/session':
  { plane: 'external', state: 'active', projects: 'all', lobby: true, minutes: 30, language: 'en' } } };

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
});

async function open(options: Parameters<typeof mount>[0] = {}) {
  app = await mount(options);
  await app.open();
  return app;
}

/** The rooms' lists of a server with one open conversation and one closed one. */
function conversations(server = conversationServer([lobbyStream, roomView.stream])) {
  server.add(roomView.stream, [['Open', 'One']]);
  const old = server.add(roomView.stream, [['Old', 'Long ago']], false);
  // Without the lobby's list the client takes the server for one with one conversation per place.
  const paths = ['/api/lobby/conversations?open=1', '/api/rooms/sample/conversations?open=1', '/api/rooms/sample/conversations',
    `/api/rooms/sample/conversations/${old}`];
  // Read at request time: a press can have opened a tab meanwhile.
  return Object.defineProperties({} as Record<string, unknown>, Object.fromEntries(paths.map((path) =>
    [path, { enumerable: true, get: () => server.get(path) }])));
}

const header = () => app!.host.querySelector('.conversation-heading')!;
const menuButton = () => header().querySelector<HTMLButtonElement>('button[aria-label="Room menu"]');
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const title = () => dialog()?.getAttribute('aria-label');
const rows = () => [...dialog()!.querySelectorAll('.menu-name')].map((name) => name.textContent);
const row = (name: string) => [...dialog()!.querySelectorAll<HTMLButtonElement>('.menu-row')]
  .find((button) => button.querySelector('.menu-name')!.textContent === name)!;
const reason = (button: Element) => document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent;
const press = (target: HTMLElement) => act(async () => target.click());
const openMenu = () => press(menuButton()!);
const newButton = () => header().querySelector<HTMLButtonElement>('button[aria-label="New conversation"]');
const everyNew = () => app!.host.querySelectorAll('button[aria-label="New conversation"]');
const viewTab = (name: string) => [...app!.host.querySelectorAll<HTMLButtonElement>('.room-tabs button')]
  .find((button) => button.textContent === name)!;
const inDialog = (name: string) => [...dialog()!.querySelectorAll('button')].find((button) => button.textContent === name)!;
const yammyButton = () => app!.host.querySelector<HTMLButtonElement>('.yammy-button')!;

it('keeps the menu button at the right end of a room header, a new conversation left of it, and lists the actions in order', async () => {
  await open();
  for (const tab of ['Chat', 'Sketch', 'Showcase', 'Live']) {
    await press(viewTab(tab));
    expect(header().lastElementChild).toBe(menuButton());
    // An older server has no tabs: the plus that follows them stands here, in the chat too.
    const place = menuButton()!.previousElementSibling!;
    expect(place.contains(viewTab(tab))).toBe(true);
    expect(place.lastElementChild).toBe(newButton());
    expect(everyNew()).toHaveLength(1);
    expect(newButton()!.classList.contains('tool')).toBe(true);
    // A long project name gives way to the buttons.
    expect(header().querySelector('h1')!.className).toContain('truncate');
  }
  expect(menuButton()!.className).toContain('tool ml-auto');
  expect(readFileSync('src/theme.css', 'utf8')).toMatch(/^ *\.tool \{ @apply [^;]*size-\(--size-target\)/m);
  await openMenu();
  expect(title()).toBe('Room menu');
  expect(rows()).toEqual(ALL);
});

it('has no menu button in the lobby', async () => {
  await open();
  await app!.open({ stream: lobbyStream });
  expect(menuButton()).toBeNull();
  expect(newButton()).not.toBeNull();
});

// The server's allow-list names a new conversation of every room in scope (test/publish-external-allow.test.mjs).
it('lists only what an external session may do and keeps its button for a new conversation', async () => {
  await open(EXTERNAL);
  expect(newButton()).not.toBeNull();
  await openMenu();
  expect(rows()).toEqual(['New conversation', 'Start Yammy', 'Past conversations']);
});

it('opens the inbox in a sheet of its own and returns the focus', async () => {
  await open();
  menuButton()!.focus();
  await openMenu();
  expect(document.activeElement).toBe(dialog());
  await press(row('Inbox'));
  expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(title()).toBe('Inbox');
  expect(document.activeElement).toBe(dialog());
  await press(inDialog('Close'));
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(menuButton());
});

it('opens the Yammy sheet of the room from its other views and returns the focus', async () => {
  await open();
  await press(viewTab('Sketch'));
  menuButton()!.focus();
  await openMenu();
  await press(row('Start Yammy'));
  expect(viewTab('Chat').getAttribute('aria-pressed')).toBe('true');
  expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(title()).toBe('Yammy');
  expect(app!.frames()).toEqual([{ type: 'setup', request: expect.any(Number) }]);
  await press(inDialog('Close'));
  expect(document.activeElement).toBe(menuButton());
});

// Turning the room to its chat mounts it anew: a room that shows its chat already must stay as it is.
it.each([
  ['with one conversation', () => ({})],
  ['with tabs', () => ({ answers: conversations() })],
])('keeps the chat mounted and returns the focus to the button above the input box %s', async (_name, options) => {
  await open(options());
  const opener = yammyButton();
  opener.focus();
  await press(opener);
  expect(title()).toBe('Yammy');
  expect(document.activeElement).toBe(dialog());
  await press(inDialog('Close'));
  expect(dialog()).toBeNull();
  expect(yammyButton()).toBe(opener);
  expect(document.activeElement).toBe(opener);

  // The menu's row, from the chat, leaves it mounted too.
  menuButton()!.focus();
  await openMenu();
  await press(row('Start Yammy'));
  await press(inDialog('Close'));
  expect(yammyButton()).toBe(opener);
  expect(document.activeElement).toBe(menuButton());
});

it.each(['Chat', 'Sketch', 'Showcase', 'Live'])('starts a new conversation from the header of the %s view and shows the chat', async (view) => {
  await open();
  await press(viewTab(view));
  await press(newButton()!);
  expect(dialog()).toBeNull();
  expect(viewTab('Chat').getAttribute('aria-pressed')).toBe('true');
  expect(app!.post.mock.calls).toEqual([['/api/rooms/sample/conversation', {}]]);
});

it('opens the past conversations and the chosen one as a tab in the chat', async () => {
  const server = conversationServer([lobbyStream, roomView.stream]);
  await open({ answers: conversations(server) });
  app!.post.mockImplementation(async (path, body) => server.post(path, body as Record<string, unknown>));
  await press(viewTab('Sketch'));
  await openMenu();
  await press(row('Past conversations'));
  expect(title()).toBe('Past conversations');
  expect([...dialog()!.querySelectorAll('.past-title')].map((name) => name.textContent)).toEqual(['Old', 'Open']);
  await press(dialog()!.querySelector<HTMLButtonElement>('.past-list button')!);
  expect(dialog()).toBeNull();
  expect(viewTab('Chat').getAttribute('aria-pressed')).toBe('true');
  expect([...app!.host.querySelectorAll('.message-list article')].map((message) => message.textContent))
    .toContain('Long ago');
  const tabs = [...app!.host.querySelectorAll('.conversation-tabs [role="tab"]')];
  expect(tabs.map((tab) => [tab.querySelector('.tab-title')!.textContent, tab.getAttribute('aria-selected')]))
    .toEqual([['Open', 'false'], ['Old', 'true']]);
  expect(app!.post.mock.calls).toEqual([[expect.stringMatching(/^\/api\/rooms\/sample\/conversations\/[^/]+$/), { open: true }]]);
});

it('dims Yammy with the reason of its own button while the room works', async () => {
  await open();
  await app!.frame({ type: 'start', text: 'work' });
  await openMenu();
  expect(row('Start Yammy').getAttribute('aria-disabled')).toBe('true');
  expect(reason(row('Start Yammy'))).toBe(BUSY);
  expect(reason(row('Start Yammy'))).toBe(reason(yammyButton()));
  await press(row('Start Yammy'));
  expect(title()).toBe('Room menu');
  expect(app!.frames()).toEqual([]);
  // Work is no reason for a new conversation or the past ones.
  for (const button of [newButton()!, row('Past conversations')]) expect(button.hasAttribute('aria-disabled')).toBe(false);
});

it.each(['Sketch', 'Live'])('starts a new conversation from the menu in the %s view and shows the chat', async (view) => {
  await open({ answers: conversations() });
  await press(viewTab(view));
  await openMenu();
  await press(row('New conversation'));
  expect(dialog()).toBeNull();
  expect(viewTab('Chat').getAttribute('aria-pressed')).toBe('true');
  expect(app!.post.mock.calls).toEqual([['/api/rooms/sample/conversation', {}]]);
});

it.each([['a trusted device', {}], ['an external session', EXTERNAL.answers]])('has one new-conversation button in each view for %s: after the tabs, or in the header without them', async (_name, session) => {
  await open({ answers: { ...conversations(), ...session } });
  const inTabs = () => app!.host.querySelector('.tab-new button');
  for (const view of ['Sketch', 'Live']) {
    expect(newButton()).toBeNull();
    expect([...everyNew()]).toEqual([inTabs()]);
    await press(viewTab(view));
    expect(app!.host.querySelector('.tab-strip')).toBeNull();
    expect([...everyNew()]).toEqual([newButton()]);
    // Left of the menu button, after the switch. On larger text both move to a line of their own.
    const place = menuButton()!.previousElementSibling!;
    expect(place.classList.contains('heading-views')).toBe(true);
    expect(place.contains(viewTab(view))).toBe(true);
    expect([...place.querySelectorAll('button')].at(-1)).toBe(newButton());
    await press(viewTab('Chat'));
  }
  await press(viewTab('Live'));
  app!.post.mockClear();
  await press(newButton()!);
  expect(dialog()).toBeNull();
  expect(viewTab('Chat').getAttribute('aria-pressed')).toBe('true');
  expect(app!.post.mock.calls).toEqual([['/api/rooms/sample/conversation', {}]]);
  // The empty conversation is shown, and its button is the one after the tabs.
  expect(app!.host.querySelectorAll('.message-list article')).toHaveLength(0);
  expect([...everyNew()]).toEqual([inTabs()]);
});

it.each(['Sketch', 'Live'])('dims the header button of the %s view in a held room, with the reason', async (view) => {
  const kit = { state: 'older', installed: '1.2.0', server: '1.3.0' };
  await open({ answers: conversations(), rooms: [{ ...project, state: 'idle', status: '', kit }] });
  await press(viewTab(view));
  expect(newButton()!.getAttribute('aria-disabled')).toBe('true');
  expect(reason(newButton()!)).toContain('GUSTA 1.2.0 is older');
  await press(newButton()!);
  expect(viewTab(view).getAttribute('aria-pressed')).toBe('true');
  expect(app!.post).not.toHaveBeenCalled();
});

it('scrolls the switch to the chosen view, in itself', async () => {
  const WIDTH = 50;
  const spies = [
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(WIDTH),
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(WIDTH * 2),
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
      return [...this.parentElement!.children].indexOf(this) * WIDTH;
    }),
  ];
  try {
    await open();
    const line = app!.host.querySelector('.room-tabs-line')!;
    expect(line.scrollLeft).toBe(0);
    await press(viewTab('Live'));
    expect(line.scrollLeft).toBe(125); // centred: 150 - (100 - 50) / 2. A browser stops at the end.
    await press(viewTab('Chat'));
    expect(line.scrollLeft).toBe(0);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

it('dims a new conversation with the reason while the connection is lost', async () => {
  await open();
  await app!.connect('lost');
  await openMenu();
  expect(row('New conversation').getAttribute('aria-disabled')).toBe('true');
  expect(reason(row('New conversation'))).toContain('Connection lost');
  await press(inDialog('Close'));
  expect(newButton()!.getAttribute('aria-disabled')).toBe('true');
  expect(reason(newButton()!)).toContain('Connection lost');
  await press(newButton()!);
  expect(dialog()).toBeNull();
  expect(app!.post).not.toHaveBeenCalled();
});

it('speaks Korean', async () => {
  await open({ language: 'ko' });
  await press(header().querySelector<HTMLButtonElement>('[aria-label="작업방 메뉴"]')!);
  expect(title()).toBe('작업방 메뉴');
  expect(rows()).toEqual(['새 대화', '프로젝트 설정', '학습된 기본값', 'Inbox', 'Yammy 맡기기', '지난 대화']);
  await press(row('Inbox'));
  expect(title()).toBe('Inbox');
  expect([...dialog()!.querySelectorAll('[aria-pressed]')].map((button) => button.textContent))
    .toEqual(['전체', '답 대기', '보류', '결정', '제안']);
});
