import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HttpError } from '../../api/transport';
import { mountAccounts } from './fixture';
import { SIGN_IN_POLL_MS } from './relay';

const account = { tool: 'claude', label: 'work', identifier: null, loggedIn: false, usage: null };
const state = '/api/sign-ins/relay-1';

let app: Awaited<ReturnType<typeof mountAccounts>>;
let visibility: DocumentVisibilityState;
/** What the server has relayed so far, and how the relay stands. */
let relay: { lines: string[]; state: string };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  relay = { lines: [], state: 'running' };
  await mount([account]);
});

async function mount(accounts: unknown[]) {
  app = await mountAccounts({ accounts });
  const list = app.get.getMockImplementation()!;
  app.get.mockImplementation(async (path: string) => {
    if (!path.startsWith(`${state}?after=`)) return list(path);
    const after = Number(path.split('=')[1]);
    return { lines: relay.lines.slice(after), next: relay.lines.length, state: relay.state };
  });
  app.post.mockImplementation(async (path: string) => path.endsWith('/sign-in') ? { id: 'relay-1' } : {});
}
afterEach(async () => {
  await app.unmount();
  delete (document as { visibilityState?: unknown }).visibilityState;
  vi.useRealTimers();
});

const open = () => app.click('Sign in Claude work');
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(SIGN_IN_POLL_MS); });
const polls = () => app.get.mock.calls.map(([path]) => path).filter((path) => path.startsWith(state));
const show = (next: DocumentVisibilityState) => act(async () => {
  visibility = next;
  document.dispatchEvent(new Event('visibilitychange'));
});
const lines = () => [...app.host.querySelectorAll('[role="log"] p')].map((line) => line.textContent);

it('shows the relayed lines as text and links only whole https addresses', async () => {
  relay.lines = ['Open https://sign.example/a?code=1 to continue', '<b>bold</b> http://plain.example (https://wrapped.example) https://'];
  await open();
  expect(app.post).toHaveBeenCalledExactlyOnceWith('/api/accounts/claude/work/sign-in', {});
  expect(lines()).toEqual(relay.lines);
  expect(app.host.querySelector('[role="log"] b')).toBeNull();
  const links = [...app.host.querySelectorAll('[role="log"] a')];
  expect(links.map((link) => [link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]))
    .toEqual([['https://sign.example/a?code=1', '_blank', 'noopener noreferrer']]);
});

it('polls from the last position while the page is visible and the connection is up', async () => {
  relay.lines = ['first'];
  await open();
  expect(polls().at(-1)).toBe(`${state}?after=0`);
  relay.lines.push('second');
  await tick();
  expect(polls().at(-1)).toBe(`${state}?after=1`);
  expect(lines()).toEqual(['first', 'second']);

  await show('hidden');
  let count = polls().length;
  await tick();
  await tick();
  expect(polls()).toHaveLength(count);
  await show('visible');
  expect(polls()).toHaveLength(count + 1);

  await app.connect('lost');
  count = polls().length;
  await tick();
  await tick();
  expect(polls()).toHaveLength(count);
  await app.connect('online');
  expect(polls().at(-1)).toBe(`${state}?after=2`);
  expect(lines()).toEqual(['first', 'second']);

  // A failed request is asked again.
  app.get.mockRejectedValueOnce(new TypeError('offline'));
  await tick();
  count = polls().length;
  await tick();
  expect(polls()).toHaveLength(count + 1);
});

it('sends one typed line and clears the field', async () => {
  await open();
  expect(app.field().getAttribute('autocomplete')).toBe('off');
  await app.type('input[name="line"]', 'one-time-code');
  await app.click('Send');
  expect(app.post).toHaveBeenLastCalledWith(`${state}/input`, { text: 'one-time-code' });
  expect(app.host.querySelector<HTMLInputElement>('input[name="line"]')!.value).toBe('');

  app.post.mockRejectedValueOnce(new HttpError(409, { error: 'The sign-in has ended.' }));
  await app.type('input[name="line"]', 'again');
  await app.click('Send');
  expect(app.dialog()!.querySelector('[role="alert"]')!.textContent).toBe('The sign-in has ended.');
});

