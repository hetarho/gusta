import { act } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { HttpError } from '../../api/transport';
import { mount } from '../../test/harness';

const VERSION = '/api/version';
const UPGRADE = '/api/upgrade';
const upgradeOf = (state: string, more: object = {}) => ({ state, from: '1.2.0', to: '1.3.0', step: null, ...more });

let answers: Record<string, unknown>;
let app: Awaited<ReturnType<typeof mount>> | undefined;
beforeEach(() => { answers = { [VERSION]: { current: '1.2.0', latest: '1.3.0' }, [UPGRADE]: { state: 'idle' } }; });
afterEach(async () => {
  await app?.unmount();
  app = undefined;
});

function memory() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

async function open(options: Parameters<typeof mount>[0] = {}) {
  app = await mount({ answers, ...options });
  await app.open({ stream: 'lobby' });
  return app;
}

const card = () => app!.host.querySelector('[aria-label="GUSTA"]');
const heading = () => app!.host.querySelector('.conversation-heading')!;
const headerButton = () => heading().querySelector<HTMLButtonElement>('button:not([aria-label])');
const cardButton = () => card()?.querySelector<HTMLButtonElement>('button.primary') ?? null;
const press = (button: HTMLButtonElement) => act(async () => button.click());
/** The server changes its record and tells it on the system stream. */
async function report(data: object) {
  answers[UPGRADE] = data;
  await app!.emit({ stream: 'system', kind: 'upgrade' as 'owner', data });
}

it('shows a notice with an update button only while a newer version is known', async () => {
  for (const version of [undefined, { current: '1.2.0', latest: null }, { current: '1.2.0', latest: '1.2.0' },
    { current: '1.10.0', latest: '1.9.0' }]) {
    answers[VERSION] = version;
    await open();
    expect(card()).toBeNull();
    expect(headerButton()).toBeNull();
    await app!.unmount();
  }
  answers[VERSION] = { current: '1.9.0', latest: '1.10.0' };
  await open();
  expect(card()!.textContent).toContain('GUSTA 1.10.0 is available.');
  expect(cardButton()!.textContent).toBe('Update');
  // The running version is told by the model control of the input box (HYPER-38).
  expect(app!.host.querySelector('.composer .model-control')!.getAttribute('aria-label')).toContain('GUSTA 1.9.0');
  expect(headerButton()!.textContent).toBe('Update to 1.10.0');
  // On larger text it has a line of its own.
  expect(headerButton()!.classList.contains('heading-update')).toBe(true);
});

it('keeps a closed notice closed for that version on the device and shows a still newer one', async () => {
  const storage = memory();
  await open({ storage });
  await app!.click('Close');
  expect(card()).toBeNull();
  expect(headerButton()!.textContent).toBe('Update to 1.3.0');
  expect([...storage.values]).toContainEqual(['hyper:upgrade-closed', '1.3.0']);
  await app!.unmount();

  await open({ storage });
  expect(card()).toBeNull();
  expect(headerButton()).not.toBeNull();
  await app!.unmount();

  answers[VERSION] = { current: '1.2.0', latest: '1.4.0' };
  await open({ storage });
  expect(card()!.textContent).toContain('GUSTA 1.4.0 is available.');
});

it.each([['the notice', cardButton], ['the header', headerButton]])(
  'posts one start for the button of %s and shows each step the server reports', async (_where, button) => {
    await open();
    let answer!: (value: unknown) => void;
    app!.post.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const pressed = button()!;
    await press(pressed);
    expect(pressed.disabled).toBe(true);
    expect(pressed.textContent).toContain('In progress');
    await press(pressed);
    answers[UPGRADE] = upgradeOf('running', { step: 'install' });
    await act(async () => answer(answers[UPGRADE]));
    expect(app!.post.mock.calls).toEqual([[UPGRADE, {}]]);

    const shown = () => card()!.querySelector('[role="progressbar"]')!.getAttribute('aria-label');
    expect(shown()).toBe('Installing the new version');
    // What runs has no button and cannot be closed.
    expect(card()!.querySelectorAll('button')).toHaveLength(0);
    expect(headerButton()).toBeNull();
    await report(upgradeOf('running', { step: 'dev' }));
    expect(shown()).toBe('Starting it on dev');
    await report(upgradeOf('running', { step: 'migrate' }));
    expect(shown()).toBe('Migrating your additions');
    await report(upgradeOf('moving', { waits: 'answer' }));
    expect(shown()).toBe('Prod moves when the open answers end.');
    await report(upgradeOf('moving'));
    expect(shown()).toBe('Moving to prod. The server is restarting.');
  });

