import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { readReleases, refreshReleases, releasesPath } from '../../api/releases';
import { HttpError } from '../../api/transport';
import { createEngine } from '../../mock/engine';
import { createMockTransport } from '../../mock/transport';
import { mount, project, roomView } from '../../test/harness';

const LIVE = `/api/rooms/${project.id}/live`;
const RELEASES = `/api/rooms/${project.id}/releases`;

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.restoreAllMocks();
});

const running = {
  hosting: true, state: 'running', running: true, addresses: ['https://app.example.test/'], commands: true,
  commit: { id: '3f2a91c0d4e5', subject: 'Tidy the sign-in page', at: '', publishedAt: '2026-01-05T03:00:00.000Z', version: 'v1' },
  ahead: 4, versions: [], lastBuild: null, valuesNewer: false, keepsEnding: false, publishing: null,
};
const release = (name: string, date: string) => ({ name, date, entries: [{ task: 'T001', text: `Change of ${name}` }, { task: null, text: 'A small fix' }] });
const answer = (over: object = {}) => ({
  record: true, newest: { name: '0.3.0', date: '260105' }, published: null, publishedAt: running.commit.publishedAt,
  waiting: [{ task: 'T009', text: 'A list that waits' }, { task: null, text: 'Another one' }],
  releases: [release('0.3.0', '260105'), release('0.2.0', '260103')], next: null, ...over,
});

const view = () => app!.host.querySelector<HTMLElement>('.chat-scroll')!;
const card = () => view().querySelector('section')!.textContent;
const cards = () => [...view().querySelectorAll('.release-record > .chat-card')].map(({ textContent }) => textContent);
const press = (element: Element | null) => act(async () => (element as HTMLElement).click());
const viewWord = (name: string) => [...app!.host.querySelectorAll<HTMLButtonElement>('.room-tabs button')]
  .find((button) => button.textContent === name)!;
const tabs = () => [...app!.host.querySelectorAll<HTMLButtonElement>('.tab-row [role="tab"]')];
const chosen = () => tabs().find((tab) => tab.getAttribute('aria-selected') === 'true')!.textContent;
const asked = () => app!.get.mock.calls.map(([path]) => String(path)).filter((path) => path.startsWith(RELEASES));

/** A device's storage that keeps what is written. */
function device(stored: Record<string, string> = {}) {
  const values = new Map(Object.entries(stored));
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}

async function openStatus(answers: Record<string, unknown>, options: Parameters<typeof mount>[0] = {}) {
  app = await mount({ ...options, answers: { [LIVE]: running, ...answers } });
  await app.open(roomView);
  await app.click(options.language === 'ko' ? '상태' : 'Status');
}

it('opens Status on Progress the first time, and then on the tab this device showed last', async () => {
  const storage = device();
  await openStatus({ [RELEASES]: answer() }, { storage });
  expect(tabs().map((tab) => tab.textContent)).toEqual(['Progress', 'Live', 'Change Log']);
  expect(chosen()).toBe('Progress');
  await app!.click('Change Log');
  expect(storage.getItem('gusta:status-tab')).toBe('changelog');
  await press(viewWord('Chat'));
  await press(viewWord('Status'));
  expect(chosen()).toBe('Change Log');
  await app!.unmount();
  await openStatus({}, { storage: device({ 'gusta:status-tab': 'no such tab' }) });
  expect(chosen()).toBe('Progress');
});

it('scrolls the tab line to the chosen tab where the three do not fit, by a press, by a key and when it opens', async () => {
  // Three tabs of 200 in a line that shows 300: a phone of 320 CSS px with text twice as large.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
    return [...this.parentElement?.children ?? []].indexOf(this) * 200;
  });
  const storage = device();
  await openStatus({ [RELEASES]: answer() }, { storage });
  const row = () => app!.host.querySelector<HTMLElement>('.tab-row')!;
  expect(row().scrollLeft).toBe(0);
  await app!.click('Live');
  expect(row().scrollLeft).toBe(150);
  await act(async () => row().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect([chosen(), document.activeElement!.textContent, row().scrollLeft]).toEqual(['Change Log', 'Change Log', 350]);
  await press(viewWord('Chat'));
  await press(viewWord('Status'));
  expect([chosen(), row().scrollLeft]).toEqual(['Change Log', 350]);
  const theme = readFileSync('src/theme.css', 'utf8');
  expect(row().className).toContain('one-line');
  expect(theme).toMatch(/\.tab-row\.one-line \{ @apply relative overflow-x-auto [^}]*touch-action: pan-x;/);
  expect(theme).toMatch(/\.tab-row\.one-line button \{ @apply whitespace-nowrap [^}]*flex: 1 0 auto;/);
});

