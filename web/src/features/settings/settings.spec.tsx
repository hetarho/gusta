import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
// @ts-expect-error The registry is the CLI's plain module.
import { SETTINGS } from '../../../../src/settings.mjs';
import { HttpError, lobbyStream } from '../../api/transport';
import type { SettingRow } from '../../api/settings';
import { settingName } from '../../i18n/strings';
import { mount, openSettings, roomView } from '../../test/harness';

const ROOM = '/api/rooms/sample/settings';
const EVERY = '/api/settings';
const settingsView = { stream: 'settings', screen: 'settings' } as const;

const row = (key: string, group: string, kind: SettingRow['kind'], value: string | boolean, more: Partial<SettingRow> = {}): SettingRow =>
  ({ key, group, kind, values: null, value, own: false, inherited: value, confirm: null, lobbyOnly: false, note: `note of ${key}`,
    about: { en: `What ${key} does.`, ko: `${key} 설명.` }, ...more });
const PUSH_CONFIRM = 'Finished work is published to the remote.';
const rows = [
  row('web-port', 'server', 'text', '4600', { lobbyOnly: true }),
  row('yammy-level', 'yammy', 'sheet', 'performance'),
  row('push', 'landing', 'switch', false, { confirm: PUSH_CONFIRM }),
  row('land', 'landing', 'text', 'main', { own: true, inherited: 'trunk' }),
  row('ab-mode', 'sessions', 'choice', 'balanced', { values: ['speed', 'balanced', 'tokens'] }),
  row('observe', 'sessions', 'switch', false),
  row('agents', 'agents', 'sheet', 'claude, then codex'),
  row('later-key', 'sessions', 'text', 'x', { about: undefined }),
];
const list = (settings = rows) => ({ settings, errors: [] });
const changed = (key: string, more: Partial<SettingRow>) => list(rows.map((item) => item.key === key ? { ...item, ...more } : item));

// Not every test mounts the client.
let app: Awaited<ReturnType<typeof mount>>;
afterEach(async () => {
  await app?.unmount();
  app = undefined!;
});

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const setting = (key: string) => document.body.querySelector<HTMLElement>(`[data-key="${key}"]`)!;
const buttons = (key: string) => [...setting(key).querySelectorAll('button')];
const named = (key: string, name: string) => buttons(key).find((button) => button.textContent === name)!;
const press = (target: HTMLElement) => act(async () => target.click());
const chosen = (key: string) => buttons(key).filter((button) => button.getAttribute('aria-pressed') === 'true').map((button) => button.textContent);
const toggle = (key: string) => setting(key).querySelector<HTMLButtonElement>('[role="switch"]')!;
const field = (key: string) => setting(key).querySelector<HTMLInputElement>('input')!;
const alertOf = (key: string) => setting(key).querySelector('[role="alert"]')?.textContent;
const statusOf = (key: string) => setting(key).querySelector('[role="status"]')?.textContent;
const type = (key: string, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(key), value);
  field(key).dispatchEvent(new Event('input', { bubbles: true }));
});
/** The saves posted so far, as [path, body]. */
const saves = () => app.post.mock.calls.filter(([path]) => path === ROOM || path === EVERY);

async function room(options: Parameters<typeof mount>[0] = {}) {
  app = await mount({ answers: { [ROOM]: list() }, ...options });
  await app.open();
  if (options.language !== 'ko') return app.fromMenu('Project settings');
  await press(app.button('작업방 메뉴')!);
  await press([...dialog()!.querySelectorAll<HTMLButtonElement>('.menu-row')][0]);
}
async function lobby(options: Parameters<typeof mount>[0] = {}) {
  app = await mount({ answers: { [EVERY]: list() }, ...options });
  await openSettings(app, 'GUSTA');
}
/** The next save waits until the returned function answers it. */
function holdSave() {
  let answer!: (value: unknown) => void, refuse!: (error: unknown) => void;
  app.post.mockImplementationOnce(() => new Promise((resolve, reject) => { answer = resolve; refuse = reject; }));
  return {
    answer: (value: unknown) => act(async () => answer(value)),
    refuse: (error: string, status = 400) => act(async () => refuse(new HttpError(status, { error }))),
  };
}

it('has a name in both languages for every key of the registry', () => {
  for (const key of Object.getOwnPropertyNames(SETTINGS)) {
    for (const lang of ['en', 'ko'] as const) expect(settingName(lang, key), `${lang} ${key}`).toBeTruthy();
  }
});