it('shows the report and dev’s link while the upgrade waits for keep or drop', async () => {
  answers[UPGRADE] = upgradeOf('waiting', {
    address: 'http://server.test:4501/',
    report: { additions: [
      { name: 'Status', result: 'kept' },
      { name: 'Board', result: 'changed', changes: ['Renamed a part.'] },
      { name: 'Clock', result: 'not-possible', missing: [{ name: 'clock', expected: 'a known part' }] },
    ] },
  });
  await open();
  const text = card()!.textContent;
  for (const line of ['1.3.0 waits on dev', 'keep or drop in the lobby', 'Status: Kept as is', 'Board: Changed',
    'Renamed a part.', 'Clock: Not possible on this version', 'clock: a known part']) expect(text).toContain(line);
  expect(card()!.querySelector('a')!.getAttribute('href')).toBe('http://server.test:4501/');
  expect(cardButton()).toBeNull();
  expect(app!.button('Close')).toBeUndefined();
});

it('names the running version when done, and stays closed once closed', async () => {
  const storage = memory();
  answers[VERSION] = { current: '1.3.0', latest: '1.3.0' };
  answers[UPGRADE] = upgradeOf('done');
  await open({ storage });
  expect(card()!.textContent).toContain('GUSTA 1.3.0 is running.');
  await app!.click('Close');
  expect(card()).toBeNull();
  await app!.unmount();
  await open({ storage });
  expect(card()).toBeNull();
});

it('shows why an upgrade failed until it is closed, and a newer version instead of an old result', async () => {
  answers[UPGRADE] = upgradeOf('failed', { reason: 'prod did not start on 1.3.0 and returned to 1.2.0' });
  await open();
  expect(card()!.textContent).toContain('The update to 1.3.0 failed.');
  expect(card()!.textContent).toContain('returned to 1.2.0');
  expect(headerButton()).not.toBeNull();
  await app!.click('Close');
  expect(card()).toBeNull();
  await app!.unmount();

  answers[VERSION] = { current: '1.2.0', latest: '1.4.0' };
  await open();
  expect(card()!.textContent).toContain('GUSTA 1.4.0 is available.');
  expect(card()!.textContent).not.toContain('failed');
});

it('shows why a start was refused, also with the notice closed', async () => {
  await open();
  await app!.click('Close');
  app!.post.mockRejectedValueOnce(new HttpError(409, { error: 'There is no newer published version.' }));
  await press(headerButton()!);
  expect(card()!.querySelector('[role="alert"]')!.textContent)
    .toBe('Could not start the update.There is no newer published version.');
  await app!.click('Close');
  expect(card()).toBeNull();
});

it('offers no start on the dev instance', async () => {
  answers['/api/session'] = { paired: true, instance: 'dev' };
  await open();
  expect(card()!.textContent).toContain('GUSTA 1.3.0 is available.');
  expect(cardButton()).toBeNull();
  expect(headerButton()).toBeNull();
});

it('speaks Korean', async () => {
  await open({ language: 'ko' });
  expect(card()!.textContent).toContain('새 버전 GUSTA 1.3.0이 있습니다.');
  expect(cardButton()!.textContent).toBe('업데이트');
  expect(headerButton()!.textContent).toBe('1.3.0 업데이트');
  await report(upgradeOf('moving', { waits: 'answer' }));
  expect(card()!.textContent).toContain('답하는 중인 대화가 끝나면 prod로 넘깁니다.');
});
