import { act } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { HttpError } from '../../api/transport';
import { mount, project } from '../../test/harness';

const ROOMS = '/api/rooms';
const KIT = '/api/rooms/sample/kit';
const older = { state: 'older', installed: '1.2.0', server: '1.3.0' };
const missing = { state: 'missing', installed: null, server: '1.3.0' };
const current = { state: 'current', installed: '1.3.0', server: '1.3.0' };
const OLDER = 'This project’s GUSTA 1.2.0 is older than the server’s 1.3.0.';
const MISSING = 'GUSTA is not installed in this project.';
const WORKING = 'A turn or a run works in this room. Press when it has ended.';
const change = (state: string, more: object = {}) => ({ state, action: 'update', from: '1.2.0', to: '1.3.0', ...more });
const roomWith = (kit: object, state = 'idle') => ({ ...project, state, status: '', kit });

let answers: Record<string, unknown>;
let app: Awaited<ReturnType<typeof mount>> | undefined;
beforeEach(() => { answers = { [ROOMS]: [roomWith(older)], [KIT]: { state: 'idle' } }; });
afterEach(async () => {
  await app?.unmount();
  app = undefined;
});

async function open(options: Parameters<typeof mount>[0] = {}) {
  app = await mount({ answers, ...options });
  await app.open();
  return app;
}

const card = () => app!.host.querySelector('section[aria-label="GUSTA"]');
const cardButtons = () => [...card()!.querySelectorAll('button')];
const draft = () => app!.host.querySelector<HTMLTextAreaElement>('#draft');
const yammy = () => app!.host.querySelector<HTMLButtonElement>('.yammy-button')!;
const described = (element: Element) => document.getElementById(element.getAttribute('aria-describedby') ?? '')?.textContent;
const press = (button: HTMLButtonElement) => act(async () => button.click());
/** The server changes its rooms and tells it. */
async function rooms(kit: object, state = 'idle') {
  answers[ROOMS] = [roomWith(kit, state)];
  await app!.emit({ stream: 'lobby', kind: 'rooms', data: null });
}
/** The server changes its record of the change and tells it on the system stream. */
async function report(data: object) {
  answers[KIT] = data;
  await app!.emit({ stream: 'system', kind: 'kit' as 'owner', data: { id: 'sample', ...data } });
}
it.each([['older', older, OLDER, 'Update'], ['missing', missing, MISSING, 'Install']])(
  'puts a card with one button in the place of the input box of a room whose GUSTA is %s', async (_state, kit, reason, action) => {
    answers[ROOMS] = [roomWith(kit)];
    await open();
    await app!.frame({ type: 'start', text: 'What was said before' });
    await app!.frame({ type: 'answer', text: 'An earlier answer' });
    expect(draft()).toBeNull();
    expect(card()!.textContent).toContain(reason);
    expect(cardButtons().map((button) => button.textContent)).toEqual([action]);
    expect(cardButtons()[0].disabled).toBe(false);
    expect(app!.host.textContent).toContain('An earlier answer');
    for (const view of ['Previews', 'Progress']) {
      expect(app!.button(view)!.disabled).toBe(false);
      await app!.click(view);
      expect(app!.button(view)!.getAttribute('aria-pressed')).toBe('true');
    }
  });

it('dims the Yammy button and the header’s new conversation with the same reason', async () => {
  await open();
  expect(yammy().getAttribute('aria-disabled')).toBe('true');
  expect(described(yammy())).toBe(OLDER);
  const button = app!.button('New conversation')!;
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(described(button)).toBe(OLDER);
  await press(button);
  expect(app!.post).not.toHaveBeenCalled();
});

it('dims the card’s button with the reason while the room works and leaves a working turn its Stop', async () => {
  answers[ROOMS] = [roomWith(older, 'working')];
  await open();
  await app!.frame({ type: 'start', text: 'Go on' });
  const [button] = cardButtons();
  expect(button.disabled).toBe(true);
  expect(described(button)).toBe(WORKING);
  await app!.click('Stop');
  expect(app!.frames()).toContainEqual(expect.objectContaining({ type: 'interrupt' }));

  await app!.frame({ type: 'answer', text: 'Done' });
  await rooms(older);
  expect(cardButtons()[0].disabled).toBe(false);
  expect(card()!.textContent).not.toContain(WORKING);
  expect(app!.button('Stop')).toBeUndefined();
});

it('shows that the update runs, then what changed, and gives the input box back', async () => {
  await open();
  let answer!: () => void;
  app!.post.mockImplementationOnce(() => new Promise((resolve) => {
    answer = () => {
      answers[ROOMS] = [roomWith(current)];
      answers[KIT] = change('done', { commit: '0123456789abcdef', publish: 'published' });
      resolve(answers[KIT]);
    };
  }));
  const [button] = cardButtons();
  await press(button);
  expect(button.disabled).toBe(true);
  expect(button.textContent).toContain('In progress');
  expect(card()!.querySelector('[role="progressbar"]')!.getAttribute('aria-label')).toBe('Updating GUSTA');
  await press(button);
  await report(change('running'));
  await act(async () => answer());
  expect(app!.post.mock.calls).toEqual([[KIT, {}]]);
  expect(draft()).not.toBeNull();
  expect(card()!.textContent).toContain('Updated GUSTA from 1.2.0 to 1.3.0.');
  expect(card()!.textContent).toContain('Commit 01234567 holds GUSTA’s own files.');
  expect(card()!.textContent).toContain('The commit was published.');
  expect(yammy().getAttribute('aria-disabled')).toBeNull();
  await app!.click('Close');
  expect(card()).toBeNull();
});

