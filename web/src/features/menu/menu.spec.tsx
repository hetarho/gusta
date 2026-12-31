import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { conversationServer } from '../../api/conversations.fake';
import { lobbyStream } from '../../api/transport';
import { mount, project, roomView } from '../../test/harness';

const ALL = ['Project settings', 'Learned defaults', 'Inbox'];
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
const pastButton = () => header().querySelector<HTMLButtonElement>('button[aria-label^="Past conversations"]');
const press = (target: HTMLElement) => act(async () => target.click());
const openMenu = () => press(menuButton()!);
const newButton = () => header().querySelector<HTMLButtonElement>('button[aria-label="New conversation"]');
const everyNew = () => app!.host.querySelectorAll('button[aria-label="New conversation"]');
const viewTab = (name: string) => [...app!.host.querySelectorAll<HTMLButtonElement>('.room-tabs button')]
  .find((button) => button.textContent === name)!;
const inDialog = (name: string) => [...dialog()!.querySelectorAll('button')].find((button) => button.textContent === name)!;
const yammyButton = () => app!.host.querySelector<HTMLButtonElement>('.yammy-button')!;

it('keeps the menu button at the right end of a room header, the two conversation buttons left of it in the chat only, and lists three rows in order', async () => {
  await open();
  for (const tab of ['Sketch', 'Showcase', 'Status', 'Chat']) {
    await press(viewTab(tab));
    expect(header().lastElementChild).toBe(menuButton());
    const place = menuButton()!.previousElementSibling!;
    expect(place.contains(viewTab(tab))).toBe(true);
    if (tab === 'Chat') {
      // An older server has no tabs: what stands at the two ends of the tab line stands here.
      expect(newButton()!.parentElement).toBe(place);
      expect(place.lastElementChild!.contains(pastButton())).toBe(true);
      expect(everyNew()).toHaveLength(1);
      expect(newButton()!.classList.contains('tool')).toBe(true);
    } else {
      expect(everyNew()).toHaveLength(0);
      expect(pastButton()).toBeNull();
    }
    // A long project name gives way to the buttons.
    expect(header().querySelector('h1')!.className).toContain('truncate');
  }
  expect(menuButton()!.className).toContain('tool ml-auto');
  expect(readFileSync(join(import.meta.dirname, '../../theme.css'), 'utf8')).toMatch(/^ *\.tool \{ @apply [^;]*size-\(--size-target\)/m);
  await openMenu();
  expect(title()).toBe('Room menu');
  expect(rows()).toEqual(ALL);
});

it('has no menu button in the lobby', async () => {
  await open();
  await app!.open({ stream: lobbyStream });
  expect(menuButton()).toBeNull();
  expect(newButton()).not.toBeNull();
  expect(pastButton()).not.toBeNull();
});

// The server's allow-list names neither of the three rows (test/publish-external-allow.test.mjs).
it('has no menu button in an external session and keeps the two conversation buttons in the chat', async () => {
  await open(EXTERNAL);
  expect(menuButton()).toBeNull();
  expect(newButton()).not.toBeNull();
  expect(pastButton()).not.toBeNull();
  for (const view of ['Sketch', 'Showcase', 'Status']) {
    await press(viewTab(view));
    expect(everyNew()).toHaveLength(0);
    expect(pastButton()).toBeNull();
  }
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
});

it('starts a new conversation from the header of the Chat view and stays there', async () => {
  await open();
  await press(newButton()!);
  expect(dialog()).toBeNull();
  expect(viewTab('Chat').getAttribute('aria-pressed')).toBe('true');
  expect(app!.post.mock.calls).toEqual([['/api/rooms/sample/conversation', {}]]);
});

it('opens the past conversations from the header of a chat without a tab line and returns the focus', async () => {
  await open();
  pastButton()!.focus();
  await press(pastButton()!);
  expect(title()).toBe('Past conversations');
  // The server has no list: the sheet says so and does not wait for one.
  expect(dialog()!.querySelector('.past-list')!.textContent).toBe('This server keeps no list of past conversations.');
  expect(dialog()!.querySelector('[role="alert"], [role="status"]')).toBeNull();
  await press(inDialog('Close'));
  expect(document.activeElement).toBe(pastButton());
});

it('opens the past conversations from the end of the tab line, and the chosen one as a tab', async () => {
  const server = conversationServer([lobbyStream, roomView.stream]);
  await open({ answers: conversations(server) });
  app!.post.mockImplementation(async (path, body) => server.post(path, body as Record<string, unknown>));
  await press(app!.host.querySelector<HTMLButtonElement>('.tab-end button')!);
  expect(title()).toBe('Past conversations');
  expect([...dialog()!.querySelectorAll('.past-title')].map((name) => name.textContent)).toEqual(['Old', 'Open']);
  await press(dialog()!.querySelector<HTMLButtonElement>('.past-list button')!);
  expect(dialog()).toBeNull();
  expect(viewTab('Chat').getAttribute('aria-pressed')).toBe('true');
  // The answer has the line that tells what answered it below its text.
  expect([...app!.host.querySelectorAll('.message-list article')].map((message) => message.textContent))
    .toContain('Long agoclaude');
  const tabs = [...app!.host.querySelectorAll('.conversation-tabs [role="tab"]')];
  expect(tabs.map((tab) => [tab.querySelector('.tab-title')!.textContent, tab.getAttribute('aria-selected')]))
    .toEqual([['Open', 'false'], ['Old', 'true']]);
  expect(app!.post.mock.calls).toEqual([[expect.stringMatching(/^\/api\/rooms\/sample\/conversations\/[^/]+$/), { open: true }]]);
});

it.each([['a trusted device', {}], ['an external session', EXTERNAL.answers]])('has a new-conversation button in the Chat view only for %s: after the tabs', async (_name, session) => {
  await open({ answers: { ...conversations(), ...session } });
  const inTabs = () => app!.host.querySelector('.tab-new button');
  for (const view of ['Sketch', 'Showcase', 'Status']) {
    expect(newButton()).toBeNull();
    expect([...everyNew()]).toEqual([inTabs()]);
    await press(viewTab(view));
    expect(app!.host.querySelector('.tab-strip')).toBeNull();
    expect([...everyNew()]).toEqual([]);
    await press(viewTab('Chat'));
  }
  app!.post.mockClear();
  await press(inTabs() as HTMLButtonElement);
  expect(dialog()).toBeNull();
  expect(app!.post.mock.calls).toEqual([['/api/rooms/sample/conversation', {}]]);
  // The empty conversation is shown, with its one button after the tabs.
  expect(app!.host.querySelectorAll('.message-list article')).toHaveLength(0);
  expect([...everyNew()]).toEqual([inTabs()]);
});

it.each([['after the tabs', () => conversations()], ['in the header', () => ({})]])('dims the button of the Chat view %s in a held room, with the reason', async (_name, answers) => {
  const kit = { state: 'older', installed: '1.2.0', server: '1.3.0' };
  await open({ answers: answers(), rooms: [{ ...project, state: 'idle', status: '', kit }] });
  const button = () => everyNew()[0] as HTMLButtonElement;
  expect(everyNew()).toHaveLength(1);
  expect(button().getAttribute('aria-disabled')).toBe('true');
  expect(reason(button())).toContain('GUSTA 1.2.0 is older');
  await press(button());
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
    await press(viewTab('Status'));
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
  expect(rows()).toEqual(['프로젝트 설정', '학습된 기본값', 'Inbox']);
  await press(row('Inbox'));
  expect(title()).toBe('Inbox');
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Inbox를 읽지 못했습니다.');
});