it('gives an external session no Live tab, and neither reads nor writes the stored tab', async () => {
  const storage = { getItem: vi.fn((key: string) => key === 'gusta:status-tab' ? 'live' : null), setItem: vi.fn() };
  await openStatus({ [RELEASES]: answer(), '/api/session':
    { plane: 'external', state: 'active', projects: 'all', lobby: true, minutes: 30, language: 'en' } }, { storage });
  expect(tabs().map((tab) => tab.textContent)).toEqual(['Progress', 'Change Log']);
  expect(chosen()).toBe('Progress');
  await app!.click('Change Log');
  expect(storage.getItem.mock.calls.map(([key]) => key)).not.toContain('gusta:status-tab');
  expect(storage.setItem.mock.calls.map(([key]) => key)).not.toContain('gusta:status-tab');
  expect(app!.get.mock.calls.map(([path]) => path)).not.toContain(LIVE);
});

it('names on the Live card the published release with its date, and a newer one when there is one', async () => {
  await openStatus({ [RELEASES]: answer() });
  await app!.click('Live');
  for (const said of ['Running', 'app.example.test', '3f2a91c', 'Published: 0.3.0 · January 5, 2026']) expect(card()).toContain(said);
  expect(card()).not.toContain('Newer release');
  expect(view().firstElementChild!.tagName).toBe('SECTION');
  await app!.unmount();
  await openStatus({ [RELEASES]: answer({ published: { name: '0.2.0', date: '260103' } }) });
  await app!.click('Live');
  expect(card()).toContain('Published: 0.2.0 · January 3, 2026Newer release: 0.3.0 · January 5, 2026');
});

it('shows the newest release and its date in a room that hosts no product', async () => {
  await openStatus({ [LIVE]: { ...running, state: 'not set up', running: false, addresses: [], commands: false, commit: null, ahead: null },
    [RELEASES]: answer() });
  await app!.click('Live');
  expect(card()).toContain('No hosted product.');
  expect(card()).toContain('0.3.0 · January 5, 2026');
  expect(card()).not.toContain('Published');
});

it('says on Live that the release record could not be read, reads it again and keeps what it had', async () => {
  let broken = true;
  const room = { ...project, state: 'idle', status: '' };
  const answers: Record<string, unknown> = { [LIVE]: running, '/api/rooms': [room] };
  Object.defineProperty(answers, RELEASES, { enumerable: true, get: () => {
    if (broken) throw new HttpError(424, {});
    return answer();
  } });
  app = await mount({ answers });
  await app.open(roomView);
  await app.click('Status');
  await app.click('Live');
  const alert = () => view().querySelector('[role="alert"]')?.textContent;
  expect(card()).toContain('Running');
  expect(alert()).toBe('Could not read the release record.');
  broken = false;
  await app.click('Try again');
  expect(alert()).toBeUndefined();
  expect(card()).toContain('Published: 0.3.0');
  // A change of the room reads again.
  broken = true;
  answers['/api/rooms'] = [{ ...room, state: 'working' }];
  await app.emit({ stream: 'system', kind: 'rooms', data: null });
  expect(alert()).toBe('Could not read the release record.');
  expect(card()).toContain('Published: 0.3.0');
});

/** Live open on version one, and what the server answers once it went back to an earlier version. */
async function returned() {
  const answers: Record<string, unknown> = { [LIVE]: running, [RELEASES]: answer() };
  app = await mount({ answers });
  await app.open(roomView);
  await app.click('Status');
  await app.click('Live');
  expect(card()).toContain('Published: 0.3.0');
  expect(asked()).toHaveLength(1);
  const publishedAt = '2026-01-06T03:00:00.000Z';
  return {
    answers, live: { ...running, commit: { ...running.commit, id: '9b8c7d6e5f40', publishedAt } },
    record: answer({ published: { name: '0.2.0', date: '260103' }, publishedAt }),
    // In a room whose state does not change.
    tell: () => app!.emit({ stream: roomView.stream, kind: 'live' as never, data: { change: 'published' } }),
  };
}
const held = () => {
  let settle!: (value: unknown) => void;
  const value = new Promise((resolve) => { settle = resolve; });
  return { value, settle: (answered: unknown) => act(async () => settle(answered)) };
};

