import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { LIVE_VIEW } from '../../api/live';
import { HttpError } from '../../api/transport';
import { mount, project, roomView } from '../../test/harness';

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const LIVE = `/api/rooms/${project.id}/live`;
const commit = { id: '3f2a91c0d4e5', subject: 'Tidy the sign-in page', at: '2026-01-04T00:00:00.000Z',
  publishedAt: '2026-01-05T03:00:00.000Z', version: 'v1' };
const running = {
  hosting: true, state: 'running', running: true, addresses: ['https://app.example.test/', 'https://other.example.test/'],
  commands: true, commit, ahead: 4, versions: [], lastBuild: { version: 'v1', commit: commit.id, ok: true, reason: null, at: '' },
  valuesNewer: false, keepsEnding: false, publishing: null,
};
const publishing = { ...running, state: 'publishing', publishing: { step: 'build', commit: '8b10c2e' } };
const failedBuild = { version: 'v2', commit: '8b10c2e', ok: false, reason: 'Two type errors.', at: '' };
const notSetUp = { ...running, state: 'not set up', running: false, addresses: [], commands: false, commit: null, ahead: null, lastBuild: null };

const host = () => app!.host;
const view = () => host().querySelector<HTMLElement>('.chat-scroll')!;
const card = () => view().querySelector('section')!.textContent!;
const primary = () => view().querySelector<HTMLButtonElement>('button.primary');
const label = () => primary()!.querySelector('.pending-button-label')!.textContent;
const pressed = (name: string) => [...view().querySelectorAll('button')]
  .find((button) => button.querySelector('.pending-button-label')?.textContent === name);
const press = (name: string) => act(async () => pressed(name)!.click());
const alertText = () => view().querySelector('[role="alert"]')?.textContent;

/** The room at its Live view. A change of `answers[LIVE]` is what the next read gets. */
async function openLive(state: unknown) {
  const answers: Record<string, unknown> = { [LIVE]: state };
  app = await mount({ answers });
  await app.open(roomView);
  await app.click('Live');
  return answers;
}
const told = (data: object) => app!.emit({ stream: roomView.stream, kind: 'live' as never, data });
/** Holds the answer of the next press. */
function holdPost() {
  let settle!: { resolve: (value: unknown) => void; reject: (error: unknown) => void };
  app!.post.mockImplementationOnce(() => new Promise((resolve, reject) => { settle = { resolve, reject }; }));
  return { resolve: (value: unknown) => act(async () => settle.resolve(value)), reject: (error: unknown) => act(async () => settle.reject(error)) };
}

it('is the fourth view, reads the product when it opens and sends nothing', async () => {
  app = await mount({ answers: { [LIVE]: running } });
  await app.open(roomView);
  expect([...host().querySelectorAll('.room-tabs button')].map((tab) => tab.textContent)).toEqual(['Chat', 'Previews', 'Progress', 'Live']);
  const reads = () => app!.get.mock.calls.filter(([path]) => path === LIVE).length;
  expect(reads()).toBe(0);
  await app.click('Live');
  expect(reads()).toBe(1);
  expect(card()).toContain('Running');
  expect(app.post).not.toHaveBeenCalled();
});

it('shows the product alone at the top with the publish button directly under it', async () => {
  await openLive(running);
  for (const words of ['Running', 'app.example.test', '3f2a91c', 'Tidy the sign-in page', 'Published ']) expect(card()).toContain(words);
  expect(card()).not.toContain('other.example.test');
  const [first, second] = view().children;
  expect(first.matches('section.chat-card')).toBe(true);
  expect([...second.children]).toEqual([primary()]);
});

it.each([
  ['publishing', publishing, ['Publishing · building'], ['failed']],
  ['stopped', { ...running, state: 'stopped', running: false }, ['Stopped'], ['not running']],
  ['failed beside an earlier version', { ...running, state: 'failed', lastBuild: failedBuild },
    ['Failed', 'Two type errors.', 'The earlier version keeps running.'], ['not running']],
  ['failed at the first publishing', { ...notSetUp, state: 'failed', lastBuild: failedBuild }, ['Two type errors.', 'ask for it'], ['earlier']],
  ['failed by itself', { ...running, state: 'failed', running: false }, ['The product is not running.'], ['publishing failed']],
  ['stopped after a failed publishing', { ...running, state: 'stopped', running: false, lastBuild: failedBuild }, ['Stopped', 'Two type errors.'], ['earlier']],
  ['ending again and again', { ...running, state: 'failed', running: false, keepsEnding: true }, ['keeps ending'], ['is not running']],
  ['older than the values', { ...running, valuesNewer: true }, ['older than the saved environment values'], []],
  ['without an address', { ...running, addresses: [] }, ['no public address yet'], []],
])('says in words what is so: %s', async (_name, state, words, absent) => {
  await openLive(state);
  for (const said of words) expect(card()).toContain(said);
  for (const unsaid of absent) expect(card()).not.toContain(unsaid);
});

