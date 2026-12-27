import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import type { External, ExternalRight, ExternalSession } from '../../api/external';
import { HttpError, type Connection, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';
import { mount } from '../../test/harness';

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
  const settings = () => act(async () => store.navigate({ stream: 'settings', screen: 'settings' }));
  await settings();
  const button = (name: string) => buttonsOf(host).find((element) => element.textContent === name);
  const view = {
    host, store, get, post, del, setItem, settings, button,
    section: () => sectionOf(host),
    text: () => sectionOf(host).textContent!,
    /** The box of the line that names it. */
    box: (name: string) => [...sectionOf(host).querySelectorAll('label')]
      .find((label) => label.textContent === name)!.querySelector('input')!,
    async click(name: string) {
      const target = button(name);
      if (!target) throw new Error(`There is no button "${name}".`);
      await act(async () => target.click());
    },
    async press(name: string) { await act(async () => view.box(name).click()); },
    connect: (state: Connection) => act(async () => connection(state)),
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
  app = view;
  return view;
}

it('issues a code only once a scope is chosen, with the narrowest choices to start from', async () => {
  const view = await open();
  const issue = () => view.button('Issue an external code')!;
  expect(issue().disabled).toBe(true);
  expect([...view.section().querySelectorAll('input')].filter((input) => input.checked).map((input) => input.type))
    .toEqual(['radio']);
  expect(view.box('30 minutes').checked).toBe(true);
  expect(view.box('30 minutes').closest('fieldset')!.querySelector('legend')!.textContent).toBe('Ends after no use for');
  expect([...view.section().querySelectorAll('input[type="radio"]')].map((input) => input.parentElement!.textContent))
    .toEqual(['30 minutes', '1 hour', '4 hours', '8 hours', '24 hours']);

  await view.press('Sample project');
  expect(issue().disabled).toBe(false);
  await view.press('Sample project');
  expect(issue().disabled).toBe(true);

  await view.press('Other project');
  await view.click('Issue an external code');
  expect(view.post).toHaveBeenLastCalledWith('/api/external/code', { projects: ['other'], lobby: false, minutes: 30 });

  await view.press('Every project');
  expect(view.box('Sample project').disabled).toBe(true);
  await view.press('Let it read the lobby’s conversation');
  await view.press('4 hours');
  await view.click('Issue an external code');
  expect(view.post).toHaveBeenLastCalledWith('/api/external/code', { projects: 'all', lobby: true, minutes: 240 });
});

it('keeps the code in the section until its end, a cancel, its use or leaving the screen', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const view = await open();
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const issue = async () => {
    await view.click('Issue an external code');
    expect(view.text()).toContain('40213799');
  };
  await view.press('Every project');

  await issue();
  expect(view.text()).toContain('expires in 2 min');
  expect(view.button('Cancel the code')).toBeDefined();
  expect(JSON.stringify(view.store.getState())).not.toContain('40213799');
  expect(JSON.stringify(view.setItem.mock.calls)).not.toContain('40213799');
  await pass(60_000);
  expect(view.text()).toContain('expires in 1 min');
  await pass(60_000);
  expect(view.text()).not.toContain('40213799');

  await issue();
  await view.click('Cancel the code');
  expect(view.del).toHaveBeenCalledExactlyOnceWith('/api/external/code');
  expect(view.text()).not.toContain('40213799');

  // The external page used it: the server lists no code any more.
  await issue();
  server = { ...server, code: null };
  await act(async () => view.store.externalActions.load());
  expect(view.text()).not.toContain('40213799');

  await issue();
  // The view leaves after its exit animation, which needs the real timers.
  vi.useRealTimers();
  await act(async () => view.store.navigate(null));
  await vi.waitFor(() => expect(view.host.querySelector('[aria-label="External access"]')).toBeNull());
  await view.settings();
  expect(view.text()).not.toContain('40213799');
});