it.each([
  ['signed-in', 'status', 'Sign-in finished.'],
  ['failed', 'alert', 'Sign-in failed. Start it again.'],
  ['cancelled', 'alert', 'Sign-in was cancelled. Start it again.'],
])('closes on %s, says so on the row and reads the accounts again', async (final, role, text) => {
  await open();
  app.server.accounts = [{ ...account, identifier: 'owner@example.test' }];
  relay.state = final;
  await tick();
  expect(app.dialog()).toBeNull();
  expect(app.host.querySelector(`li [role="${role}"]`)!.textContent).toBe(text);
  expect(app.host.querySelector('li')!.textContent).toContain('owner@example.test');
  const count = polls().length;
  await tick();
  expect(polls()).toHaveLength(count);
  expect(app.del).not.toHaveBeenCalled();
});

it('closes when the server no longer has the relay', async () => {
  await open();
  app.get.mockRejectedValueOnce(new HttpError(404, { error: 'No such sign-in.' }));
  await tick();
  expect(app.dialog()).toBeNull();
  expect(app.host.querySelector('li [role="alert"]')!.textContent).toBe('No such sign-in.');
});

it('cancels the relay when the panel is closed or the view is left, and forgets the typed line', async () => {
  await open();
  expect(app.del).not.toHaveBeenCalled();
  await app.type('input[name="line"]', 'half-typed');
  await app.click('Cancel');
  expect(app.del).toHaveBeenCalledExactlyOnceWith(state);
  expect(app.dialog()).toBeNull();
  const count = polls().length;
  await tick();
  expect(polls()).toHaveLength(count);

  await open();
  expect(app.host.querySelector<HTMLInputElement>('input[name="line"]')!.value).toBe('');
  app.del.mockClear();
  // The view leaves after its exit animation, which needs the real timers.
  vi.useRealTimers();
  await app.home();
  await vi.waitFor(() => expect(app.del).toHaveBeenCalledExactlyOnceWith(state));
});

it('shows the refusal when a sign-in cannot start', async () => {
  app.post.mockRejectedValueOnce(new HttpError(409, { error: 'A sign-in is already running.' }));
  await open();
  expect(app.dialog()).toBeNull();
  expect(app.host.querySelector('li [role="alert"]')!.textContent).toBe('A sign-in is already running.');
});

it('shows sign-in in progress until the server refuses it', async () => {
  let reject!: (error: Error) => void;
  app.post.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await open();
  const button = app.button('Sign in Claude work')!;
  expect(button.disabled).toBe(true);
  expect(button.textContent).toContain('In progress');
  expect(app.dialog()).toBeNull();
  await act(async () => reject(new HttpError(409, { error: 'Sign-in unavailable.' })));
  expect(button.disabled).toBe(false);
  expect(app.host.querySelector('li [role="alert"]')!.textContent).toBe('Sign-in unavailable.');
});