it('says how to ask for hosting and offers no button while nothing is set up', async () => {
  const answers = await openLive(notSetUp);
  expect(card()).toContain('Not set up');
  expect(card()).toContain('ask for it in this room’s chat');
  expect(view().querySelector('button, a')).toBeNull();
  // A server that cannot host says why instead.
  answers[LIVE] = { ...notSetUp, hosting: false, reason: 'This server has no project user.' };
  await told({ change: 'values' });
  expect(card()).toContain('This server has no project user.');
  expect(card()).not.toContain('ask for it');
});

it.each([[4, 'Publish · 4 commits ahead'], [1, 'Publish · 1 commit ahead'], [0, 'Publish · 0 commits ahead'],
  [null, 'Publish · commits ahead not known']])('says how far the release branch is ahead: %s', async (ahead, words) => {
  await openLive({ ...running, ahead });
  expect(label()).toBe(words);
});

it('shows a publishing as in progress at once and as done only after the server says so', async () => {
  const answers = await openLive(running);
  const answer = holdPost();
  await press('Publish · 4 commits ahead');
  expect(app!.post.mock.calls).toEqual([[`${LIVE}/publish`, {}]]);
  expect(primary()!.getAttribute('aria-busy')).toBe('true');
  expect(primary()!.disabled).toBe(true);
  expect(card()).toContain('Running');

  answers[LIVE] = publishing;
  await answer.resolve(publishing);
  expect(card()).toContain('Publishing · building');
  expect(primary()!.getAttribute('aria-busy')).toBe('true');

  // The event alone brings the end.
  answers[LIVE] = { ...running, commit: { ...commit, id: '8b10c2e00000', subject: 'Add a search' }, ahead: 0 };
  await told({ change: 'published', version: 'v2' });
  expect(card()).toContain('8b10c2e Add a search');
  expect(primary()!.getAttribute('aria-busy')).toBeNull();
  expect(label()).toBe('Publish · 0 commits ahead');
});

it('shows why a publishing was refused, gives the button back and drops the reason after one that went well', async () => {
  await openLive(running);
  const answer = holdPost();
  await press('Publish · 4 commits ahead');
  await answer.reject(new HttpError(409, { error: 'The product is being stopped now.' }));
  expect(alertText()).toBe('The product is being stopped now.');
  expect(primary()!.disabled).toBe(false);
  await told({ change: 'published' });
  expect(alertText()).toBeUndefined();

  app!.post.mockRejectedValueOnce(new HttpError(424, null));
  await press('Publish · 4 commits ahead');
  expect(alertText()).toBe('The server did not do this and gave no reason.');
});

it('lets the state decide when a press got no answer', async () => {
  const answers = await openLive(running);
  const answer = holdPost();
  await press('Publish · 4 commits ahead');
  answers[LIVE] = publishing;
  await answer.reject(new TypeError('offline'));
  expect(card()).toContain('Publishing');
  expect(alertText()).toBeUndefined();
});

it('stops without another question, offers the start in its place and opens the first address', async () => {
  const answers = await openLive(running);
  const link = view().querySelector('a')!;
  expect([link.textContent, link.href]).toEqual(['Open', 'https://app.example.test/']);

  const stopped = { ...running, state: 'stopped', running: false };
  const answer = holdPost();
  await press('Stop');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(app!.post.mock.calls).toEqual([[`${LIVE}/stop`, {}]]);
  expect(pressed('Stop')!.getAttribute('aria-busy')).toBe('true');
  expect(card()).toContain('Running');
  answers[LIVE] = stopped;
  await answer.resolve(stopped);
  expect(card()).toContain('Stopped');
  expect(pressed('Stop')).toBeUndefined();

  app!.post.mockRejectedValueOnce(new HttpError(424, { error: 'It did not start.' }));
  await press('Start');
  expect(app!.post).toHaveBeenLastCalledWith(`${LIVE}/start`, {});
  expect(alertText()).toBe('It did not start.');
});

it('says that it could not be read, keeps what it showed and waits for the connection', async () => {
  const answers = await openLive({ state: 'unheard of' });
  expect(alertText()).toBe('Could not read what this project hosts.');
  answers[LIVE] = running;
  await app!.connect('lost');
  await app!.connect('online');
  expect(alertText()).toBeUndefined();
  await app!.connect('lost');
  expect(card()).toContain('Running');
  expect([primary()!.disabled, pressed('Stop')!.disabled]).toEqual([true, true]);
});