it('shows a waiting request with what to compare and sends the answer', async () => {
  server.request = { id: 'r1', confirm: '582931', device: 'Chrome on Windows', projects: ['sample', 'other'], lobby: true, minutes: 60 };
  const view = await open();
  const group = view.section().querySelector('[aria-label="A device asks to connect"]')!;
  expect([...group.querySelectorAll('p')].map((line) => line.textContent)).toEqual([
    'A device asks to connect', '582931',
    'Compare this number with the one on the external screen. Approve only if they match.',
    'Chrome on Windows', 'Ends 1 hour after the last use.', 'Sample project, Other project', 'The lobby’s conversation is readable.',
  ]);

  // The server keeps the request here, so both answers can be given.
  view.post.mockResolvedValue(undefined);
  await view.click('Approve');
  expect(view.post).toHaveBeenLastCalledWith('/api/external/requests/r1', { approve: true });
  await view.click('Refuse');
  expect(view.post).toHaveBeenLastCalledWith('/api/external/requests/r1', { approve: false });
});

it('shows a waiting reconnect request as a reconnection, with what a code shows, and sends the answer', async () => {
  server.reconnects = [{ id: 'q1', confirm: '104477', device: 'Safari on iPhone', projects: ['sample'], lobby: false, minutes: 240 }];
  const view = await open();
  expect(view.section().querySelector('[aria-label="A device asks to connect"]')).toBeNull();
  const group = view.section().querySelector('[aria-label="A device asks to reconnect"]')!;
  expect([...group.querySelectorAll('p')].map((line) => line.textContent)).toEqual([
    'A device asks to reconnect', '104477',
    'Compare this number with the one on the external screen. Approve only if they match.',
    'Safari on iPhone', 'Ends 4 hours after the last use.', 'Sample project', 'The lobby’s conversation is not readable.',
  ]);

  view.post.mockResolvedValue(undefined);
  await view.click('Approve');
  expect(view.post).toHaveBeenLastCalledWith('/api/external/requests/q1', { approve: true });
  await view.click('Refuse');
  expect(view.post).toHaveBeenLastCalledWith('/api/external/requests/q1', { approve: false });

  // The server lists it no more once it is answered.
  server.reconnects = [];
  await view.click('Refuse');
  expect(view.section().querySelector('[aria-label="A device asks to reconnect"]')).toBeNull();
});

it('lists the devices that may reconnect apart from the sessions and removes one or all', async () => {
  server.sessions = [session('s1', 'Chrome on Windows')];
  server.rights = [right('d1', 'Safari on iPhone'), { ...right('d2', 'Firefox on Linux'), projects: ['sample', 'other'], lobby: true }];
  const view = await open();
  const list = (name: string) => [...view.section().querySelectorAll(`ul[aria-label="${name}"] li`)];
  const rows = () => list('Devices that may reconnect');
  expect(list('Active external sessions').map((row) => row.querySelector('p')!.textContent)).toEqual(['Chrome on Windows']);
  expect([...rows()[0].querySelectorAll('p')].map((line) => line.textContent!.replace(/\s/g, ' '))).toEqual([
    'Safari on iPhone', 'Sample project', 'The lobby’s conversation is not readable.', 'May reconnect until 1/6, 9:30 AM',
  ]);
  expect(rows()[1].textContent).toContain('Firefox on LinuxSample project, Other projectThe lobby’s conversation is readable.');

  server.rights = [server.rights[1]];
  await act(async () => rows()[0].querySelector('button')!.click());
  expect(view.del).toHaveBeenLastCalledWith('/api/external/rights/d1');
  expect(rows().map((row) => row.querySelector('p')!.textContent)).toEqual(['Firefox on Linux']);

  server.rights = [];
  await view.click('Remove all');
  expect(view.del).toHaveBeenLastCalledWith('/api/external/rights');
  expect(view.text()).not.toContain('Devices that may reconnect');
  expect(view.button('Remove all')).toBeUndefined();
  // The session is untouched.
  expect(list('Active external sessions')).toHaveLength(1);
});

