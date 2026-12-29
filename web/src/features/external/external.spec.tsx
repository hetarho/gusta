import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import type { External, ExternalRight, ExternalSession } from '../../api/external';
import { HttpError, type Connection, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';
import { mount, openSettings } from '../../test/harness';

const rooms = [
  { id: 'sample', name: 'Sample project', state: 'idle', status: '' },
  { id: 'other', name: 'Other project', state: 'idle', status: '' },
];
const off: External = { host: null, code: null, request: null, reconnects: [], rights: [], sessions: [] };
const on: External = { ...off, host: 'out.example.test' };
const session = (id: string, device: string): ExternalSession => ({
  id, device, projects: ['sample'], lobby: false,
  startedAt: new Date(2026, 0, 5, 9, 0).toISOString(), minutes: 30,
});

const right = (id: string, device: string): ExternalRight => ({
  id, device, projects: ['sample'], lobby: false, until: new Date(2026, 0, 6, 9, 30).toISOString(),
});

let server: External;
let app: { unmount: () => Promise<void> };

beforeEach(() => { server = structuredClone(on); });
afterEach(async () => {
  await app.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const sectionOf = (host: HTMLElement) => host.querySelector<HTMLElement>('[aria-label="External access"]')!;
const buttonsOf = (host: HTMLElement) => [...sectionOf(host).querySelectorAll('button')];
const lineOf = (host: HTMLElement, name: string) =>
  buttonsOf(host).find((element) => element.querySelector('.menu-text span')?.textContent === name);
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

// The harness answers no DELETE, so most cases mount the client on their own transport.
async function open() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  let connection!: (state: Connection) => void;
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/api/session') return { paired: true, language: 'en' };
    if (path === '/api/rooms') return rooms;
    if (path === '/api/external') return structuredClone(server);
    if (path === '/api/external/host') {
      return server.host ? { host: server.host, state: 'connected', steps: [] } : { host: '-', state: 'none', steps: [] };
    }
    throw new HttpError(404, null);
  });
  const post = vi.fn(async (_path: string, _body: unknown): Promise<unknown> => {
    const expiresAt = new Date(Date.now() + 2 * 60_000).toISOString();
    server = { ...server, code: { expiresAt }, request: null };
    return { code: '40213799', expiresAt };
  });
  const del = vi.fn(async (_path: string): Promise<unknown> => undefined);
  const setItem = vi.fn();
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'], del: del as Transport['del'],
    events: (_streams, _after, _onEvent, onState) => { connection = onState; onState('online'); return () => {}; },
  }, { getItem: () => null, setItem });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} />));
  const settings = () => openSettings({ host, store }, 'Connection');
  await settings();
  // An open sheet is over the card, so its buttons are the ones that can be pressed.
  const button = (name: string) => [...(dialog() ?? sectionOf(host)).querySelectorAll('button')]
    .find((element) => element.textContent === name);
  const view = {
    host, store, get, post, del, setItem, settings, button,
    section: () => sectionOf(host),
    text: () => sectionOf(host).textContent!,
    /** The box of the line that names it. */
    box: (name: string) => [...dialog()!.querySelectorAll('label')]
      .find((label) => label.textContent === name)!.querySelector('input')!,
    async click(name: string) {
      const target = button(name);
      if (!target) throw new Error(`There is no button "${name}".`);
      await act(async () => target.click());
    },
    async press(name: string) { await act(async () => view.box(name).click()); },
    sheet: () => dialog()!.textContent!,
    title: () => dialog()!.getAttribute('aria-label'),
    lineText: (name: string) => lineOf(host, name)?.textContent,
    /** Presses the line of the card that starts with this name. */
    async line(name: string) {
      const target = lineOf(host, name);
      if (!target) throw new Error(`There is no line "${name}".`);
      await act(async () => target.click());
    },
    async close() {
      await act(async () => dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    },
    /** The server says something else, and the client reads it. */
    async change(next: Partial<External>) {
      server = { ...server, ...next };
      await act(async () => store.externalActions.load());
    },
    connect: (state: Connection) => act(async () => connection(state)),
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
  app = view;
  return view;
}

/** The lines of the code and the requests: all but the one of the address, which a connected host name always has. */
const lines = (host: HTMLElement) => [...sectionOf(host).querySelectorAll('.menu-text')]
  .map((line) => [...line.children].map((part) => part.textContent)).filter(([name]) => name !== 'External address');
const asks = { id: 'r1', confirm: '582931', device: 'Chrome on Windows', projects: ['sample', 'other'], lobby: true, minutes: 60 };
const again = { id: 'q1', confirm: '104477', device: 'Safari on iPhone', projects: ['sample'], lobby: false, minutes: 240 };

it('asks the scope in a sheet, with the narrowest choices to start from', async () => {
  const view = await open();
  const issue = () => view.button('Make a code')!;
  const idle = () => [...dialog()!.querySelectorAll('[aria-pressed]')];
  const lobby = () => dialog()!.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(view.section().querySelectorAll('input, [aria-pressed], [role="switch"]')).toHaveLength(0);
  expect(view.button('Make a code')).toBeUndefined();

  await view.click('Allow external access');
  expect(view.title()).toBe('Allow external access');
  expect(issue().disabled).toBe(true);
  expect([...dialog()!.querySelectorAll('input')].map((input) => input.checked)).toEqual([false, false, false]);
  expect(lobby().getAttribute('aria-checked')).toBe('false');
  expect(idle().map((button) => button.textContent)).toEqual(['30 minutes', '1 hour', '4 hours', '8 hours', '24 hours']);
  expect(idle().map((button) => button.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false', 'false']);

  await view.press('Sample project');
  expect(issue().disabled).toBe(false);
  await view.press('Sample project');
  expect(issue().disabled).toBe(true);
  await view.press('Other project');
  await view.click('Make a code');
  expect(view.post).toHaveBeenLastCalledWith('/api/external/code', { projects: ['other'], lobby: false, minutes: 30 });

  // Each opening starts from the first choices, also while a code waits.
  await view.close();
  await view.click('Allow external access');
  expect(issue().disabled).toBe(true);
  await view.press('Sample project');
  await view.press('Every project');
  expect(view.box('Sample project').checked).toBe(false);
  expect(view.box('Sample project').disabled).toBe(true);
  await act(async () => lobby().click());
  await view.click('4 hours');
  await view.click('Make a code');
  expect(view.post).toHaveBeenLastCalledWith('/api/external/code', { projects: 'all', lobby: true, minutes: 240 });
});

/** Opens the sheet and makes a code for one project. */
async function makeCode(view: Awaited<ReturnType<typeof open>>) {
  await view.click('Allow external access');
  await view.press('Sample project');
  await view.click('1 hour');
  await view.click('Make a code');
  expect(view.sheet()).toContain('40213799');
}

it('turns the same sheet from the scope into the code and into the approval, and closes it with the answer', async () => {
  const view = await open();
  await view.click('Allow external access');
  const sheet = dialog();
  await view.close();
  expect(dialog()).toBeNull();
  await makeCode(view);
  const shown = dialog();
  expect(shown).not.toBe(sheet);
  expect([...shown!.querySelectorAll('p')].map((line) => line.textContent)).toEqual([
    '40213799', 'Enter it on the external page. It works once and expires in 2 min.',
    'Open this address on the other device', 'https://out.example.test', 'Scope: Sample project', 'Ends 1 hour after the last use.',
  ]);

  await view.change({ code: null, request: asks });
  expect(dialog()).toBe(shown);
  expect(document.activeElement).toBe(shown);
  expect(view.title()).toBe('A device asks to connect');
  expect([...shown!.querySelectorAll('p')].map((line) => line.textContent)).toEqual([
    '582931', 'Compare this number with the one on the external screen. Approve only if they match.', 'Chrome on Windows',
    'Scope: Sample project, Other project', 'The lobby’s conversation is readable.', 'Ends 1 hour after the last use.',
  ]);

  view.post.mockImplementationOnce(async () => { server.request = null; });
  await view.click('Approve');
  expect(view.post).toHaveBeenLastCalledWith('/api/external/requests/r1', { approve: true });
  expect(dialog()).toBeNull();
  expect(lines(view.host)).toEqual([]);
});

it('does not take the request of an earlier code for one of the new code', async () => {
  server.request = asks;
  const view = await open();
  // The list that the client holds is still the one from before the new code.
  let answer!: () => void;
  await view.click('Allow external access');
  await view.press('Sample project');
  view.get.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve(structuredClone(server)); }));
  await view.click('Make a code');
  expect(view.sheet()).toContain('40213799');
  await act(async () => answer());
  expect(view.sheet()).toContain('40213799');
  expect(lines(view.host)).toEqual([['Show the code again']]);
});

