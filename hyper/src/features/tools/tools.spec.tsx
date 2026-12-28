import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { HttpError } from '../../api/transport';
import { tables } from '../../i18n/strings';
import { mount, openSettings } from '../../test/harness';

// The harness's clock does not reach the part: ages are read against the real one.
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const DAY = 86_400_000;

const tool = (name: string, fields: object = {}) => ({
  tool: name, installed: true, service: '2.1.0', project: '2.1.0', newest: '2.1.0', behind: false, behindSince: null, last: null, ...fields,
});
const state = (tools: object[], fields: object = {}) => ({ setting: 'on', running: false, waiting: false, checkedAt: ago(0), tools, ...fields });
const mixed = () => state([
  tool('claude', { service: '2.0.0', project: '2.0.0', newest: '2.1.0', behind: true, behindSince: ago(2 * DAY + 1000),
    last: { at: ago(DAY + 1000), result: 'failed', newest: '2.1.0', reason: 'the update command ended with code 1' } }),
  tool('codex', { last: { at: ago(3 * DAY + 1000), result: 'updated', newest: '2.1.0' } }),
  tool('agy', { installed: false, service: null, project: null, newest: '1.4.0' }),
]);

let app: Awaited<ReturnType<typeof mount>>;
afterEach(() => app.unmount());

async function open(answer: unknown, options: Parameters<typeof mount>[0] = {}) {
  app = await mount({ ...options, answers: { '/api/tools': answer, ...options.answers } });
  await openSettings(app, 'GUSTA');
}
const section = () => app.host.querySelector('section[aria-label="Agent tools"]');
const row = (name: string) => [...section()!.querySelectorAll(`[data-tool="${name}"] strong, [data-tool="${name}"] span, [data-tool="${name}"] p`)]
  .map((line) => line.textContent);
const button = () => section()!.querySelector<HTMLButtonElement>('.chat-actions button')!;
const label = () => button().querySelector('.pending-button-label')!.textContent;

it('shows each tool with its versions, whether it is behind and since when, and the last update in words', async () => {
  await open(mixed());
  expect(row('claude')).toEqual(['Claude Code', 'Behind since 2 days ago', 'Installed 2.0.0', 'Newest 2.1.0',
    'The server\'s update failed yesterday.', 'the update command ended with code 1']);
  expect(row('codex')).toEqual(['Codex', 'Up to date', 'Installed 2.1.0', 'Newest 2.1.0', 'The server updated it 3 days ago.']);
  expect(row('agy')).toEqual(['agy', 'Not installed']);
  expect(section()!.querySelector('[role="note"]')).toBeNull();
});

it('shows the installed version alone when the newest cannot be read, and both copies when they differ', async () => {
  await open(state([tool('claude', { newest: null }), tool('codex', { project: '2.0.0', newest: '2.1.0', behind: true })]));
  expect(row('claude')).toEqual(['Claude Code', 'Installed 2.1.0', 'The server has not updated it yet.']);
  expect(row('codex').slice(0, 3)).toEqual(['Codex', 'Behind', 'Installed Lobby 2.1.0 · Rooms 2.0.0']);
});

it('starts an update at the press, shows at once that it runs and takes the result from the event', async () => {
  await open(mixed());
  let answer!: (value: unknown) => void;
  app.post.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  expect(label()).toBe('Update now');
  await act(async () => button().click());
  expect(app.post).toHaveBeenCalledExactlyOnceWith('/api/tools', {});
  expect(button().disabled).toBe(true);
  expect(button().getAttribute('aria-busy')).toBe('true');

  await act(async () => answer({ ...mixed(), running: true }));
  expect(button().disabled).toBe(true);
  expect(section()!.querySelector('[role="status"]')!.textContent)
    .toBe('An update of the agent tools is running. No other can start until it ends.');

  const done = state([tool('claude', { last: { at: ago(0), result: 'updated' } }), tool('codex'), tool('agy')]);
  app.get.mockImplementation(async (path: string) => {
    if (path === '/api/tools') return done;
    throw new HttpError(404, null);
  });
  await app.emit({ stream: 'system', kind: 'tools' as 'owner', data: { ...done, event: 'update', mode: 'hand', results: [] } });
  expect(row('claude')[1]).toBe('Up to date');
  expect(label()).toBe('No tool is behind');
  expect(button().disabled).toBe(true);
  expect(button().getAttribute('aria-busy')).toBeNull();
});

it('shows a refusal as the server said it and leaves the button to press again', async () => {
  await open(mixed());
  const refusal = 'No agent tool is updated while work goes on:\n- Sample project';
  app.post.mockRejectedValueOnce(new HttpError(409, { error: refusal, working: ['Sample project'] }));
  await act(async () => button().click());
  expect([...section()!.querySelectorAll('[role="alert"] p')].map((line) => line.textContent))
    .toEqual(['Could not start the update.', refusal]);
  expect(button().disabled).toBe(false);
});

it('dims the button with the reason while an update runs or waits for the lobby turn', async () => {
  await open({ ...mixed(), running: true });
  expect(button().disabled).toBe(true);
  expect(section()!.querySelector('[role="status"]')!.textContent).toContain('is running');
  await app.unmount();
  await open({ ...mixed(), waiting: true });
  expect(button().disabled).toBe(true);
  expect(section()!.querySelector('[role="status"]')!.textContent).toBe('The update starts when the lobby turn has ended.');
});

