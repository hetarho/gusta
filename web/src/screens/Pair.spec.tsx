import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { App } from '../App';
import { createStore } from '../app/store';
import { HttpError, type Transport } from '../api/transport';

it('shows pairing first, reports a rejected code and enters home after success', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const post = vi.fn(async (_path: string, body: unknown) => {
    if ((body as { code: string }).code === '123456') return { paired: true };
    throw new HttpError(401, { triesLeft: 2 });
  });
  const store = createStore({
    get: async <T,>(path: string) => (path === '/api/session' ? { paired: false } : []) as T,
    post: post as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _id, _event, onState) => { onState('online'); return () => {}; },
  });
  const fillAndSubmit = async (code: string) => {
    const input = host.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, code);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { input.form!.requestSubmit(); });
  };
  try {
    await act(async () => { root.render(<App store={store} />); });
    expect(host.querySelector('h1')?.textContent).toBe('Pair this device');
    await fillAndSubmit('000000');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Tries left: 2');
    await fillAndSubmit('123456');
    expect(host.querySelector('h1')?.textContent).toBe('Rooms');
    expect(host.querySelector('li button')?.textContent).toContain('Lobby');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