it('keeps an unused code behind a closed sheet and opens the same digits again', async () => {
  const view = await open();
  await makeCode(view);
  await view.close();
  expect(view.del).not.toHaveBeenCalled();
  expect(view.text()).not.toContain('40213799');
  expect(view.text()).toContain('It expires in 2 min.');
  await view.line('Show the code again');
  expect(view.sheet()).toContain('40213799');
  expect(view.post).toHaveBeenCalledOnce();
});

it('drops the digits at a cancel, the use, the expiry and on leaving the screen', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const view = await open();
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const gone = () => {
    expect(document.body.textContent).not.toContain('40213799');
    expect(lines(view.host)).toEqual([]);
  };

  await makeCode(view);
  expect(JSON.stringify(view.store.getState())).not.toContain('40213799');
  expect(JSON.stringify(view.setItem.mock.calls)).not.toContain('40213799');
  await view.click('Cancel the code');
  expect(view.del).toHaveBeenCalledExactlyOnceWith('/api/external/code');
  gone();
  // The choices stay, and nothing says that the time ran out.
  expect(view.box('Sample project').checked).toBe(true);
  expect(view.sheet()).not.toContain('The code expired.');

  // Used while the sheet is closed: the request is a line, and nothing opens.
  await view.click('Make a code');
  await view.close();
  await view.change({ code: null, request: asks });
  expect(document.body.textContent).not.toContain('40213799');
  expect(dialog()).toBeNull();
  expect(lines(view.host)).toEqual([['A device asks to connect', 'Chrome on Windows']]);
  await view.change({ request: null });

  // Expired while the sheet is closed.
  await makeCode(view);
  await view.close();
  await pass(60_000);
  expect(view.text()).toContain('It expires in 1 min.');
  await pass(60_000);
  gone();

  await makeCode(view);
  await view.close();
  // The view leaves after its exit animation, which needs the real timers.
  vi.useRealTimers();
  await act(async () => view.store.navigate(null));
  await vi.waitFor(() => expect(view.host.querySelector('[aria-label="External access"]')).toBeNull());
  await view.settings();
  gone();
});