it.each([['en', 'First line.', 'Second line.'], ['ko', '첫 줄.', '둘째 줄.']])('shows the description of a row line by line in %s', async (language, first, second) => {
  const about = { en: 'First line.\nSecond line.', ko: '첫 줄.\n둘째 줄.' };
  await room({ language, answers: { [ROOM]: list([row('observe', 'sessions', 'switch', false, { about })]) } });
  const line = setting('observe').querySelector('.setting-line')!;
  expect([...line.childNodes].map((node) => node.textContent || node.nodeName)).toEqual([first, 'BR', second]);
});

it('lists the keys by purpose over the room, each with its name, line, key and control', async () => {
  await room();
  expect(dialog()!.getAttribute('aria-label')).toBe('Project settings');
  expect([...dialog()!.querySelectorAll('h3')].map((heading) => heading.textContent))
    .toEqual(['Landing', 'Sessions', 'Yammy', 'AI tools', 'Server']);
  expect(setting('ab-mode').querySelector('strong')!.textContent).toBe('Comparison mode');
  expect(setting('ab-mode').querySelector('code')!.textContent).toBe('ab-mode');
  expect(setting('ab-mode').querySelector('.setting-line')!.textContent).toBe('What ab-mode does.');
  expect(setting('ab-mode').querySelector('.setting-line br')).toBeNull();
  expect(buttons('ab-mode').map((button) => button.textContent)).toEqual(['speed', 'balanced', 'tokens']);
  expect(chosen('ab-mode')).toEqual(['balanced']);
  expect(toggle('observe').getAttribute('aria-checked')).toBe('false');
  expect(field('land').value).toBe('main');
  expect(named('land', 'Save').disabled).toBe(true);
  // A key the client has no name for keeps its key, and a row with no description has no line.
  expect(setting('later-key').querySelector('strong')!.textContent).toBe('later-key');
  expect(setting('later-key').querySelector('.setting-line')).toBeNull();
  // A setting of the server is only read in a project.
  expect(setting('web-port').querySelector('input, button')).toBeNull();
  expect(setting('web-port').textContent).toContain('4600');
  expect(setting('web-port').textContent).toContain('Change it in the lobby.');
});

it('shows a press at once, saves it and says that it was saved', async () => {
  await room();
  const save = holdSave();
  await press(named('ab-mode', 'speed'));
  expect(saves()).toEqual([[ROOM, { key: 'ab-mode', value: 'speed' }]]);
  expect(chosen('ab-mode')).toEqual(['speed']);
  expect(statusOf('ab-mode')).toBe('Saving…');
  expect(buttons('ab-mode').every((button) => button.disabled)).toBe(true);
  await save.answer(changed('ab-mode', { value: 'speed', own: true }));
  expect(chosen('ab-mode')).toEqual(['speed']);
  expect(statusOf('ab-mode')).toBe('Saved');

  const second = holdSave();
  await press(toggle('observe'));
  expect(saves().at(-1)).toEqual([ROOM, { key: 'observe', value: true }]);
  expect(toggle('observe').getAttribute('aria-checked')).toBe('true');
  await second.answer(changed('observe', { value: true, own: true }));
  expect(statusOf('observe')).toBe('Saved');
});

it('returns a refused value to the old one with the reason', async () => {
  await room();
  await type('land', 'no branch');
  const save = holdSave();
  await press(named('land', 'Save'));
  expect(saves()).toEqual([[ROOM, { key: 'land', value: 'no branch' }]]);
  expect(field('land').value).toBe('no branch');
  await save.refuse('land: no branch (current|<branch>)');
  expect(field('land').value).toBe('main');
  expect(alertOf('land')).toBe('land: no branch (current|<branch>)');

  const second = holdSave();
  await press(named('ab-mode', 'tokens'));
  await second.refuse('The settings could not be saved.', 424);
  expect(chosen('ab-mode')).toEqual(['balanced']);
  expect(alertOf('ab-mode')).toBe('The settings could not be saved.');
});