it('follows the release branch without an event and tells no count that it could not confirm', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const answers = await openLive({ ...running, ahead: 0 });
  const reads = () => app!.get.mock.calls.filter(([path]) => path === LIVE).length;
  const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(LIVE_VIEW.refreshMs); });
  expect(label()).toBe('Publish · 0 commits ahead');
  answers[LIVE] = { ...running, ahead: 2 };
  await wait();
  expect(label()).toBe('Publish · 2 commits ahead');

  answers[LIVE] = null;
  await wait();
  expect(label()).toBe('Publish · commits ahead not known');
  expect(card()).toContain('Running');
  answers[LIVE] = { ...running, ahead: 3 };
  await wait();
  expect(label()).toBe('Publish · 3 commits ahead');
  await app!.connect('lost');
  expect(label()).toBe('Publish · commits ahead not known');
  await app!.connect('online');
  expect(label()).toBe('Publish · 3 commits ahead');

  // A hidden page asks nothing until the owner returns, and a closed view nothing at all.
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const before = reads();
  await wait();
  expect(reads()).toBe(before);
  visibility.mockReturnValue('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(reads()).toBe(before + 1);
  await app!.click('Chat');
  await wait();
  expect(reads()).toBe(before + 1);
});

it('takes the count back at its limit while the refresh still waits for its answer', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  await openLive({ ...running, ahead: 0 });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const reads = () => app!.get.mock.calls.filter(([path]) => path === LIVE).length;
  const before = reads();
  let answer!: (value: unknown) => void;
  const get = app!.get.getMockImplementation()!;
  app!.get.mockImplementation((path) => path === LIVE ? new Promise<never>((resolve) => { answer = resolve as typeof answer; }) : get(path));
  await wait(LIVE_VIEW.refreshMs);
  expect(reads()).toBe(before + 1);
  expect(label()).toBe('Publish · 0 commits ahead');
  await wait(LIVE_VIEW.staleMs - LIVE_VIEW.refreshMs);
  expect(reads()).toBe(before + 1);
  expect(label()).toBe('Publish · commits ahead not known');
  expect(card()).toContain('Running');
  await act(async () => answer({ ...running, ahead: 2 }));
  expect(label()).toBe('Publish · 2 commits ahead');
});

it('keeps a stop that runs on the server in progress, and gives it back when it failed', async () => {
  const answers = await openLive({ ...running, running: false, changing: 'stop' });
  expect(card()).toContain('Running');
  expect(card()).not.toContain('not running');
  expect(pressed('Stop')!.getAttribute('aria-busy')).toBe('true');
  expect([pressed('Start'), primary()!.disabled]).toEqual([undefined, true]);
  answers[LIVE] = running;
  await told({ change: 'stop-failed' });
  expect(card()).toContain('Running');
  expect([pressed('Stop')!.disabled, primary()!.disabled]).toEqual([false, false]);
});

it.each([['Stop', 'stop'], ['Publish · 4 commits ahead', 'publish']])('settles a press by the state after a reconnection, and a late answer changes nothing: %s', async (name, change) => {
  const answers = await openLive(running);
  const answer = holdPost();
  await press(name);
  // An event during the press does not settle it.
  await told({ change: 'values' });
  expect(primary()!.disabled).toBe(true);
  await app!.connect('lost');
  // The server still works on it when the connection is back.
  answers[LIVE] = change === 'stop' ? { ...running, changing: 'stop' } : publishing;
  await app!.connect('online');
  expect(primary()!.disabled).toBe(true);
  answers[LIVE] = { ...running, state: 'stopped', running: false, ahead: 0 };
  await told({ change: 'stopped' });
  expect(card()).toContain('Stopped');
  expect([pressed('Start')!.disabled, primary()!.disabled]).toEqual([false, false]);
  await answer.resolve(running);
  expect(card()).toContain('Stopped');
  expect(label()).toBe('Publish · 0 commits ahead');
});

it('drops a late refusal of a press that a reconnection settled, and leaves the next press alone', async () => {
  const answers = await openLive(running);
  const first = holdPost();
  await press('Stop');
  await app!.connect('lost');
  answers[LIVE] = null;
  await app!.connect('online');
  // Nothing was confirmed yet.
  expect(pressed('Stop')!.disabled).toBe(true);
  answers[LIVE] = running;
  await told({ change: 'values' });
  expect(pressed('Stop')!.disabled).toBe(false);
  const second = holdPost();
  await press('Stop');
  await first.reject(new HttpError(409, { error: 'Too late.' }));
  expect(alertText()).toBeUndefined();
  expect(pressed('Stop')!.getAttribute('aria-busy')).toBe('true');
  answers[LIVE] = { ...running, state: 'stopped', running: false };
  await second.resolve(answers[LIVE]);
  expect(card()).toContain('Stopped');
});

it('has no English left in Korean', async () => {
  app = await mount({ language: 'ko', answers: { [LIVE]: { ...running, addresses: [], valuesNewer: true, commit: { ...commit, id: '1234567', subject: '정리' } } } });
  await app.open(roomView);
  await app.click('라이브');
  expect(label()).toBe('배포 · 4커밋 앞섬');
  expect(view().textContent).not.toMatch(/[A-Za-z]{2,}/);
});