it('says that a code expired and makes a new one with the same choices, also after the sheet was opened again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const view = await open();
  await makeCode(view);
  await view.close();
  await view.line('Show the code again');
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(view.sheet()).toContain('expires in 1 min');
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(view.sheet()).not.toContain('40213799');
  expect(dialog()!.querySelector('[role="status"]')!.textContent).toBe('The code expired.');
  expect(view.post).toHaveBeenCalledOnce();
  await view.click('Make a code');
  expect(view.post).toHaveBeenCalledTimes(2);
  expect(view.post).toHaveBeenLastCalledWith('/api/external/code', { projects: ['sample'], lobby: false, minutes: 60 });
  expect(view.sheet()).toContain('40213799');

  // Another trusted device cancelled it: the choices again, without a word of the time.
  await view.change({ code: null });
  expect(view.button('Make a code')!.disabled).toBe(false);
  expect(view.sheet()).not.toContain('The code expired.');
});

it('shows a request on the card as a line that opens it, a reconnection too, and never opens by itself', async () => {
  const view = await open();
  await view.change({ request: asks, reconnects: [again] });
  expect(dialog()).toBeNull();
  expect(lines(view.host)).toEqual([['A device asks to connect', 'Chrome on Windows'], ['A device asks to reconnect', 'Safari on iPhone']]);

  await view.line('A device asks to reconnect');
  expect(view.title()).toBe('A device asks to reconnect');
  expect([...dialog()!.querySelectorAll('p')].map((line) => line.textContent)).toEqual([
    '104477', 'Compare this number with the one on the external screen. Approve only if they match.', 'Safari on iPhone',
    'Scope: Sample project', 'The lobby’s conversation is not readable.', 'Ends 4 hours after the last use.',
  ]);
  view.post.mockImplementationOnce(async () => { server.reconnects = []; });
  await view.click('Refuse');
  expect(view.post).toHaveBeenLastCalledWith('/api/external/requests/q1', { approve: false });
  expect(dialog()).toBeNull();

  await view.line('A device asks to connect');
  expect(view.sheet()).toContain('582931');
  await view.close();

  // A request that comes while the scope is shown stays a line, and so does a reconnection while the code is shown.
  await view.change({ request: null });
  await view.click('Allow external access');
  await view.change({ request: asks });
  expect(view.button('Make a code')).toBeDefined();
  await view.press('Sample project');
  await view.click('Make a code');
  await view.change({ reconnects: [again] });
  expect(view.sheet()).toContain('40213799');
});

