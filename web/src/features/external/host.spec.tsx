import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { HttpError, type ServerEvent, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';
import { openSettings } from '../../test/harness';

const TOKEN = 'fixture-dns-token';
const none = { host: '-', state: 'none', steps: [] as object[] };
const step = (name: string, state: string, more: object = {}, action = 'connect') => ({ action, step: name, state, ...more });

let server: typeof none;
let app: Awaited<ReturnType<typeof open>>;

// The harness answers no DELETE, so this spec mounts the client itself.
async function open() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  let deliver!: (event: ServerEvent) => void;
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/api/session') return { paired: true, language: 'en' };
    if (path === '/api/rooms') return [];
    if (path === '/api/external/host') return structuredClone(server);
    if (path === '/api/external') {
      // The server lists a host name only once its setting is written.
      return { host: server.host === '-' ? null : server.host, code: null, request: null, sessions: [] };
    }
    throw new HttpError(404, null);
  });
  const post = vi.fn(async (_path: string, _body: unknown): Promise<unknown> => ({}));
  const del = vi.fn(async (_path: string): Promise<unknown> => ({}));
  const setItem = vi.fn();
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'], del: del as Transport['del'],
    events: (_streams, _after, onEvent, onState) => { deliver = onEvent; onState('online'); return () => {}; },
  }, { getItem: () => null, setItem });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} />));
  await openSettings({ host, store }, 'Connection');
  const section = () => host.querySelector('[aria-label="External access"]')!;
  // The sheets of the connected name are outside the card.
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const button = (name: string) => [...(dialog() ?? section()).querySelectorAll('button')]
    .find((element) => element.textContent === name);
  const field = (name: string) => host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  let id = 0;
  return {
    store, post, del, setItem, section, dialog, button, field,
    text: () => section().textContent!,
    async click(name: string) {
      const target = button(name);
      if (!target) throw new Error(`There is no button "${name}".`);
      await act(async () => target.click());
    },
    async type(name: string, value: string) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(name), value);
        field(name).dispatchEvent(new Event('input', { bubbles: true }));
      });
    },
    /** A step as the server tells it, with what it answers from then on. */
    async emit(told: object, state = 'connecting') {
      server = { ...server, state, steps: [...server.steps, told] };
      await act(async () => deliver({ id: ++id, stream: 'system', kind: 'external' as 'domain', data: { host: told } }));
    },
    steps: () => [...section().querySelectorAll('[aria-label="Steps"] li')]
      .map((line) => [...line.querySelectorAll('p')].map((part) => part.textContent)),
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

beforeEach(() => { server = structuredClone(none); });
afterEach(async () => {
  await app.unmount();
  vi.unstubAllGlobals();
});

async function connect() {
  await app.click('Connect a host name');
  await app.type('host', ' remote.example.com ');
  await app.type('token', TOKEN);
  await app.click('Connect');
}

it('asks for the host name and the token in a sheet and empties the token when it closes', async () => {
  app = await open();
  expect(app.field('token')).toBeNull();
  await app.click('Connect a host name');
  expect(app.field('token').type).toBe('password');
  await app.type('token', TOKEN);
  await app.click('Cancel');
  expect(app.dialog()).toBeNull();
  await app.click('Connect a host name');
  expect(app.field('token').value).toBe('');
  await app.click('Cancel');

  await connect();
  expect(app.post).toHaveBeenCalledExactlyOnceWith('/api/external/host', { host: 'remote.example.com', token: TOKEN });
  expect(app.dialog()).toBeNull();
});

it('names the token template and what the server cannot see', async () => {
  app = await open();
  await app.click('Connect a host name');
  expect(app.dialog()!.textContent).toContain('“Edit zone DNS” token template');
  expect(app.dialog()!.textContent).toContain('It cannot see the token’s other permissions.');
});

it('keeps the sheet open with the refusal and without the token', async () => {
  app = await open();
  app.post.mockRejectedValueOnce(new HttpError(409, { error: 'The preview domain is being changed.' }));
  await connect();
  expect(app.dialog()!.querySelector('[role="alert"]')!.textContent).toBe('The preview domain is being changed.');
  expect(app.field('token').value).toBe('');
});

it('shows each step with its state, then the connected name', async () => {
  app = await open();
  await app.emit(step('token', 'started'));
  await app.emit(step('token', 'done'));
  await app.emit(step('address', 'started'));
  expect(app.steps()).toEqual([['DNS token: done'], ['Public address: in progress']]);
  expect(app.text()).toContain('Connecting the host name…');
  expect(app.button('Connect a host name')).toBeUndefined();

  server.host = 'remote.example.com';
  await app.emit(step('address', 'done', { ownerOnly: 'Open port 443 at your provider.' }), 'connected');
  expect(app.steps()).toEqual([]);
  expect(app.button('External addressremote.example.com›')).toBeDefined();
  expect(app.text()).toMatch(/External addressremote\.example\.com›.*Open port 443 at your provider\.$/);
  expect(app.button('Disconnect')).toBeUndefined();
  // The code form comes with the connected name.
  expect(app.button('Allow external access')).toBeDefined();
});

