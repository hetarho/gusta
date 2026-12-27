import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { readReleases, refreshReleases, releasesPath } from '../../api/releases';
import { HttpError } from '../../api/transport';
import { createEngine } from '../../mock/engine';
import { createMockTransport } from '../../mock/transport';
import { mount, project, roomView } from '../../test/harness';

const LIVE = `/api/rooms/${project.id}/live`;
const RELEASES = `/api/rooms/${project.id}/releases`;
const RECORD = `/api/rooms/${project.id}/progress`;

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
  record: true, newest: { name: '0.3.0', date: '260105' }, published: null,
  waiting: [{ task: 'T009', text: 'A list that waits' }, { task: null, text: 'Another one' }],
  releases: [release('0.3.0', '260105'), release('0.2.0', '260103')], next: null, ...over,
});

const view = () => app!.host.querySelector<HTMLElement>('.chat-scroll')!;
const line = () => view().querySelector<HTMLButtonElement>('.release-line button');
const cards = () => [...view().querySelectorAll('.release-record > .chat-card')].map(({ textContent }) => textContent);
const press = (element: Element | null) => act(async () => (element as HTMLElement).click());

async function openLive(answers: Record<string, unknown>, language = 'en') {
  app = await mount({ answers: { [LIVE]: running, ...answers }, language });
  await app.open(roomView);
  await app.click(language === 'ko' ? '라이브' : 'Live');
}