it('says that a request ended while it is shown, with nothing left to answer', async () => {
  server.request = asks;
  const view = await open();
  await view.line('A device asks to connect');
  await view.change({ request: null });
  expect(dialog()!.querySelector('[role="status"]')!.textContent).toBe('This request has ended.');
  expect(dialog()!.querySelectorAll('button')).toHaveLength(0);
});

it('closes the sheet when the host name is gone and does not bring it back with the next one', async () => {
  const view = await open();
  await view.click('Allow external access');
  await view.change({ host: null });
  expect(dialog()).toBeNull();
  await view.change({ host: 'out.example.test' });
  expect(dialog()).toBeNull();
});

const cards = (host: HTMLElement) => [...sectionOf(host).querySelectorAll('ul[aria-label="Active external sessions"] > li')];
const plain = (element: Element) => element.textContent!.replace(/\s+/g, ' ');

it('counts the devices that may reconnect in one line, whose sheet lists them and removes one or all', async () => {
  server.sessions = [session('s1', 'Chrome on Windows')];
  const view = await open();
  expect(view.text()).not.toContain('Devices that may reconnect');
  await view.change({ rights: [right('d1', 'Safari on iOS'), { ...right('d2', 'Firefox on Linux'), projects: ['sample', 'other'], lobby: true }] });
  expect(view.lineText('Devices that may reconnect')).toBe('Devices that may reconnect2›');
  expect(view.text()).not.toContain('Safari on iOS');

  await view.line('Devices that may reconnect');
  expect(view.title()).toBe('Devices that may reconnect');
  const rows = () => [...dialog()!.querySelectorAll('li')];
  expect([...rows()[0].querySelectorAll('p')].map(plain)).toEqual([
    'Safari on iOS', 'Sample project', 'The lobby’s conversation is not readable.', 'May reconnect until 1/6, 9:30 AM',
  ]);
  expect(rows()[1].textContent).toContain('Firefox on LinuxSample project, Other projectThe lobby’s conversation is readable.');

  let answer!: () => void;
  view.del.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve(undefined); }));
  await act(async () => rows()[0].querySelector('button')!.click());
  expect(view.del).toHaveBeenLastCalledWith('/api/external/rights/d1');
  expect(rows().map((row) => row.classList.contains('text-muted'))).toEqual([true, false]);
  expect([...dialog()!.querySelectorAll('button')].every((button) => button.disabled)).toBe(true);
  server.rights = [server.rights[1]];
  await act(async () => answer());
  expect(rows().map((row) => row.querySelector('p')!.textContent)).toEqual(['Firefox on Linux']);
  expect(document.activeElement).toBe(dialog());

  view.del.mockRejectedValueOnce(new HttpError(409, { error: 'Try later.' }));
  await view.click('Remove all');
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Try later.');

  server.rights = [];
  await view.click('Remove all');
  expect(view.del).toHaveBeenLastCalledWith('/api/external/rights');
  expect(dialog()).toBeNull();
  expect(view.text()).not.toContain('Devices that may reconnect');
  // It does not come back by itself with the next device, and the session is untouched.
  await view.change({ rights: [right('d3', 'Safari on iOS')] });
  expect(dialog()).toBeNull();
  expect(cards(view.host)).toHaveLength(1);
});