it('says that the server updates no tool with the setting off and still shows the versions', async () => {
  await open(state([tool('claude')], { setting: 'off' }));
  expect(section()!.querySelector('[role="note"]')!.textContent)
    .toBe('The server updates no tool by itself: host-tools-update is off. The button still updates now.');
  expect(row('claude')).toContain('Installed 2.1.0');
});

it('keeps the button usable with the setting off, and a press starts an update', async () => {
  await open({ ...mixed(), setting: 'off' });
  expect(section()!.querySelector('[role="note"]')!.textContent).toContain('The server updates no tool by itself');
  expect([label(), button().disabled]).toEqual(['Update now', false]);
  app.post.mockResolvedValueOnce({ ...mixed(), setting: 'off', running: true });
  await act(async () => button().click());
  expect(app.post).toHaveBeenCalledExactlyOnceWith('/api/tools', {});
  expect(section()!.querySelector('[role="alert"]')).toBeNull();
  expect(section()!.querySelector('[role="status"]')!.textContent).toContain('is running');
});

it('follows the setting saved in the same Settings, off and on again, without opening the screen again', async () => {
  const EVERY = '/api/settings';
  const setting = (value: boolean) => ({ errors: [], settings: [{ key: 'host-tools-update', group: 'server', kind: 'switch', values: null,
    value, own: !value, inherited: true, confirm: null, lobbyOnly: false, note: '' }] });
  await open(state([tool('claude')]), { answers: { [EVERY]: setting(true) } });
  const note = () => section()!.querySelector('[role="note"]');
  const toggle = () => app.host.querySelector<HTMLButtonElement>('[data-key="host-tools-update"] [role="switch"]')!;
  // The server sends no event for the setting: the state comes from the read after the save.
  const save = async (value: boolean) => {
    app.get.mockImplementation(async (path: string) => {
      if (path === '/api/tools') return state([tool('claude')], { setting: value ? 'on' : 'off' });
      throw new HttpError(404, null);
    });
    app.post.mockResolvedValueOnce(setting(value));
    await act(async () => toggle().click());
    expect(app.post).toHaveBeenLastCalledWith(EVERY, { key: 'host-tools-update', value });
  };
  expect(note()).toBeNull();
  await save(false);
  expect(note()!.textContent).toContain('host-tools-update is off');
  await save(true);
  expect(note()).toBeNull();

  // A refused save leaves the part as it was.
  const reads = app.get.mock.calls.length;
  app.post.mockRejectedValueOnce(new HttpError(400, { error: 'refused' }));
  await act(async () => toggle().click());
  expect(app.get.mock.calls.length).toBe(reads);
  expect(note()).toBeNull();
});

it('reads once more when the setting is saved before the first answer, which may carry the value from before', async () => {
  const EVERY = '/api/settings';
  const setting = (value: boolean) => ({ errors: [], settings: [{ key: 'host-tools-update', group: 'server', kind: 'switch', values: null,
    value, own: !value, inherited: true, confirm: null, lobbyOnly: false, note: '' }] });
  let first!: (value: unknown) => void;
  await open(new Promise((resolve) => { first = resolve; }), { answers: { [EVERY]: setting(true) } });
  expect(section()).toBeNull();
  const reads = () => app.get.mock.calls.filter(([path]) => path === '/api/tools').length;
  expect(reads()).toBe(1);
  app.get.mockImplementation(async (path: string) => {
    if (path === '/api/tools') return state([tool('claude')], { setting: 'off' });
    throw new HttpError(404, null);
  });
  app.post.mockResolvedValueOnce(setting(false));
  await act(async () => app.host.querySelector<HTMLButtonElement>('[data-key="host-tools-update"] [role="switch"]')!.click());
  expect(app.post).toHaveBeenLastCalledWith(EVERY, { key: 'host-tools-update', value: false });
  // The server read the setting before the save: the first answer still says on.
  await act(async () => first(state([tool('claude')])));
  expect(reads()).toBe(2);
  expect(section()!.querySelector('[role="note"]')!.textContent).toContain('host-tools-update is off');
});

it('speaks Korean, and every text of the part exists in both languages', async () => {
  await open(mixed(), { language: 'ko' });
  expect(section()).toBeNull();
  const part = app.host.querySelector('section[aria-label="에이전트 도구"]')!;
  expect(part.querySelector('[data-tool="agy"] p')!.textContent).toBe('설치되지 않음');
  expect(part.querySelector('.pending-button-label')!.textContent).toBe('지금 업데이트');
  const keys = Object.keys(tables.en).filter((key) => key.startsWith('tools'));
  expect(keys.length).toBeGreaterThan(10);
  for (const key of keys) expect(tables.ko[key as 'tools'], key).not.toBe(tables.en[key as 'tools']);
});

it('shows no part to an external session and on a server without the route', async () => {
  app = await mount({ answers: { '/api/tools': mixed(), '/api/session':
    { plane: 'external', state: 'active', projects: 'all', lobby: true, minutes: 30, language: 'en' } } });
  await app.open({ stream: 'settings', screen: 'settings' } as unknown as Parameters<typeof app.open>[0]);
  // Neither part of the GUSTA tab is given to it.
  expect([...app.host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(['Screen', 'Connection']);
  expect(section()).toBeNull();
  expect(app.get.mock.calls.map(([path]) => path)).not.toContain('/api/tools');
  await app.unmount();
  app = await mount();
  await openSettings(app, 'GUSTA');
  expect(section()).toBeNull();
});