it('says that a row shows the value for every project and leads a row with its own back to it', async () => {
  await room();
  expect(setting('ab-mode').textContent).toContain('Value for every project');
  expect(named('ab-mode', 'Use the value for every project (balanced)')).toBeUndefined();
  expect(setting('land').textContent).not.toContain('Value for every project');
  app.post.mockResolvedValueOnce(changed('land', { value: 'trunk', own: false }));
  await press(named('land', 'Use the value for every project (trunk)'));
  expect(saves()).toEqual([[ROOM, { key: 'land', value: null }]]);
  expect(field('land').value).toBe('trunk');
  expect(setting('land').textContent).toContain('Value for every project');
});

const INTERVAL_CONFIRM = 'Runs start by themselves at this interval.';
const INTERVALS = ['off', '6h', '12h', '1d', '3d', '7d'];
const interval = (value: string, more: Partial<SettingRow> = {}) => row('yammy-interval', 'yammy', 'choice', value,
  { values: INTERVALS, field: true, quiet: 'off', confirm: INTERVAL_CONFIRM, inherited: 'off', ...more });

it.each([['en', ['off', '6 hours', '12 hours', '1 day', '3 days', '7 days']], ['ko', ['끄기', '6시간', '12시간', '1일', '3일', '7일']]])(
  'shows the interval as buttons in %s, with a field that holds only another value', async (language, names) => {
    await room({ language, answers: { [ROOM]: list([interval('1d')]) } });
    const group = setting('yammy-interval').querySelector('[role="group"]')!;
    expect([...group.querySelectorAll('button')].map((button) => button.textContent)).toEqual(names);
    expect(chosen('yammy-interval')).toEqual([names[3]]);
    expect(field('yammy-interval').value).toBe('');
  });

it('keeps a saved interval that no button stands for in the field', async () => {
  await room({ answers: { [ROOM]: list([interval('2d', { own: true })]) } });
  expect(chosen('yammy-interval')).toEqual([]);
  expect(field('yammy-interval').value).toBe('2d');
  expect(named('yammy-interval', 'Save').disabled).toBe(true);
});

it('waits for a yes to an interval other than off, from a button or the field, and not to off', async () => {
  await room({ answers: { [ROOM]: list([interval('off')]) } });
  await press(named('yammy-interval', '6 hours'));
  expect(setting('yammy-interval').textContent).toContain(INTERVAL_CONFIRM);
  expect(setting('yammy-interval').textContent).toContain('→ 6 hours');
  expect(saves()).toEqual([]);
  await press(named('yammy-interval', 'Cancel'));

  await type('yammy-interval', '2d');
  await press(named('yammy-interval', 'Save'));
  expect(saves()).toEqual([]);
  app.post.mockResolvedValueOnce(list([interval('2d', { own: true })]));
  await press(named('yammy-interval', 'Yes, change it'));
  expect(saves()).toEqual([[ROOM, { key: 'yammy-interval', value: '2d', confirmed: true }]]);
  expect(field('yammy-interval').value).toBe('2d');

  app.post.mockResolvedValueOnce(list([interval('off', { own: true })]));
  await press(named('yammy-interval', 'off'));
  expect(setting('yammy-interval').textContent).not.toContain(INTERVAL_CONFIRM);
  expect(saves().at(-1)).toEqual([ROOM, { key: 'yammy-interval', value: 'off' }]);
  expect(field('yammy-interval').value).toBe('');
});

it('saves a key that needs a yes only after it, with what the change publishes', async () => {
  await room();
  await press(toggle('push'));
  expect(setting('push').textContent).toContain(PUSH_CONFIRM);
  expect(toggle('push').getAttribute('aria-checked')).toBe('false');
  await press(named('push', 'Cancel'));
  expect(setting('push').textContent).not.toContain(PUSH_CONFIRM);
  expect(saves()).toEqual([]);

  await press(toggle('push'));
  app.post.mockResolvedValueOnce(changed('push', { value: true, own: true }));
  await press(named('push', 'Yes, change it'));
  expect(saves()).toEqual([[ROOM, { key: 'push', value: true, confirmed: true }]]);
  expect(toggle('push').getAttribute('aria-checked')).toBe('true');

  // The way back changes what is published too.
  await press(named('push', 'Use the value for every project (Off)'));
  expect(saves()).toHaveLength(1);
  app.post.mockResolvedValueOnce(list());
  await press(named('push', 'Yes, change it'));
  expect(saves().at(-1)).toEqual([ROOM, { key: 'push', value: null, confirmed: true }]);
});