it('opens Live with one line above the hosted product: the newest release, its date and what waits', async () => {
  await openLive({ [RELEASES]: answer() });
  expect(view().firstElementChild!.contains(line())).toBe(true);
  expect(view().querySelectorAll('.release-line')).toHaveLength(1);
  expect(line()!.textContent).toBe('0.3.0 · January 5, 2026waiting 2›');
  expect(line()!.compareDocumentPosition(view().querySelector('section')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(line()!.getAttribute('aria-expanded')).toBe('false');
});

it('says waiting only while entries wait', async () => {
  await openLive({ [RELEASES]: answer({ waiting: [] }) });
  expect(line()!.textContent).toBe('0.3.0 · January 5, 2026›');
});

it('names the published release when it is not the newest', async () => {
  await openLive({ [RELEASES]: answer({ published: { name: '0.2.0', date: '260103' } }) });
  expect(line()!.textContent).toContain('Published: 0.2.0 · January 3, 2026');
});

it('has no line without a record, on a server without the read and after a read that failed', async () => {
  await openLive({ [RELEASES]: { record: false, newest: null, published: null, waiting: [], releases: [], next: null } });
  expect(line()).toBeNull();
  expect(view().firstElementChild!.tagName).toBe('SECTION');
  await app!.unmount();
  await openLive({});
  expect(line()).toBeNull();
  await app!.unmount();
  await openLive({ [RELEASES]: { releases: 'no answer' } });
  expect(line()).toBeNull();
});

it('opens the record alone under the line: the waiting entries, then each release newest first', async () => {
  await openLive({ [RELEASES]: answer(), [RECORD]: { at: '', previews: [{ id: 'p', branch: 'b', url: 'https://b.example.test/' }], proposals: [], running: { sessions: [] } } });
  await press(line());
  expect(line()!.getAttribute('aria-expanded')).toBe('true');
  expect(view().firstElementChild!.contains(line())).toBe(true);
  expect(cards()).toEqual([
    'Waiting for the next release (2)A list that waits · T009Another one',
    '0.3.0January 5, 2026Change of 0.3.0 · T001A small fix',
    '0.2.0January 3, 2026Change of 0.2.0 · T001A small fix',
  ]);
  // The product and the folded lines are not beside it, and nothing here starts a release or publishes.
  expect(view().querySelector('button.primary')).toBeNull();
  expect(view().querySelector('.record')).toBeNull();
  expect([...view().querySelectorAll('button')]).toEqual([line()]);
  expect(app!.post).not.toHaveBeenCalled();
  await press(line());
  expect(view().querySelector('.release-record')).toBeNull();
  expect(view().querySelector('button.primary')).not.toBeNull();
  expect(view().querySelector('.record')).not.toBeNull();
});

it('loads more releases at the end of the record, and offers a failed page again', async () => {
  const older = `${RELEASES}?before=0.2.0`;
  await openLive({ [RELEASES]: answer({ next: '0.2.0' }) });
  // jsdom lays nothing out: the view is at its end at once.
  app!.get.mockImplementationOnce(async () => { throw new HttpError(424, { error: 'The release record could not be read: gone', reason: 'failed' }); });
  await press(line());
  expect(app!.get.mock.calls.filter(([path]) => path === older)).toHaveLength(1);
  expect(view().querySelector('[role="alert"]')!.textContent).toBe('The release record could not be read: gone');
  expect(cards()).toHaveLength(4);
  app!.get.mockImplementationOnce(async () => answer({ releases: [release('0.1.0', '251230')], next: null }));
  await press([...view().querySelectorAll('button')].find(({ textContent }) => textContent === 'Try again')!);
  expect(cards().at(-1)).toBe('0.1.0December 30, 2025Change of 0.1.0 · T001A small fix');
  expect(view().querySelector('[role="alert"]')).toBeNull();
  expect(app!.get.mock.calls.filter(([path]) => String(path).startsWith(`${RELEASES}?`))).toHaveLength(2);
});

it('has the texts in Korean', async () => {
  await openLive({ [RELEASES]: answer({ published: { name: '0.2.0', date: '260103' }, releases: [] }) }, 'ko');
  expect(line()!.textContent).toBe('0.3.0 · 2026년 1월 5일배포된 버전: 0.2.0 · 2026년 1월 3일대기 2›');
  await press(line());
  expect(view().querySelector('.release-record')!.getAttribute('aria-label')).toBe('릴리스 기록');
  expect(view().querySelector('h3')!.textContent).toBe('다음 릴리스를 기다리는 항목 (2)');
  await app!.unmount();
  await openLive({ [RELEASES]: answer({ newest: null, releases: [] }) }, 'ko');
  expect(line()!.textContent).toBe('아직 릴리스가 없습니다대기 2›');
});

it('trusts no field of another type and keeps loaded releases over a newly read first page', () => {
  expect(readReleases({ record: true, newest: { name: 7 }, waiting: [{ text: '' }, { task: 3, text: 'kept' }], releases: [{ date: '260101' }] }))
    .toEqual({ newest: null, published: null, waiting: [{ task: null, text: 'kept' }], releases: [], next: null });
  expect(readReleases({ releases: [] })).toBeUndefined();
  expect(releasesPath('a b', '0.2.0')).toBe('/api/rooms/a%20b/releases?before=0.2.0');
  const page = (names: string[], next: string | null) => ({ newest: null, published: null, waiting: [], releases: names.map((name) => ({ name, date: '', entries: [] })), next });
  const names = (record: { releases: { name: string }[] }) => record.releases.map(({ name }) => name);
  const shown = page(['3', '2', '1'], '1');
  expect(names(refreshReleases(shown, page(['4', '3'], '3')))).toEqual(['4', '3', '2', '1']);
  expect(refreshReleases(shown, page(['4', '3'], '3')).next).toBe('1');
  expect(names(refreshReleases(shown, page(['9', '8'], '8')))).toEqual(['9', '8']);
});

it('answers the read in the mock, a page at a time, and no record for a project without a product', async () => {
  const transport = createMockTransport(createEngine('default'));
  const first = readReleases(await transport.get(releasesPath('shop')));
  if (!first || first === 'none') throw new Error('The mock has no record for its hosted project.');
  expect(first.releases).toHaveLength(2);
  const second = readReleases(await transport.get(releasesPath('shop', first.next!)));
  expect(second !== 'none' && second?.releases[0].name).not.toBe(first.releases[1].name);
  expect(readReleases(await transport.get(releasesPath('no-such-project')))).toBe('none');
});