it('keeps a pending removal visible and restores it after refusal', async () => {
  let reject!: (error: Error) => void;
  app.del.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await app.click('Remove Claude work');
  await app.answer('Remove');
  const row = app.host.querySelector('li')!;
  expect(row.classList.contains('text-muted')).toBe(true);
  const pending = app.dialog()!.querySelector<HTMLButtonElement>('[aria-busy="true"]')!;
  expect(pending.disabled).toBe(true);
  expect(pending.textContent).toContain('In progress');
  await act(async () => reject(new HttpError(409, { error: 'Account is in use.' })));
  expect(row.classList.contains('text-muted')).toBe(false);
  expect(app.dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Account is in use.');
});

it('keeps an added account label while the request is pending and after refusal', async () => {
  let reject!: (error: Error) => void;
  app.post.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await app.type('form input', 'second');
  await app.click('Add');
  const pending = app.host.querySelector<HTMLButtonElement>('form [aria-busy="true"]')!;
  expect(pending.disabled).toBe(true);
  expect(pending.textContent).toContain('In progress');
  expect(app.host.querySelectorAll('li')).toHaveLength(1);
  await act(async () => reject(new HttpError(409, { error: 'Label unavailable.' })));
  expect(app.host.querySelector<HTMLInputElement>('form input')!.value).toBe('second');
  expect(app.host.querySelector('form [role="alert"]')!.textContent).toBe('Label unavailable.');
});

// An account with two sign-ins (ARCH-16): the lobby's is signed in, the rooms' is not.
const twoSides = (rooms: object = {}, lobby: object = {}) => ({
  tool: 'agy', label: 'work', identifier: 'owner@lobby.example', loggedIn: true, usage: null,
  sides: {
    lobby: { signedIn: true, identifier: 'owner@lobby.example', ...lobby },
    rooms: { signedIn: false, identifier: null, ...rooms },
  },
});
const mountTwoSides = async (...sides: object[]) => {
  await app.unmount();
  await mount([twoSides(...sides)]);
};
const line = (side: string) => app.host.querySelector<HTMLElement>(`[role="group"][aria-label="Antigravity work ${side}"]`)!;

it('draws an account with two sign-ins as one card with a line for the lobby and one for rooms', async () => {
  await mountTwoSides();
  expect(app.host.querySelectorAll('li.chat-card')).toHaveLength(1);
  expect(line('Lobby').textContent).toContain('Lobby Signed in');
  expect(line('Rooms').textContent).toContain('Rooms Signed out');
  expect(line('Lobby').querySelector('.sign-in-state')!.getAttribute('data-state')).toBe('in');
  expect(line('Rooms').querySelector('.sign-in-state')!.getAttribute('data-state')).toBe('out');
  // The lines report different identifiers, so each has its own.
  expect(line('Lobby').textContent).toContain('owner@lobby.example');
  expect(line('Rooms').textContent).not.toContain('owner@lobby.example');
  // One Remove for the account, and a sign-in button on each line.
  const names = [...app.host.querySelectorAll('li.chat-card button')].map((button) => button.getAttribute('aria-label'));
  expect(names).toEqual(['Sign in Antigravity work Lobby', 'Sign in Antigravity work Rooms', 'Remove Antigravity work']);
});

it('starts the sign-in of the line that was pressed', async () => {
  await mountTwoSides();
  await app.click('Sign in Antigravity work Rooms');
  expect(app.post).toHaveBeenCalledExactlyOnceWith('/api/accounts/agy/work/sign-in', { side: 'rooms' });
  expect(app.dialog()!.getAttribute('aria-label')).toBe('Sign in · Antigravity work · Rooms');
  // What it came to stands on that line alone.
  relay.state = 'failed';
  await tick();
  expect(line('Rooms').querySelector('[role="alert"]')!.textContent).toBe('Sign-in failed. Start it again.');
  expect(line('Lobby').querySelector('[role="alert"]')).toBeNull();
  await app.click('Sign in Antigravity work Lobby');
  expect(app.post).toHaveBeenLastCalledWith('/api/accounts/agy/work/sign-in', { side: 'lobby' });
});

it('says on a signed-out line where the account cannot be used', async () => {
  await mountTwoSides();
  expect(line('Rooms').textContent).toContain('Not signed in for rooms: rooms cannot use this account.');
  expect(line('Lobby').textContent).not.toContain('cannot use this account');
  await mountTwoSides({ signedIn: true }, { signedIn: false });
  expect(line('Lobby').textContent).toContain('Not signed in for the lobby: the lobby cannot use this account.');
  expect(line('Rooms').textContent).not.toContain('cannot use this account');
});

it('shows the identifier once when both sign-ins report the same one', async () => {
  await mountTwoSides({ signedIn: true, identifier: 'owner@lobby.example' });
  expect(app.host.querySelector('li.chat-card')!.textContent!.split('owner@lobby.example')).toHaveLength(2);
  expect(line('Lobby').textContent).toBe('Lobby Signed inSign in');
});

it('draws an account without two sign-ins as before', async () => {
  await app.unmount();
  await mount([{ ...account, identifier: 'owner@one.example', sides: null }]);
  expect(app.host.querySelector('li.chat-card [role="group"]')).toBeNull();
  expect(app.host.querySelector('li.chat-card')!.textContent).toBe('Claude workowner@one.exampleSigned outSign inRemove');
});