it('reads the release again when Live shows another version first, and names none until that answer', async () => {
  const { answers, live, record, tell } = await returned();
  const waits = held();
  Object.assign(answers, { [LIVE]: live, [RELEASES]: waits.value });
  await tell();
  expect(card()).toContain('9b8c7d6');
  expect(asked()).toHaveLength(2);
  expect(card()).not.toContain('Published:');
  await waits.settle(record);
  expect(card()).toContain('Published: 0.2.0 · January 3, 2026Newer release: 0.3.0');
  expect(asked()).toHaveLength(2);
});

it('names no release beside the version before when the release record answers first', async () => {
  const { answers, live, record, tell } = await returned();
  const waits = held();
  Object.assign(answers, { [LIVE]: waits.value, [RELEASES]: record });
  await tell();
  // The room's state changes meanwhile, which reads the record.
  answers['/api/rooms'] = [{ ...project, state: 'working', status: '' }];
  await app!.emit({ stream: 'system', kind: 'rooms', data: null });
  expect(card()).toContain('3f2a91c');
  expect(card()).not.toContain('Published:');
  await waits.settle(live);
  expect(card()).toContain('9b8c7d6');
  expect(card()).toContain('Published: 0.2.0 · January 3, 2026Newer release: 0.3.0');
});

it('keeps the Change Log over a refresh that failed, and says so with a retry', async () => {
  const answers: Record<string, unknown> = { [RELEASES]: answer() };
  await openStatus(answers);
  await app!.click('Change Log');
  expect(cards()).toHaveLength(3);
  const alert = () => app!.host.querySelector('[role="tabpanel"] [role="alert"]')?.textContent;
  app!.get.mockImplementation(async (path: string) => {
    if (path === RELEASES) throw new HttpError(424, {});
    if (path === '/api/rooms') return [{ ...project, state: 'working', status: '' }];
    throw new HttpError(404, null);
  });
  await app!.emit({ stream: 'system', kind: 'rooms', data: null });
  expect(alert()).toBe('Could not read the release record.');
  expect(cards()).toHaveLength(3);
  app!.get.mockImplementation(async () => answer({ waiting: [] }));
  await app!.click('Try again');
  expect(alert()).toBeUndefined();
  expect(cards()).toHaveLength(2);
});

it('shows on Change Log the waiting entries with their count, then each release newest first', async () => {
  await openStatus({ [RELEASES]: answer() });
  await app!.click('Change Log');
  expect(cards()).toEqual([
    'Waiting for the next release (2)A list that waits · T009Another one',
    '0.3.0January 5, 2026Change of 0.3.0 · T001A small fix',
    '0.2.0January 3, 2026Change of 0.2.0 · T001A small fix',
  ]);
  expect(view().querySelector('button')).toBeNull();
  expect(app!.post).not.toHaveBeenCalled();
});

it('says in one line that there is no release record', async () => {
  await openStatus({ [RELEASES]: { record: false, newest: null, published: null, waiting: [], releases: [], next: null } });
  await app!.click('Change Log');
  expect(view().textContent).toBe('No release record.');
});

it('asks a page at each scroll to the end, three in two scrolls, and keeps them over a change of tab', async () => {
  // Each card is 500 high, so a page that arrives moves the end away from where the owner is.
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return this.querySelectorAll('.release-record > .chat-card').length * 500;
  });
  await openStatus({ [RELEASES]: answer({ next: '0.2.0' }),
    [`${RELEASES}?before=0.2.0`]: answer({ releases: [release('0.1.0', '251230')], next: '0.1.0' }),
    [`${RELEASES}?before=0.1.0`]: answer({ releases: [release('0.0.9', '251220')], next: null }) });
  await app!.click('Change Log');
  const pages = [RELEASES, `${RELEASES}?before=0.2.0`, `${RELEASES}?before=0.1.0`];
  expect(asked()).toEqual(pages.slice(0, 1));
  const scrollToEnd = () => act(async () => {
    view().scrollTop = view().scrollHeight;
    view().dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  await scrollToEnd();
  expect(asked()).toEqual(pages.slice(0, 2));
  await scrollToEnd();
  expect(asked()).toEqual(pages);
  expect(cards()).toHaveLength(5);
  await app!.click('Progress');
  await app!.click('Change Log');
  expect(cards()).toHaveLength(5);
  expect(asked()).toHaveLength(3);
});

