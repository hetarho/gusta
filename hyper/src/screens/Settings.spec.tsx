import { afterEach, expect, it, vi } from 'vitest';
import { mount } from '../test/harness';

let app: Awaited<ReturnType<typeof mount>>;
afterEach(() => app.unmount());

it.each([
  [false, 'Installing to the home screen needs HTTPS.'],
  [true, 'Open the browser menu and choose Add to Home screen.'],
])('says how to install when the page origin is secure: %s', async (secure, text) => {
  app = await mount();
  vi.stubGlobal('isSecureContext', secure);
  await app.click('Settings');
  expect(app.host.querySelector('[aria-label="Add to home screen"] p')!.textContent).toBe(text);
});