const info = {
  policy: { text: 'claude, then codex', tools: ['claude', 'codex'], switchAt: 90, source: 'route', warning: null },
  yammyLevel: 'performance', tools: [], levels: ['performance', 'quality'],
};

it('opens the existing sheet from the Yammy scope row, over the chat and with no request to run', async () => {
  await room();
  await press(named('yammy-level', 'Change'));
  expect(app.frames()).toEqual([{ type: 'setup', request: 1000 }]);
  expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  await app.frame({ type: 'setup', request: 1000, result: info });
  expect(dialog()!.querySelector('textarea')!.value).toBe('claude, then codex');
  expect(dialog()!.textContent).not.toContain('Request to run');
  await app.click('Quality');
  await app.click('Save');
  expect(app.frames()[1]).toEqual({ type: 'saveSetup', request: 1001, yammyLevel: 'quality', global: false });
  await app.frame({ type: 'setup', request: 1001, saved: true, result: { ...info, yammyLevel: 'quality' } });
  expect(dialog()!.textContent).toContain('Setting saved');
  expect(app.frames()).toHaveLength(2);
  await app.click('Done');
  expect(app.store.getState().drafts[roomView.stream]).toBeUndefined();
});

it('sends a policy changed from its row to the coordinator alone', async () => {
  await room();
  await press(named('agents', 'Change'));
  await app.frame({ type: 'setup', request: 1000, result: info });
  const policy = dialog()!.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(policy, 'claude only');
    policy.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await app.click('Save');
  expect(app.frames()[1]).toEqual({ type: 'send',
    text: 'Change the agents policy for this project to: "claude only". Save it with its interpretation and state the interpretation.' });
  expect(dialog()).toBeNull();
});

it('shows the same rows for every project in the lobby Settings', async () => {
  await lobby({ answers: { [EVERY]: list(rows.map((item) => ({ ...item, lobbyOnly: false }))) } });
  const section = app.host.querySelector('section[aria-label="GUSTA settings · every project"]')!;
  expect(section.querySelectorAll('[data-key]')).toHaveLength(rows.length);
  expect(setting('ab-mode').textContent).toContain('Default value');
  expect(named('land', 'Use the default (trunk)')).toBeDefined();
  app.post.mockResolvedValueOnce(changed('web-port', { value: '4700', own: true, lobbyOnly: false }));
  await type('web-port', '4700');
  await press(named('web-port', 'Save'));
  expect(saves()).toEqual([[EVERY, { key: 'web-port', value: '4700' }]]);
  expect(statusOf('web-port')).toBe('Saved');
});

it('opens the sheet of a lobby row over the lobby conversation, for every project', async () => {
  await lobby();
  await press(named('yammy-level', 'Change'));
  expect(app.store.getState().view).toEqual({ stream: lobbyStream });
  expect(app.frames()).toEqual([{ type: 'setup', request: 1000 }]);
  await app.frame({ type: 'setup', request: 1000, result: info }, lobbyStream);
  expect(dialog()!.textContent).toContain('Save for: All projects');
});

it('tells why the list was not read and reads it again', async () => {
  await lobby({ answers: {} });
  const section = () => app.host.querySelector('section[aria-label="GUSTA settings · every project"]')!;
  expect(section().querySelector('[role="alert"]')!.textContent).toBe('Could not read the settings.');
  app.get.mockResolvedValueOnce(list());
  await app.click('Try again');
  expect(section().querySelectorAll('[data-key]')).toHaveLength(rows.length);
});

it('gives an external session neither place', async () => {
  app = await mount({ answers: { '/api/session':
    { plane: 'external', state: 'active', projects: 'all', lobby: true, minutes: 30, language: 'en' } } });
  await app.open();
  // Project settings are a row of the room's menu, which an external session does not have.
  expect(app.button('Room menu')).toBeFalsy();
  await app.open(settingsView);
  expect(app.host.textContent).not.toContain('GUSTA settings');
  expect(app.get.mock.calls.map(([path]) => path).filter((path) => path.endsWith('/settings'))).toEqual([]);
});

it('speaks Korean', async () => {
  await room({ answers: { [ROOM]: list() }, language: 'ko' });
  expect(setting('push').querySelector('strong')!.textContent).toBe('원격 push');
  expect(setting('push').textContent).toContain('모든 프로젝트의 값');
  expect([...dialog()!.querySelectorAll('h3')].map((heading) => heading.textContent)[0]).toBe('반영');
});
