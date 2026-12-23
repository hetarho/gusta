import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { HttpError } from '../api/transport';
import { mountAccounts } from '../features/accounts/fixture';
import { mount } from '../test/harness';

let app: { unmount: () => Promise<void> };
afterEach(async () => {
  await app.unmount();
  vi.useRealTimers();
});

it.each([
  [false, 'Installing to the home screen needs HTTPS.'],
  [true, 'Open the browser menu and choose Add to Home screen.'],
])('says how to install when the page origin is secure: %s', async (secure, text) => {
  const view = await mount();
  app = view;
  vi.stubGlobal('isSecureContext', secure);
  await view.click('Settings');
  expect(view.host.querySelector('[aria-label="Add to home screen"] p')!.textContent).toBe(text);
});

it('shows a requested pairing code with its remaining minutes until the time is up or the view closes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const view = await mountAccounts();
  app = view;
  await view.home();
  await view.click('Settings');
  const section = () => view.host.querySelector('[aria-label="Pair another device"]')!;
  const shown = () => section().querySelector('[role="status"]')?.textContent ?? null;
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const answer = () => ({ code: '042137', expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() });
  view.post.mockImplementation(async () => answer());

  expect(shown()).toBeNull();
  await view.click('Get a code');
  expect(view.post).toHaveBeenCalledExactlyOnceWith('/api/pair-code', {});
  expect(shown()).toBe('042137Enter it on the other device. It works once and expires in 10 min.');
  await pass(60_000);
  expect(shown()).toContain('expires in 9 min');
  // One minute at a time: the next timer is set only once React has drawn.
  for (let minute = 0; minute < 8; minute++) await pass(60_000);
  await pass(30_000);
  expect(shown()).toContain('expires in 1 min');
  await pass(30_000);
  expect(shown()).toBeNull();

  await view.click('Get a code');
  await view.connect('lost');
  expect(view.button('Get a code')!.disabled).toBe(true);
  await view.connect('online');
  expect(view.button('Get a code')!.disabled).toBe(false);

  view.post.mockRejectedValueOnce(new HttpError(500, { error: 'The server could not finish the request.' }));
  await view.click('Get a code');
  expect(section().querySelector('[role="alert"]')!.textContent).toBe('The server could not finish the request.');

  // The view leaves after its exit animation, which needs the real timers.
  vi.useRealTimers();
  await view.home();
  await vi.waitFor(() => expect(view.host.querySelector('[aria-label="Pair another device"]')).toBeNull());
  await view.click('Settings');
  expect(shown()).toBeNull();
});
