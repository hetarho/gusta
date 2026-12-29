import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { HttpError } from '../api/transport';
import { mountAccounts } from '../features/accounts/fixture';
import { mount, pressTab } from '../test/harness';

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

const parts = (host: Element) => [...host.querySelectorAll('.conversation [role="tabpanel"] > section')].map((part) => part.getAttribute('aria-label'));
const tabs = (host: Element) => [...host.querySelectorAll<HTMLElement>('.conversation [role="tab"]')];
const chosenTab = (host: Element) => tabs(host).filter((tab) => tab.getAttribute('aria-selected') === 'true').map((tab) => tab.textContent);

it('opens on Screen and shows on each tab its own parts only, in their order', async () => {
  const view = await mount({ answers: {
    '/api/settings': { settings: [], errors: [] },
    '/api/tools': { setting: 'on', running: false, waiting: false, checkedAt: null, tools: [] },
  } });
  app = view;
  await view.click('Settings');
  expect(tabs(view.host).map((tab) => tab.textContent)).toEqual(['Screen', 'GUSTA', 'Connection']);
  expect(chosenTab(view.host)).toEqual(['Screen']);
  expect(parts(view.host)).toEqual(['Language', 'Theme', 'Notifications', 'Add to home screen', 'Voice mode']);
  await pressTab(view.host, 'GUSTA');
  expect(parts(view.host)).toEqual(['GUSTA settings · every project', 'Agent tools']);
  await pressTab(view.host, 'Connection');
  expect(chosenTab(view.host)).toEqual(['Connection']);
  expect(parts(view.host)).toEqual(['External access', 'Add my device', 'Preview domain']);
});

it('moves the tabs with the arrow keys and keeps their line outside of what scrolls', async () => {
  const view = await mount();
  app = view;
  await view.click('Settings');
  const key = (name: string) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  });
  tabs(view.host)[0].focus();
  for (const [name, tab] of [['ArrowRight', 'GUSTA'], ['ArrowRight', 'Connection'], ['ArrowRight', 'Screen'], ['ArrowLeft', 'Connection']]) {
    await key(name);
    expect(chosenTab(view.host)).toEqual([tab]);
    expect(document.activeElement!.textContent).toBe(tab);
  }
  const line = view.host.querySelector('.conversation [role="tablist"]')!;
  expect(line.closest('.chat-scroll')).toBeNull();
  const panel = view.host.querySelector('.conversation [role="tabpanel"]')!;
  expect(panel.classList.contains('chat-scroll')).toBe(true);
  expect(document.activeElement!.getAttribute('aria-controls')).toBe(panel.id);
});

const card = (host: Element) => host.querySelector('[aria-label="Add my device"]')!;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const inSheet = (name: string) => [...dialog()!.querySelectorAll('button')].find((button) => button.textContent === name)!;
const escape = () => act(async () => { dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });

it('says what adding a device is and shows one code with its time left in a sheet, until it is closed', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const view = await mountAccounts();
  app = view;
  await view.home();
  await view.click('Settings');
  await pressTab(view.host, 'Connection');
  const shown = () => dialog()!.querySelector('[role="status"]')?.textContent ?? null;
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  let made = 0;
  view.post.mockImplementation(async () => ({ code: `04213${++made}`, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() }));

  expect(card(view.host).querySelector('p')!.textContent)
    .toBe('Registers your phone or computer for lasting use on the private network, unlike external access.');
  expect(view.button('Get a code')).toBeUndefined();
  expect(dialog()).toBeNull();
  expect(view.post).not.toHaveBeenCalled();
  await view.click('Add');
  expect(view.post).toHaveBeenCalledExactlyOnceWith('/api/pair-code', {});
  expect(dialog()!.getAttribute('aria-label')).toBe('Add my device');
  expect(shown()).toBe('042131Enter it on the other device. It works once and expires in 10 min.');
  expect(card(view.host).textContent).not.toContain('042131');

  await escape();
  expect(dialog()).toBeNull();
  expect(document.body.textContent).not.toContain('042131');
  expect(view.post).toHaveBeenCalledOnce();
  await view.click('Add');
  expect(shown()).toContain('042132');

  // One minute at a time: the next timer is set only once React has drawn.
  for (let minute = 0; minute < 9; minute++) await pass(60_000);
  expect(shown()).toContain('expires in 1 min');
  await pass(60_000);
  expect(shown()).toBe('The code expired.');
  expect(dialog()!.textContent).not.toContain('042132');
  expect(view.post).toHaveBeenCalledTimes(2);
  await view.connect('lost');
  expect(inSheet('Make a new code').disabled).toBe(true);
  await view.connect('online');
  await act(async () => inSheet('Make a new code').click());
  expect(shown()).toContain('042133');
  expect(view.post).toHaveBeenCalledTimes(3);
});

it('shows a refused code request in the server\'s words in the sheet, with a retry', async () => {
  const view = await mount();
  app = view;
  await view.click('Settings');
  await pressTab(view.host, 'Connection');
  view.post.mockRejectedValueOnce(new HttpError(500, { error: 'The server could not finish the request.' }));
  await view.click('Add');
  const alert = () => dialog()!.querySelector('[role="alert"]')?.textContent;
  expect(alert()).toBe('The server could not finish the request.');

  view.post.mockRejectedValueOnce(new Error('offline'));
  await act(async () => inSheet('Try again').click());
  expect(alert()).toBe('Could not do that. Try again.');

  view.post.mockResolvedValueOnce({ code: '042137', expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() });
  await act(async () => inSheet('Try again').click());
  expect(alert()).toBeUndefined();
  expect(dialog()!.querySelector('.type-number')!.textContent).toBe('042137');
  expect(document.activeElement).toBe(dialog());
});