it('offers a failed page again', async () => {
  const older = `${RELEASES}?before=0.2.0`;
  await openStatus({ [RELEASES]: answer({ next: '0.2.0' }) });
  // jsdom lays nothing out: the view is at its end at once.
  app!.get.mockImplementationOnce(async () => { throw new HttpError(424, { error: 'The release record could not be read: gone', reason: 'failed' }); });
  await app!.click('Change Log');
  expect(asked().filter((path) => path === older)).toHaveLength(1);
  expect(view().querySelector('[role="alert"]')!.textContent).toBe('The release record could not be read: gone');
  app!.get.mockImplementationOnce(async () => answer({ releases: [release('0.1.0', '251230')], next: null }));
  await app!.click('Try again');
  expect(cards().at(-1)).toBe('0.1.0December 30, 2025Change of 0.1.0 · T001A small fix');
  expect(view().querySelector('[role="alert"]')).toBeNull();
});

it('has the texts in Korean', async () => {
  await openStatus({ [RELEASES]: answer({ published: { name: '0.2.0', date: '260103' } }) }, { language: 'ko' });
  expect(tabs().map((tab) => tab.textContent)).toEqual(['진행', '라이브', '변경 기록']);
  await app!.click('라이브');
  expect(card()).toContain('배포된 버전: 0.2.0 · 2026년 1월 3일새 릴리스: 0.3.0 · 2026년 1월 5일');
  await app!.click('변경 기록');
  expect(view().querySelector('.release-record')!.getAttribute('aria-label')).toBe('릴리스 기록');
});

it('trusts no field of another type and keeps loaded releases over a newly read first page', () => {
  expect(readReleases({ record: true, newest: { name: 7 }, waiting: [{ text: '' }, { task: 3, text: 'kept' }], releases: [{ date: '260101' }] }))
    .toEqual({ newest: null, published: null, publishedAt: null, waiting: [{ task: null, text: 'kept' }], releases: [], next: null });
  expect(readReleases({ releases: [] })).toBeUndefined();
  expect(releasesPath('a b', '0.2.0')).toBe('/api/rooms/a%20b/releases?before=0.2.0');
  const page = (names: string[], next: string | null) => ({ newest: null, published: null, publishedAt: null, waiting: [], releases: names.map((name) => ({ name, date: '', entries: [] })), next });
  const names = (record: { releases: { name: string }[] }) => record.releases.map(({ name }) => name);
  const shown = page(['3', '2', '1'], '1');
  expect(names(refreshReleases(shown, page(['4', '3'], '3')))).toEqual(['4', '3', '2', '1']);
  expect(refreshReleases(shown, page(['4', '3'], '3')).next).toBe('1');
  expect(names(refreshReleases(shown, page(['9', '8'], '8')))).toEqual(['9', '8']);
});

it('answers the read in the mock a page at a time, without a published release where nothing is hosted', async () => {
  const transport = createMockTransport(createEngine('default'));
  const first = readReleases(await transport.get(releasesPath('shop')));
  if (!first || first === 'none') throw new Error('The mock has no record for its hosted project.');
  expect(first.releases).toHaveLength(2);
  const second = readReleases(await transport.get(releasesPath('shop', first.next!)));
  expect(second !== 'none' && second?.releases[0].name).not.toBe(first.releases[1].name);
  const projects = Object.keys(createEngine('default').getState().rooms);
  const unhosted = projects.find((project) => !createEngine('default').getState().live[project]);
  if (unhosted) expect(readReleases(await transport.get(releasesPath(unhosted)))).toMatchObject({ published: null, publishedAt: null, newest: { name: '0.4.0' } });
  await expect(transport.get(releasesPath('no-such-project'))).rejects.toMatchObject({ status: 404 });
});