it('shows the server’s reason for a failed step and what only the owner can do', async () => {
  app = await open();
  await app.emit(step('record', 'done', { ownerOnly: 'Keep the zone active.' }));
  await app.emit(step('certificate', 'started'));
  await app.emit(step('certificate', 'failed', {
    reason: 'No certificate arrived.', ownerOnly: 'Allow port 443 in the provider’s firewall.',
  }), 'failed');
  expect(app.steps()).toEqual([['DNS record: done'], ['Certificate: failed', 'No certificate arrived.']]);
  expect(app.text()).toContain('Connecting the host name failed.');
  expect(app.text()).toContain('Only you can do this:Allow port 443 in the provider’s firewall.');
  expect(app.text()).not.toContain('Keep the zone active.');
  expect(app.button('Connect a host name')).toBeDefined();
  expect(app.button('Disconnect')).toBeUndefined();
});

it('shows the steps the server already holds when the page opens', async () => {
  server = { host: '-', state: 'connecting', steps: [step('token', 'started'), step('token', 'done')] };
  app = await open();
  expect(app.steps()).toEqual([['DNS token: done']]);
});

it('disconnects only after a confirmation that says every external session ends', async () => {
  server = { host: 'remote.example.com', state: 'connected', steps: [] };
  app = await open();
  const address = 'External addressremote.example.com›';
  await app.click(address);
  expect(app.dialog()!.getAttribute('aria-label')).toBe('External address');
  expect(app.dialog()!.querySelector('p')!.textContent).toBe('remote.example.com');
  await app.click('Disconnect');
  // The question takes the place of the address.
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(app.dialog()!.textContent).toContain('Every external session ends');
  expect(app.del).not.toHaveBeenCalled();
  await app.click('Cancel');
  expect(app.del).not.toHaveBeenCalled();

  await app.click(address);
  await app.click('Disconnect');
  server = structuredClone(none);
  await app.click('Disconnect');
  expect(app.del).toHaveBeenCalledExactlyOnceWith('/api/external/host');
  expect(app.dialog()).toBeNull();
  expect(app.button('Connect a host name')).toBeDefined();
});

it('closes the sheet of the address when the name is gone and does not bring it back with the next one', async () => {
  server = { host: 'remote.example.com', state: 'connected', steps: [] };
  app = await open();
  await app.click('External addressremote.example.com›');
  server = structuredClone(none);
  await act(async () => app.store.externalActions.load());
  expect(app.dialog()).toBeNull();
  server = { host: 'next.example.com', state: 'connected', steps: [] };
  await act(async () => app.store.externalActions.load());
  expect(app.button('External addressnext.example.com›')).toBeDefined();
  expect(app.dialog()).toBeNull();
});

it('offers another disconnect when one did not finish', async () => {
  server = { host: '-', state: 'failed', steps: [step('proxy', 'failed', { reason: 'The proxy did not stop.' }, 'disconnect')] };
  app = await open();
  expect(app.text()).toContain('The external host name was not changed completely.');
  expect(app.steps()).toEqual([['Proxy: failed', 'The proxy did not stop.']]);
  expect(app.button('Disconnect')).toBeDefined();
});

it('shows a name set by hand as the owner’s channel, with nothing that would change it', async () => {
  server = { host: 'own.example.com', state: 'manual', steps: [] };
  app = await open();
  expect(app.text()).toContain('own.example.com was set by hand. The channel to it is your own.');
  expect(app.button('Disconnect')).toBeUndefined();
  expect(app.button('Connect a host name')).toBeUndefined();
  expect(app.section().querySelector('input[type="password"]')).toBeNull();
  expect(app.button('Allow external access')).toBeDefined();
});

it('keeps the token nowhere after a connect', async () => {
  app = await open();
  await connect();
  await app.emit(step('token', 'started'));
  expect(JSON.stringify(app.store.getState())).not.toContain(TOKEN);
  expect(JSON.stringify(app.setItem.mock.calls)).not.toContain(TOKEN);
  expect(app.section().parentElement!.innerHTML).not.toContain(TOKEN);
});

it('shows a host connection in progress until refusal', async () => {
  app = await open();
  await app.click('Connect a host name');
  await app.type('host', 'remote.example.com');
  await app.type('token', TOKEN);
  let reject!: (error: Error) => void;
  app.post.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await app.click('Connect');
  const pending = app.dialog()!.querySelector<HTMLButtonElement>('[aria-busy="true"]')!;
  expect(pending.disabled).toBe(true);
  expect(pending.textContent).toContain('In progress');
  await act(async () => reject(new HttpError(409, { error: 'Host unavailable.' })));
  expect(app.dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Host unavailable.');
  expect(app.field('host').value).toBe('remote.example.com');
  expect(app.field('token').value).toBe('');
});
