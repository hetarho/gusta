import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { conversationServer } from '../../api/conversations.fake';
import { lobbyStream } from '../../api/transport';
import { mount, roomView } from '../../test/harness';

const ALL = ['Project settings', 'Inbox', 'Start Yammy', 'New conversation', 'Past conversations'];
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
function conversations() {
  const server = conversationServer([lobbyStream, roomView.stream]);
  server.add(roomView.stream, [['Open', 'One']]);
  const old = server.add(roomView.stream, [['Old', 'Long ago']], false);
  // Without the lobby's list the client takes the server for one with one conversation per place.
  const paths = ['/api/lobby/conversations?open=1', '/api/rooms/sample/conversations?open=1', '/api/rooms/sample/conversations',
    `/api/rooms/sample/conversations/${old}`];
  return Object.fromEntries(paths.map((path) => [path, server.get(path)]));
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
const viewTab = (name: string) => [...app!.host.querySelectorAll<HTMLButtonElement>('.room-tabs button')]
  .find((button) => button.textContent === name)!;
const inDialog = (name: string) => [...dialog()!.querySelectorAll('button')].find((button) => button.textContent === name)!;
const yammyButton = () => app!.host.querySelector<HTMLButtonElement>('.yammy-button')!;

it('keeps one square menu button at the right end of a room header and lists the actions in order', async () => {
  await open();
  for (const tab of ['Chat', 'Previews', 'Progress']) {
    await press(viewTab(tab));
    expect(header().lastElementChild).toBe(menuButton());
    expect(header().querySelector('[aria-label="New conversation"]')).toBeNull();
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
  expect(header().querySelector('[aria-label="New conversation"]')).not.toBeNull();
});

it('lists only what an external session may do', async () => {
  await open(EXTERNAL);
  await openMenu();
  expect(rows()).toEqual(['Start Yammy', 'New conversation', 'Past conversations']);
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
  await press(viewTab('Previews'));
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

it('starts a new conversation and shows the chat', async () => {
  await open();
  await press(viewTab('Progress'));
  await openMenu();
  await press(row('New conversation'));
  expect(dialog()).toBeNull();
  expect(viewTab('Chat').getAttribute('aria-pressed')).toBe('true');
  expect(app!.post.mock.calls).toEqual([['/api/rooms/sample/conversation', {}]]);
});

it('opens the past conversations and shows the chosen one in the chat', async () => {
  await open({ answers: conversations() });
  await press(viewTab('Previews'));
  await openMenu();
  await press(row('Past conversations'));
  expect(title()).toBe('Past conversations');
  expect([...dialog()!.querySelectorAll('.past-title')].map((name) => name.textContent)).toEqual(['Old', 'Open']);
  await press(dialog()!.querySelector<HTMLButtonElement>('.past-list button')!);
  expect(dialog()).toBeNull();
  expect(viewTab('Chat').getAttribute('aria-pressed')).toBe('true');
  expect([...app!.host.querySelectorAll('.message-list article')].map((message) => message.textContent))
    .toContain('Long ago');
  expect(app!.post).not.toHaveBeenCalled();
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
  for (const name of ['New conversation', 'Past conversations']) expect(row(name).hasAttribute('aria-disabled')).toBe(false);
});

it('dims a new conversation with the reason while the connection is lost', async () => {
  await open();
  await app!.connect('lost');
  await openMenu();
  expect(row('New conversation').getAttribute('aria-disabled')).toBe('true');
  expect(reason(row('New conversation'))).toContain('Connection lost');
  await press(row('New conversation'));
  expect(title()).toBe('Room menu');
  expect(app!.post).not.toHaveBeenCalled();
});

it('speaks Korean', async () => {
  await open({ language: 'ko' });
  await press(header().querySelector<HTMLButtonElement>('[aria-label="작업방 메뉴"]')!);
  expect(title()).toBe('작업방 메뉴');
  expect(rows()).toEqual(['프로젝트 설정', 'Inbox', 'Yammy 맡기기', '새 대화', '지난 대화']);
  await press(row('Inbox'));
  expect(title()).toBe('Inbox');
  expect([...dialog()!.querySelectorAll('[aria-pressed]')].map((button) => button.textContent))
    .toEqual(['전체', '답 대기', '보류', '결정', '제안']);
});
