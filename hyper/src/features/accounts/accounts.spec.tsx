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
  app = await mountAccounts({ accounts: [account] });
  const list = app.get.getMockImplementation()!;
  app.get.mockImplementation(async (path: string) => {
    if (!path.startsWith(`${state}?after=`)) return list(path);
    const after = Number(path.split('=')[1]);
    return { lines: relay.lines.slice(after), next: relay.lines.length, state: relay.state };
  });
  app.post.mockImplementation(async (path: string) => path.endsWith('/sign-in') ? { id: 'relay-1' } : {});
});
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