const root = document.documentElement;
const samples = (host: Element) => [...host.querySelectorAll<HTMLButtonElement>('.theme-sample')];
const marked = (host: Element) => samples(host).filter((sample) => sample.getAttribute('aria-pressed') === 'true').map((sample) => sample.dataset.theme);
function memory(entries: Record<string, string> = {}) {
  const kept = new Map(Object.entries(entries));
  return { kept, getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } };
}

it('offers four named samples with walnut marked when nothing is chosen', async () => {
  const view = await mount();
  app = view;
  await view.click('Settings');
  expect(samples(view.host).map((sample) => [sample.dataset.theme, sample.textContent!.replace('✓', '')]))
    .toEqual([['walnut', 'Walnut'], ['midnight', 'Midnight'], ['forest', 'Forest'], ['ebony', 'Ebony']]);
  expect(marked(view.host)).toEqual(['walnut']);
  expect(root.dataset.theme).toBe('walnut');
});

it('changes the whole client at the press, keeps what the server took and follows another client', async () => {
  const storage = memory();
  const view = await mount({ storage, answers: { '/api/theme': { theme: 'forest' } } });
  app = view;
  await view.click('Settings');
  expect(root.dataset.theme).toBe('forest');
  expect(storage.kept.get('hyper:theme')).toBe('forest');

  let take!: (answer: unknown) => void;
  view.post.mockImplementationOnce(() => new Promise((resolve) => { take = resolve; }));
  await act(async () => samples(view.host)[1].click());
  expect(view.post).toHaveBeenCalledExactlyOnceWith('/api/theme', { theme: 'midnight' });
  expect(root.dataset.theme).toBe('midnight');
  expect(samples(view.host).every((sample) => sample.disabled)).toBe(true);
  expect(storage.kept.get('hyper:theme')).toBe('forest');
  await act(async () => take({ theme: 'midnight' }));
  expect(marked(view.host)).toEqual(['midnight']);
  expect(storage.kept.get('hyper:theme')).toBe('midnight');

  await view.emit({ stream: 'system', kind: 'theme' as 'owner', data: { theme: 'ebony' } });
  expect(root.dataset.theme).toBe('ebony');
  expect(marked(view.host)).toEqual(['ebony']);
});

it('returns to the old theme with the reason when the choice is refused', async () => {
  const view = await mount();
  app = view;
  await view.click('Settings');
  view.post.mockRejectedValueOnce(new HttpError(400, { error: 'There is no such theme.' }));
  await act(async () => samples(view.host)[2].click());
  expect(root.dataset.theme).toBe('walnut');
  expect(marked(view.host)).toEqual(['walnut']);
  expect(view.host.querySelector('[aria-label="Theme"] [role="alert"]')!.textContent).toBe('There is no such theme.');
});

it('draws the theme read last before the server answers, and the server\'s value wins', async () => {
  let answer!: (value: unknown) => void;
  const storage = memory({ 'hyper:theme': 'ebony' });
  const view = await mount({ storage, answers: { '/api/theme': new Promise((resolve) => { answer = resolve; }) } });
  app = view;
  expect(root.dataset.theme).toBe('ebony');
  await act(async () => answer({ theme: 'midnight' }));
  expect(root.dataset.theme).toBe('midnight');
});

it('names the samples in Korean', async () => {
  const view = await mount({ language: 'ko' });
  app = view;
  await view.click('설정');
  expect(view.host.querySelector('[aria-label="테마"]')!.textContent).toContain('미드나이트');
});

it('shows the chosen theme to an external session, with no picker and nothing written on the device', async () => {
  const storage = memory();
  const view = await mount({ storage, answers: {
    '/api/session': { plane: 'external', state: 'active', language: 'en', lobby: false, minutes: 240, projects: [] },
    '/api/theme': { theme: 'midnight' },
  } });
  app = view;
  expect(root.dataset.theme).toBe('midnight');
  expect(view.button('Settings')).toBeUndefined();
  expect(samples(view.host)).toEqual([]);
  expect(storage.kept.size).toBe(0);
});

it('shows the chosen theme on the pairing page of a new browser, and the newer one when the page is read again', async () => {
  const answers: Record<string, unknown> = { '/api/session': { plane: 'control', paired: false, language: 'en', theme: 'forest' } };
  const storage = memory();
  const view = await mount({ storage, answers });
  app = view;
  expect(view.host.querySelector('.pair-panel .photo-entry')).not.toBeNull();
  expect(root.dataset.theme).toBe('forest');
  expect(view.get.mock.calls).toEqual([['/api/session']]);

  answers['/api/session'] = { plane: 'control', paired: false, language: 'en', theme: 'ebony' };
  await act(async () => view.store.start());
  expect(root.dataset.theme).toBe('ebony');
  expect(storage.kept.get('hyper:theme')).toBe('ebony');
});

it.each(['log-out', 'a page read again'])('shows walnut on the external page without a session, also after one ended by %s', async (end) => {
  const none = { plane: 'external', state: 'none', language: 'en' };
  const answers: Record<string, unknown> = { '/api/session': none, '/api/theme': { theme: 'midnight' } };
  const view = await mount({ answers });
  app = view;
  expect(root.dataset.theme).toBe('walnut');
  answers['/api/session'] = { plane: 'external', state: 'active', language: 'en', lobby: false, minutes: 240, projects: [] };
  await act(async () => view.store.start());
  expect(root.dataset.theme).toBe('midnight');
  answers['/api/session'] = none;
  await act(async () => { await (end === 'log-out' ? view.store.logout() : view.store.start()); });
  expect(view.host.querySelector('#external-code')).not.toBeNull();
  expect(root.dataset.theme).toBe('walnut');
});