it('ends one active session or all of them', async () => {
  server.sessions = [session('s1', 'Safari on iPhone'), { ...session('s2', 'Firefox on Linux'), projects: 'all', minutes: 240 }];
  const view = await open();
  const rows = () => [...view.section().querySelectorAll('li')];
  expect(rows()[0].textContent).toContain('Safari on iPhoneSample project');
  expect(rows()[0].textContent).toMatch(/Started 1\/5, 9:00\sAM/);
  expect(rows()[0].textContent).toContain('Ends 30 minutes after the last use.');
  expect(rows()[1].textContent).toContain('Ends 4 hours after the last use.');
  // The start is the only clock time.
  expect(rows()[0].textContent!.match(/\d:\d\d/g)).toEqual(['9:00']);
  expect(rows()[1].textContent).toContain('Firefox on LinuxEvery project');

  server.sessions = [server.sessions[1]];
  await act(async () => rows()[0].querySelector('button')!.click());
  expect(view.del).toHaveBeenLastCalledWith('/api/external/sessions/s1');
  expect(rows()).toHaveLength(1);

  server.sessions = [];
  await view.click('End all');
  expect(view.del).toHaveBeenLastCalledWith('/api/external/sessions');
  expect(view.text()).toContain('No active external sessions.');
  expect(view.button('End all')).toBeUndefined();
});

it('follows the server’s external event without a reload', async () => {
  const answers: Record<string, unknown> = { '/api/external': on };
  const view = await mount({ answers, rooms });
  app = view;
  await view.click('Settings');
  expect(sectionOf(view.host).querySelectorAll('li')).toHaveLength(0);

  answers['/api/external'] = { ...on, sessions: [session('s1', 'Safari on iPhone')] };
  await view.emit({ stream: 'system', kind: 'external' as 'domain', data: {} });
  expect(sectionOf(view.host).querySelector('li')!.textContent).toContain('Safari on iPhone');

  // The session ended by its idle time, and its device asks to reconnect.
  const waiting = { id: 'q1', confirm: '104477', device: 'Safari on iPhone', projects: ['sample'], lobby: false, minutes: 30 };
  answers['/api/external'] = { ...on, rights: [right('d1', 'Safari on iPhone')], reconnects: [waiting] };
  await view.emit({ stream: 'system', kind: 'external' as 'domain', data: {} });
  expect(sectionOf(view.host).querySelector('ul[aria-label="Active external sessions"] li')).toBeNull();
  expect(sectionOf(view.host).querySelector('ul[aria-label="Devices that may reconnect"] li')!.textContent).toContain('Safari on iPhone');
  expect(sectionOf(view.host).querySelector('[aria-label="A device asks to reconnect"]')!.textContent).toContain('104477');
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
  server.request = { id: 'r1', confirm: '582931', device: 'Chrome on Windows', projects: 'all', lobby: false, minutes: 30 };
  server.sessions = [session('s1', 'Safari on iPhone')];
  const view = await open();
  view.post.mockRejectedValueOnce(new HttpError(404, { error: 'The request is no longer waiting.' }));
  await view.click('Approve');
  expect(view.section().querySelector('[role="alert"]')!.textContent).toBe('The request is no longer waiting.');

  await view.press('Every project');
  await view.connect('lost');
  expect(buttonsOf(view.host).map((button) => button.disabled)).toEqual([true, true, true, true, true, true]);
  expect([...view.section().querySelectorAll('input')].every((input) => input.matches(':disabled'))).toBe(true);
});

it('offers to read the access again when it could not be loaded', async () => {
  server = {} as External;
  const view = await open();
  expect(view.section().querySelector('[role="alert"]')!.textContent).toBe('Could not load external access.');
  server = on;
  await view.click('Try again');
  expect(view.button('Issue an external code')).toBeDefined();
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
