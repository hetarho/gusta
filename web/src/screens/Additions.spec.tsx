import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { mountAccounts } from '../features/accounts/fixture';
import { mount } from '../test/harness';

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
});

const definition = (parts: Record<string, unknown>[], actions = {}) => ({
  format: 1, catalog: 1, id: 'status', title: 'Status',
  parts: [{ id: 'root', part: 'column', children: parts.map((_, index) => `p${index}`) },
    ...parts.map((part, index) => ({ id: `p${index}`, ...part }))],
  actions,
});
const screen = (id: string, title: string, parts: Record<string, unknown>[] = [], actions = {}) =>
  ({ id, title, definition: definition(parts, actions) });
const answers = (screens: unknown[], additions: unknown[] = []) =>
  ({ '/api/owner/screens': { screens }, '/api/owner/additions': { additions } });
const rows = () => [...app!.host.querySelectorAll('.room-row strong')].map(({ textContent }) => textContent);
const heading = () => app!.host.querySelector('h1')!.textContent;
/** The exit animation of a view ends a frame later. */
const gone = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

it('lists the owner’s screens after the rooms in the server’s order', async () => {
  app = await mount({ answers: answers([screen('b', 'Beta'), screen('a', 'Alpha')]) });
  expect(rows()).toEqual(['Lobby', 'Sample project', 'Beta', 'Alpha']);
});

it.each([['the server has none', answers([])], ['the route is absent', {}]])('lists no screen when %s', async (_, given) => {
  app = await mount({ answers: given });
  expect(rows()).toEqual(['Lobby', 'Sample project']);
});

it('draws an opened screen with the rooms, goes back and follows its links', async () => {
  app = await mount({ answers: answers([
    screen('status', 'Status', [
      { part: 'text', text: { source: 'rooms', path: '/0/name' } },
      { part: 'link', label: 'Missing room', target: 'room:none' },
      { part: 'link', label: 'Missing screen', target: 'screen:none' },
      { part: 'link', label: 'Next', target: 'screen:next' },
    ]),
    screen('next', 'Next screen', [{ part: 'link', label: 'Room', target: 'room:sample' }]),
  ]) });
  await app.click('▦Status›');
  expect(heading()).toBe('Status');
  expect(app.host.querySelector('.conversation p')!.textContent).toBe('Sample project');
  await app.click('Back to rooms');
  await gone(); // The history entry and then the exit animation.
  expect(app.store.getState().view).toBeNull();

  await app.click('▦Status›');
  await app.click('Missing room');
  await app.click('Missing screen');
  expect(app.store.getState().view).toMatchObject({ screenId: 'status' });
  await app.click('Next');
  await gone();
  expect(heading()).toBe('Next screen');
  await app.click('Room');
  await gone();
  expect(app.store.getState().view).toMatchObject({ id: 'sample', stream: 'room:sample' });
});

it.each([['lobby', 'Lobby'], ['accounts', 'Accounts'], ['settings', 'Settings']])('opens %s from a link', async (target, title) => {
  app = await mount({ answers: answers([screen('status', 'Status', [{ part: 'link', label: 'Go', target }])]) });
  await app.click('▦Status›');
  await app.click('Go');
  await gone();
  expect(heading()).toBe(title);
});

it('sends a button’s request to the lobby and opens it, unless the lobby is answering or the connection is lost', async () => {
  app = await mount({ answers: answers([
    screen('status', 'Status', [{ part: 'button', label: 'Check', action: 'check' }], { check: { request: 'Check the build' } }),
  ]) });
  await app.click('▦Status›');
  await app.frame({ type: 'start', text: 'Hi' }, 'lobby');
  expect(app.button('Check')!.disabled).toBe(true);
  await app.frame({ type: 'answer', text: 'Hello' }, 'lobby');
  expect(app.button('Check')!.disabled).toBe(false);

  await app.click('Check');
  await gone();
  expect(app.frames()).toEqual([{ type: 'send', text: 'Check the build' }]);
  expect(app.post.mock.calls[0]![0]).toBe('/api/lobby/frame');
  expect(app.store.getState().view).toEqual({ stream: 'lobby' });
  expect(heading()).toBe('Lobby');
});

it('disables a button while the connection is lost, and reads the screens again once it is back', async () => {
  const view = await mountAccounts();
  app = view as unknown as typeof app;
  const served = view.get.getMockImplementation()!;
  view.get.mockImplementation(async (path) => path === '/api/owner/screens'
    ? { screens: [screen('status', 'Status', [{ part: 'button', label: 'Check', action: 'check' }], { check: { request: 'x' } })] }
    : served(path));
  await view.home();
  await view.connect('lost');
  await view.connect('online');
  await gone();
  await view.click('▦Status›');
  expect(view.button('Check')!.disabled).toBe(false);
  await view.connect('lost');
  expect(view.button('Check')!.disabled).toBe(true);
});

it('lists each addition with its purpose and marks one that is switched off', async () => {
  app = await mount({ answers: answers([], [
    { name: 'Status screen', purpose: 'Shows the rooms', off: false },
    { name: 'Old theme', purpose: 'Warmer colours', off: true },
  ]) });
  await app.click('Settings');
  await app.click('Additions');
  await gone();
  expect(heading()).toBe('Additions');
  const items = [...app.host.querySelectorAll('li.chat-card')];
  expect(items.map((item) => [...item.children].map(({ textContent }) => textContent))).toEqual([
    ['Status screen', 'Shows the rooms'],
    ['Old theme', 'Warmer colours', 'Switched off'],
  ]);
});

it('says that there is no addition, or that the list could not be read and reads it again', async () => {
  const given: Record<string, unknown> = { '/api/owner/additions': {} };
  app = await mount({ answers: given });
  await app.click('Settings');
  await app.click('Additions');
  await gone();
  expect(app.host.querySelector('[role="alert"]')!.textContent).toBe('Could not load the additions.');
  given['/api/owner/additions'] = { additions: [] };
  await app.click('Try again');
  expect(app.host.querySelector('[role="alert"]')).toBeNull();
  expect(app.host.querySelector('.chat-scroll')!.textContent).toBe('No additions yet.');
});

it('draws the built-in screens as before, whatever the screen list holds', async () => {
  app = await mount({ answers: answers([screen('settings', 'Not the settings'), screen('lobby', 'Not the lobby')]) });
  await app.click('Settings');
  expect(heading()).toBe('Settings');
  expect(app.host.querySelector('[aria-label="Language"]')).not.toBeNull();
  await app.open({ stream: 'lobby' });
  await gone();
  expect(heading()).toBe('Lobby');
  expect(app.host.querySelector('.composer')).not.toBeNull();
});