it('shows why the update failed and keeps the button', async () => {
  await open();
  app!.post.mockImplementationOnce(async () => {
    answers[KIT] = change('failed', { error: 'Nothing was changed. A step failed: no space' });
    throw new HttpError(424, { error: 'Nothing was changed. A step failed: no space', reason: 'failed', files: [] });
  });
  await press(cardButtons()[0]);
  expect(card()!.querySelector('[role="alert"]')!.textContent).toBe('Nothing was changed. A step failed: no space');
  expect(cardButtons().map((button) => button.textContent)).toEqual(['Update']);
  expect(cardButtons()[0].disabled).toBe(false);
  expect(draft()).toBeNull();

  // A refusal before anything started leaves the server's record, and its own reason is shown.
  app!.post.mockImplementationOnce(async () => { throw new HttpError(409, { error: 'A turn or a run works in this room.' }); });
  await press(cardButtons()[0]);
  expect(card()!.querySelector('[role="alert"]')!.textContent).toBe('A turn or a run works in this room.');
});

const REFUSED = 'The land branch was not reached.';
const HELD = 'The land branch has the update.';
it.each([
  ['en', 'committed', undefined, HELD],
  ['ko', 'committed', undefined, '반영 브랜치에도 업데이트가 들어갔습니다.'],
  ['en', 'refused', 'Commit <b>README.md</b> first.', REFUSED],
  ['ko', 'refused', 'Commit <b>README.md</b> first.', '반영 브랜치에는 전달하지 못했습니다.'],
  ['en', 'same', undefined, undefined],
  ['en', null, undefined, undefined],
] as const)('says in %s what the land branch got: %s', async (language, land, landDetail, line) => {
  await open({ language });
  answers[ROOMS] = [roomWith(current)];
  await report(change('running'));
  await report(change('done', { publish: 'off', land, landDetail }));
  await rooms(current);
  const text = card()!.textContent!;
  if (line) expect(text).toContain(line);
  else expect(text).not.toMatch(/land branch/i);
  if (landDetail) expect(text).toContain(landDetail);
  expect(card()!.querySelector('b')).toBeNull();
  expect(draft()).not.toBeNull();
});

it('follows an install that another device started, and takes no old one for news', async () => {
  answers[ROOMS] = [roomWith(current)];
  await open();
  // The journal replays what ended long ago.
  await report(change('done'));
  expect(card()).toBeNull();

  await rooms(missing);
  await report(change('running', { action: 'install', from: null }));
  expect(cardButtons()[0].disabled).toBe(true);
  expect(card()!.querySelector('[role="progressbar"]')!.getAttribute('aria-label')).toBe('Installing GUSTA');
  await report(change('done', { action: 'install', from: null, publish: 'off' }));
  await rooms(current);
  expect(card()!.textContent).toContain('Installed GUSTA 1.3.0.');
  expect(card()!.textContent).toContain('The commit was not published.');
  expect(draft()).not.toBeNull();
});

it('says that the server is behind a newer GUSTA and holds nothing', async () => {
  answers[ROOMS] = [roomWith({ state: 'newer', installed: '1.4.0', server: '1.3.0' })];
  await open();
  expect(app!.host.textContent).toContain('The server is behind: it runs GUSTA 1.3.0, this project has 1.4.0.');
  expect(card()).toBeNull();
  expect(draft()).not.toBeNull();
  expect(yammy().getAttribute('aria-disabled')).toBeNull();
  expect(app!.button('New conversation')!.getAttribute('aria-disabled')).toBeNull();
});

it('marks a held room on home beside its other state', async () => {
  answers[ROOMS] = [
    roomWith(older, 'working'),
    { id: 'bare', name: 'Bare project', state: 'idle', status: '', kit: missing },
    { id: 'fine', name: 'Fine project', state: 'idle', status: '', kit: current },
  ];
  app = await mount({ answers });
  const row = (name: string) => [...app!.host.querySelectorAll('.room-row')]
    .find((element) => element.querySelector('strong')!.textContent === name)!;
  expect(row('Sample project').querySelector('.kit-mark')!.textContent).toBe('Update');
  expect(row('Sample project').querySelector('small')!.textContent).toBe('Working');
  expect(row('Bare project').querySelector('.kit-mark')!.textContent).toBe('Install');
  expect(row('Fine project').querySelector('.kit-mark')).toBeNull();
});

it('shows an external session the card without its button and nothing to send with', async () => {
  answers['/api/session'] = { plane: 'external', state: 'active', projects: [project], lobby: false, minutes: 30, language: 'en' };
  await open();
  expect(card()!.textContent).toContain(OLDER);
  expect(card()!.textContent).toContain('A trusted device can install or update it.');
  expect(cardButtons()).toEqual([]);
  expect(draft()).toBeNull();
  await report(change('running'));
  expect(app!.get.mock.calls.map(([path]) => path)).not.toContain(KIT);
});
