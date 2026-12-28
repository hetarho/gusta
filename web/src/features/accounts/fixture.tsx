// Mounts the client on the accounts view with a fake transport that also answers POST and DELETE.
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { vi } from 'vitest';
import { App } from '../../App';
import { HttpError, type Connection, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';

export async function mountAccounts({ accounts = [] as unknown[] } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const server = { accounts };
  let connection!: (state: Connection) => void;
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/api/session') return { paired: true, language: 'en' };
    if (path === '/api/rooms') return [];
    if (path === '/api/accounts') return server.accounts;
    throw new HttpError(404, null);
  });
  const post = vi.fn(async (_path: string, _body: unknown): Promise<unknown> => ({}));
  const del = vi.fn(async (_path: string): Promise<unknown> => ({}));
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'], del: del as Transport['del'],
    events: (_streams, _after, _event, onState) => { connection = onState; onState('online'); return () => {}; },
  });
  const initialHistory = window.history.state;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<StrictMode><App store={store} /></StrictMode>));
  const button = (name: string) => [...host.querySelectorAll('button')]
    .find((element) => element.getAttribute('aria-label') === name || element.textContent === name);
  const click = async (name: string) => {
    const target = button(name);
    if (!target) throw new Error(`There is no button "${name}".`);
    await act(async () => target.click());
  };
  await click('Accounts');

  return {
    host, server, get, post, del, button, click,
    /** A button of the open dialog, whose names the rows repeat. */
    async answer(name: string) {
      const target = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
        .find((element) => element.textContent === name);
      if (!target) throw new Error(`There is no dialog button "${name}".`);
      await act(async () => target.click());
    },
    home: () => act(async () => store.navigate(null)),
    connect: (state: Connection) => act(async () => connection(state)),
    field: () => host.querySelector('input')!,
    dialog: () => host.querySelector<HTMLElement>('[role="dialog"]'),
    async type(selector: string, value: string) {
      const field = host.querySelector<HTMLInputElement>(selector)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    },
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
      window.history.replaceState(initialHistory, '');
      vi.unstubAllGlobals();
    },
  };
}