it('shows a session as a card of three lines and opens the cut ones by a press', async () => {
  server.sessions = [{ ...session('s1', 'Safari on iOS'), projects: ['sample', 'other'] },
    { ...session('s2', 'Firefox on Linux'), projects: 'all', lobby: true, minutes: 240 }];
  const view = await open();
  const body = () => cards(view.host)[0].querySelector('button')!;
  const three = (card: Element) => [...card.querySelector('button > span')!.children].map(plain);
  expect(three(cards(view.host)[0])).toEqual([
    'Safari on iOS', 'Sample project, Other project · Lobby not readable', 'Started 1/5, 9:00 AM · 30 minutes idle limit',
  ]);
  expect(three(cards(view.host)[1])).toEqual([
    'Firefox on Linux', 'Every project · Lobby readable', 'Started 1/5, 9:00 AM · 4 hours idle limit',
  ]);
  const cut = () => [...body().querySelectorAll('.truncate')].map((part) => part.textContent);
  expect(cut()).toContain('Sample project, Other project');
  expect(body().getAttribute('aria-expanded')).toBe('false');
  await act(async () => body().click());
  expect(body().getAttribute('aria-expanded')).toBe('true');
  expect(cut()).toEqual([]);
  expect(three(cards(view.host)[0])[1]).toBe('Sample project, Other project · Lobby not readable');
  await act(async () => body().click());
  expect(cut()).toContain('Sample project, Other project');
  expect(view.del).not.toHaveBeenCalled();
});

it('tells a phone or a tablet from a computer by the label', async () => {
  const labels = ['Safari on iOS', 'Chrome on Android', 'my IPAD', 'Mobile Safari', 'a tablet', 'Safari on macOS', 'Automobile', 'Unknown browser'];
  server.sessions = labels.map((label, at) => session(`s${at}`, label));
  const view = await open();
  expect(cards(view.host).map((card) => card.querySelector('svg')!.getAttribute('data-device')))
    .toEqual([...Array(5).fill('handheld'), ...Array(3).fill('computer')]);
});

it('counts the active sessions, ends one, and ends all from two on', async () => {
  server.sessions = [session('s1', 'Safari on iOS'), session('s2', 'Firefox on Linux'), session('s3', 'Chrome on Windows')];
  const view = await open();
  const count = () => view.section().querySelector('strong')!.textContent;
  expect(count()).toBe('External access3 active');
  const end = (at: number) => act(async () => [...cards(view.host)[at].querySelectorAll('button')].at(-1)!.click());

  server.sessions = server.sessions.slice(1);
  await end(0);
  expect(view.del).toHaveBeenLastCalledWith('/api/external/sessions/s1');
  expect(count()).toBe('External access2 active');

  let answer!: () => void;
  view.del.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve(undefined); }));
  await view.click('End all');
  expect(view.del).toHaveBeenLastCalledWith('/api/external/sessions');
  expect(cards(view.host).map((card) => card.classList.contains('text-muted'))).toEqual([true, true]);
  server.sessions = [];
  await act(async () => answer());
  expect(count()).toBe('External access0 active');
  expect(view.text()).toContain('No active external sessions.');

  await view.change({ sessions: [session('s4', 'Safari on iOS')] });
  expect(view.button('End')).toBeDefined();
  expect(view.button('End all')).toBeUndefined();
});

