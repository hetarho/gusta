import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { applyDomainEvent } from '../../api/domain';
import { HttpError, type Connection, type ServerEvent, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';
import { openSettings } from '../../test/harness';

let server: { base: string | null; state: string };
let app: Awaited<ReturnType<typeof open>>;

// The harness answers no DELETE, so this spec mounts the client itself.
async function open() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  let connection!: (state: Connection) => void;
  let deliver!: (event: ServerEvent) => void;
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/api/session') return { paired: true, language: 'en' };
    if (path === '/api/rooms') return [];
    if (path === '/api/domain') return server;
    throw new HttpError(404, null);
  });
  const post = vi.fn(async (_path: string, _body: unknown): Promise<unknown> => ({}));
  const del = vi.fn(async (_path: string): Promise<unknown> => ({}));
  const setItem = vi.fn();
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'], del: del as Transport['del'],
    events: (_streams, _after, onEvent, onState) => { deliver = onEvent; connection = onState; onState('online'); return () => {}; },
  }, { getItem: () => null, setItem });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} />));
  await openSettings({ host, store }, 'Connection');
  const section = () => host.querySelector('[aria-label="Preview domain"]')!;
  const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
  const button = (name: string) => [...(dialog() ?? section()).querySelectorAll('button')]
    .find((element) => element.textContent === name);
  let id = 0;
  return {
    host, store, post, del, setItem, section, dialog, button,
    async click(name: string) {
      const target = button(name);
      if (!target) throw new Error(`There is no button "${name}".`);
      await act(async () => target.click());
    },
    connect: (state: Connection) => act(async () => connection(state)),
    emit: (data: object) => act(async () => deliver({ id: ++id, stream: 'system', kind: 'domain', data })),
    status: () => [...section().querySelectorAll('[role="status"] p')].map((line) => line.textContent),
    field: (name: string) => host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!,
    async type(name: string, value: string) {
      const field = host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    },
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

beforeEach(() => { server = { base: null, state: 'none' }; });
afterEach(async () => {
  await app.unmount();
  vi.unstubAllGlobals();
});

it.each([
  [{ base: null, state: 'none' }, ['No domain is connected. Previews open on the private network only.'], ['Connect a domain']],
  [{ base: 'old.example.com', state: 'manual' }, ['The base old.example.com was set by hand.'], ['Replace the base']],
  [{ base: null, state: 'connecting' }, ['Connecting the domain…'], []],
  [{ base: 'preview.example.com', state: 'connected' }, ['Previews open under preview.example.com.'], ['Disconnect']],
  [{ base: null, state: 'failed' }, ['Connecting the domain failed.'], ['Connect a domain']],
])('shows the state %o with what can be done', async (domain, status, buttons) => {
  server = domain;
  app = await open();
  expect(app.status()).toEqual(status);
  expect([...app.section().querySelectorAll('button')].map((button) => button.textContent)).toEqual(buttons);
});

it('shows the step while connecting, the reason when it fails and what only the owner can do', async () => {
  server = { base: null, state: 'connecting' };
  app = await open();
  await app.emit({ step: 'Configure the proxy', state: 'connecting', ownerOnly: 'Open port 443 in the firewall.' });
  expect(app.status()).toEqual(['Connecting the domain…', 'Step: Configure the proxy']);
  expect(app.section().textContent).toContain('Only you can do this:Open port 443 in the firewall.');

  server = { base: 'old.example.com', state: 'failed' };
  await app.emit({ step: 'Wait for the certificate', state: 'failed', reason: 'No certificate yet.' });
  expect(app.status()).toEqual(['Connecting the domain failed.', 'Step: Wait for the certificate',
    'No certificate yet.', 'The base old.example.com stays in place.']);

  // Whatever an event calls a failed step, it is shown once the server says the connection failed.
  await app.emit({ step: 'Set the preview base', state: 'error', reason: 'Not writable.' });
  expect(app.status()).toEqual(['Connecting the domain failed.', 'Step: Set the preview base',
    'Not writable.', 'The base old.example.com stays in place.']);
});

it('drops the notice of an earlier step when a step fails and keeps that step’s own', async () => {
  const notice = 'Open port 443 in the firewall.';
  const inUse = 'Port 443 is already in use on this server: 203.0.113.7:443.';
  const sent = applyDomainEvent(null, { step: 'proxy', state: 'done', ownerOnly: notice });
  expect(applyDomainEvent(sent, { step: 'certificate', state: 'started' })!.ownerOnly).toEqual([notice]);
  expect(applyDomainEvent(sent, { step: 'certificate', state: 'failed', reason: inUse })!.ownerOnly).toEqual([]);
  expect(applyDomainEvent(sent, { step: 'certificate', state: 'failed', ownerOnly: 'Place a binary.' })!.ownerOnly)
    .toEqual(['Place a binary.']);

  server = { base: null, state: 'connecting' };
  app = await open();
  await app.emit({ step: 'proxy', state: 'done', ownerOnly: notice });
  await app.emit({ step: 'certificate', state: 'started' });
  expect(app.section().textContent).toContain(notice);
  server = { base: null, state: 'failed' };
  await app.emit({ step: 'certificate', state: 'failed', reason: inUse });
  expect(app.status()).toContain(inUse);
  expect(app.section().textContent).not.toContain(notice);
  expect(app.section().textContent).not.toContain('Only you can do this');
});

it('sends the base and the token once and keeps the token nowhere', async () => {
  app = await open();
  await app.click('Connect a domain');
  const field = app.field('token');
  expect([field.type, field.getAttribute('autocomplete')]).toEqual(['password', 'off']);
  expect(app.dialog()!.textContent).toContain('“Edit zone DNS” token template, limited to DNS edits of this one domain.');
  expect(app.dialog()!.textContent).toContain('It cannot see the token’s other permissions.');
  expect(app.button('Connect')!.disabled).toBe(true);
  await app.type('base', ' preview.example.com ');
  await app.type('token', ' made-up-token ');

  app.post.mockRejectedValueOnce(new HttpError(400, { error: 'The token sees more than one zone.' }));
  await app.click('Connect');
  expect(app.post).toHaveBeenCalledExactlyOnceWith('/api/domain', { base: 'preview.example.com', token: 'made-up-token' });
  expect(app.dialog()!.querySelector('[role="alert"]')!.textContent).toBe('The token sees more than one zone.');
  expect(app.field('token').value).toBe('');
  expect(app.field('base').value).toBe(' preview.example.com ');

  await app.type('token', 'made-up-token');
  server = { base: null, state: 'connecting' };
  await app.click('Connect');
  expect(app.dialog()).toBeNull();
  expect(app.status()).toEqual(['Connecting the domain…']);
  expect(app.host.innerHTML + JSON.stringify(app.store.getState()) + JSON.stringify(app.setItem.mock.calls))
    .not.toContain('made-up-token');
});

it('replaces a base set by hand only after the owner confirms', async () => {
  server = { base: 'old.example.com', state: 'manual' };
  app = await open();
  await app.click('Replace the base');
  expect(app.dialog()!.textContent).toContain('Replace the base old.example.com');
  expect(app.host.querySelector('input')).toBeNull();
  await app.click('Cancel');
  expect(app.dialog()).toBeNull();

  await app.click('Replace the base');
  await app.click('Replace');
  await app.type('base', 'preview.example.com');
  await app.type('token', 'made-up-token');
  await app.click('Connect');
  expect(app.post).toHaveBeenCalledExactlyOnceWith('/api/domain',
    { base: 'preview.example.com', token: 'made-up-token', replace: true });
});

it('asks inside the page before it disconnects', async () => {
  server = { base: 'preview.example.com', state: 'connected' };
  app = await open();
  const native = vi.fn();
  vi.stubGlobal('confirm', native);
  await app.click('Disconnect');
  expect(app.dialog()!.textContent).toContain('Previews close to the public');
  await app.click('Cancel');
  expect(app.del).not.toHaveBeenCalled();

  await app.click('Disconnect');
  app.del.mockRejectedValueOnce(new HttpError(500, { error: 'The record could not be removed.' }));
  await app.click('Disconnect');
  expect(app.dialog()!.querySelector('[role="alert"]')!.textContent).toBe('The record could not be removed.');

  server = { base: null, state: 'none' };
  await app.click('Disconnect');
  expect(app.del).toHaveBeenLastCalledWith('/api/domain');
  expect(app.dialog()).toBeNull();
  expect(app.status()).toEqual(['No domain is connected. Previews open on the private network only.']);
  expect(native).not.toHaveBeenCalled();
});

it('disables the form and the disconnect control while the connection is lost', async () => {
  app = await open();
  await app.click('Connect a domain');
  await app.type('base', 'preview.example.com');
  await app.type('token', 'made-up-token');
  await app.connect('lost');
  expect([app.field('base').disabled, app.field('token').disabled, app.button('Connect')!.disabled]).toEqual([true, true, true]);
  await app.click('Cancel');
  expect(app.button('Connect a domain')!.disabled).toBe(true);

  server = { base: 'preview.example.com', state: 'connected' };
  await app.connect('online');
  await app.click('Disconnect');
  await app.connect('lost');
  expect(app.button('Disconnect')!.disabled).toBe(true);
  await app.click('Cancel');
  expect(app.button('Disconnect')!.disabled).toBe(true);
});

it('keeps connection in progress until refusal, preserving the name but clearing the token', async () => {
  app = await open();
  await app.click('Connect a domain');
  await app.type('base', 'preview.example.com');
  await app.type('token', 'temporary');
  let reject!: (error: Error) => void;
  app.post.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await app.click('Connect');
  const pending = app.dialog()!.querySelector<HTMLButtonElement>('[aria-busy="true"]')!;
  expect(pending.disabled).toBe(true);
  expect(pending.textContent).toContain('In progress');
  expect(app.field('base').value).toBe('preview.example.com');
  expect(app.field('token').value).toBe('');
  await act(async () => reject(new HttpError(400, { error: 'Not accepted.' })));
  expect(app.dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Not accepted.');
  expect(app.field('base').value).toBe('preview.example.com');
});