it('follows the server’s external event without a reload', async () => {
  const answers: Record<string, unknown> = { '/api/external': on };
  const view = await mount({ answers, rooms });
  app = view;
  await openSettings(view, 'Connection');
  expect(sectionOf(view.host).querySelectorAll('li')).toHaveLength(0);

  answers['/api/external'] = { ...on, sessions: [session('s1', 'Safari on iPhone')] };
  await view.emit({ stream: 'system', kind: 'external' as 'domain', data: {} });
  expect(sectionOf(view.host).querySelector('li')!.textContent).toContain('Safari on iPhone');

  // The session ended by its idle time, and its device asks to reconnect.
  const waiting = { id: 'q1', confirm: '104477', device: 'Safari on iPhone', projects: ['sample'], lobby: false, minutes: 30 };
  answers['/api/external'] = { ...on, rights: [right('d1', 'Safari on iPhone')], reconnects: [waiting] };
  await view.emit({ stream: 'system', kind: 'external' as 'domain', data: {} });
  expect(sectionOf(view.host).querySelector('ul[aria-label="Active external sessions"] li')).toBeNull();
  expect(lines(view.host)).toEqual([['A device asks to reconnect', 'Safari on iPhone'], ['Devices that may reconnect']]);
});

it('says that external access is off and offers no code', async () => {
  server = off;
  const view = await open();
  expect(view.text()).toBe('External accessExternal access is off. No external host name is connected.Connect a host name');
  // Only the host name can be connected: no code, scope or session is offered.
  expect(buttonsOf(view.host).map((button) => button.textContent)).toEqual(['Connect a host name']);
  expect(view.section().querySelectorAll('input')).toHaveLength(0);
});

it('shows a refusal in the server’s words and offers nothing while offline', async () => {
  server.request = asks;
  server.sessions = [session('s1', 'Safari on iPhone'), session('s2', 'Firefox on Linux')];
  const view = await open();
  const refusal = () => dialog()!.querySelector('[role="alert"]')?.textContent;
  await view.line('A device asks to connect');
  view.post.mockRejectedValueOnce(new HttpError(404, { error: 'The request is no longer waiting.' }));
  await view.click('Approve');
  expect(refusal()).toBe('The request is no longer waiting.');
  expect(view.section().querySelector('[role="alert"]')).toBeNull();
  await view.connect('lost');
  expect([...dialog()!.querySelectorAll('button')].map((button) => button.disabled)).toEqual([true, true]);
  await view.connect('online');
  await view.close();

  await view.click('Allow external access');
  expect(refusal()).toBeUndefined();
  await view.press('Every project');
  view.post.mockRejectedValueOnce(new HttpError(409, { error: 'External access is off.' }));
  await view.click('Make a code');
  expect(refusal()).toBe('External access is off.');
  expect(view.box('Every project').checked).toBe(true);
  await view.connect('lost');
  expect(view.button('Make a code')!.disabled).toBe(true);
  await view.connect('online');
  await view.click('Make a code');
  view.del.mockRejectedValueOnce(new HttpError(409, { error: 'Try later.' }));
  await view.click('Cancel the code');
  expect(refusal()).toBe('Try later.');
  await view.connect('lost');
  expect(view.button('Cancel the code')!.disabled).toBe(true);
  await view.close();

  const sends = ['Allow external access', 'End', 'End all'];
  expect(buttonsOf(view.host).filter((button) => sends.includes(button.textContent!)).map((button) => button.disabled))
    .toEqual([true, true, true, true]);
});

it('offers to read the access again when it could not be loaded', async () => {
  server = {} as External;
  const view = await open();
  expect(view.section().querySelector('[role="alert"]')!.textContent).toBe('Could not load external access.');
  server = on;
  await view.click('Try again');
  expect(view.button('Allow external access')).toBeDefined();
});

it('keeps a session dimmed until its end is refused', async () => {
  server.sessions = [session('s1', 'Safari on iPhone')];
  const view = await open();
  let reject!: (error: Error) => void;
  view.del.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await view.click('End');
  const row = view.section().querySelector('li')!;
  expect(row.classList.contains('text-muted')).toBe(true);
  const pending = row.querySelector<HTMLButtonElement>('[aria-busy="true"]')!;
  expect(pending.disabled).toBe(true);
  expect(pending.textContent).toContain('In progress');
  await act(async () => reject(new HttpError(409, { error: 'Still active.' })));
  expect(view.section().querySelector('[role="alert"]')!.textContent).toBe('Still active.');
  expect(row.classList.contains('text-muted')).toBe(false);
});
