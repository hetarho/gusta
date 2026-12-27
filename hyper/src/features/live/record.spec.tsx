import { existsSync, readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { conversationServer } from '../../api/conversations.fake';
import { newConversationPath, openTabsPath } from '../../api/conversations';
import { readRecord, readReportPage, refreshReports, type ReportRow } from '../../api/progress';
import { HttpError, lobbyStream } from '../../api/transport';
import { shownKey } from '../../app/places';
import { mount, project, roomView } from '../../test/harness';
import { proposalRequest, RECORD_VIEW } from './Record';

const LIVE = `/api/rooms/${project.id}/live`;
const RECORD = `/api/rooms/${project.id}/progress`;
const REPORTS = `/api/rooms/${project.id}/reports`;
const opened = (name: string) => `${REPORTS}/${name}`;
const BOX = '.composer textarea';

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const notSetUp = { hosting: true, state: 'not set up', running: false, addresses: [], commands: false, commit: null, ahead: null,
  versions: [], lastBuild: null, valuesNewer: false, keepsEnding: false, publishing: null };
const PROPOSAL = { id: 'yammy:night', title: 'Night candidate' };
const empty = () => ({ at: new Date().toISOString(), previews: [], proposals: [], running: { count: 0, sessions: [] } });
const full = () => ({
  ...empty(),
  previews: [{ id: 'p1', branch: 'feature-list', url: 'https://feature.example.test/', openedAt: ago(1000) }],
  proposals: [{ kind: 'yammy', ...PROPOSAL }],
  running: { count: 1, sessions: [{ kind: 'worker', tag: 'group-a', task: 'T002', question: null, tool: 'claude',
    model: 'model-small', account: null, startedAt: ago(3 * 3_600_000), seenAt: ago(2 * 60_000) }] },
});
const row = (name: string, title: string, at = '2026-01-05T03:00:00.000Z'): ReportRow =>
  ({ name, title, at, summary: `First lines of ${title}` });
const page = (reports: ReportRow[], next: string | null = null, count: number | undefined = reports.length) => ({ count, reports, next });

const host = () => app!.host;
const press = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());
const lines = () => [...host().querySelectorAll<HTMLButtonElement>('.record-line')];
const lineTexts = () => lines().map((line) => [line.querySelector('.menu-text')!.textContent, line.children[1]!.textContent].join(' '));
const unfold = (words: string) => press(lines().find((line) => line.textContent!.startsWith(words)));
const rows = () => [...host().querySelectorAll('.record li')];
const pressed = () => host().querySelector('.room-tabs [aria-pressed="true"]')!.textContent;
const reads = (path = RECORD) => app!.get.mock.calls.filter(([asked]) => asked === path).length;

/** The room at its Live view. */
async function openLive(answers: Record<string, unknown>, options: Parameters<typeof mount>[0] = {}) {
  app = await mount({ ...options, answers });
  await app.open(roomView);
  await app.click(options.language === 'ko' ? '라이브' : 'Live');
}

it('lists up to four folded lines with their counts under the product, and none for a part without a row', async () => {
  await openLive({ [LIVE]: notSetUp, [RECORD]: full(), [REPORTS]: page([row('a.md', 'Night run')], null, 60) });
  expect(lineTexts()).toEqual(['Branch previews 1', 'Proposals to choose 1', 'Sessions at work 1', 'Reports 60']);
  // Folded: no row is shown before a press.
  expect(lines().map((line) => line.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false', 'false']);
  expect(rows()).toEqual([]);
  const view = host().querySelector('.chat-scroll')!;
  // The product stands first, also where nothing is hosted: it says how to ask.
  expect(view.firstElementChild!.matches('section.chat-card')).toBe(true);
  expect(view.firstElementChild!.textContent).toContain('ask for it in this room’s chat');
  expect(view.textContent).toContain('stays in the inbox of the menu');
  await app!.unmount();

  await openLive({ [LIVE]: notSetUp, [RECORD]: { ...empty(), proposals: full().proposals }, [REPORTS]: page([]) });
  expect(lineTexts()).toEqual(['Proposals to choose 1']);
  await app!.unmount();

  await openLive({ [LIVE]: notSetUp, [RECORD]: empty(), [REPORTS]: page([]) });
  expect(lines()).toEqual([]);
  expect(host().querySelector('.record')).toBeNull();
});

it('has no Progress view and no text of it', async () => {
  await openLive({ [LIVE]: notSetUp, [RECORD]: full(), [REPORTS]: page([]) });
  expect([...host().querySelectorAll('.room-tabs button')].map((tab) => tab.textContent)).toEqual(['Chat', 'Sketch', 'Showcase', 'Live']);
  const words = readFileSync('src/i18n/strings.ts', 'utf8');
  expect(words.match(/^  (progress|hold[A-Z]|requestTask)\w*:/gm)).toBeNull();
  expect(words).not.toMatch(/'Progress'|진행 상황|진행 태스크/);
  expect(existsSync('src/features/progress')).toBe(false);
});

it('names the lines and the rows in Korean', async () => {
  await openLive({ [LIVE]: notSetUp, [RECORD]: full(), [REPORTS]: page([row('a.md', 'Night run')]) }, { language: 'ko' });
  expect(lineTexts()).toEqual(['브랜치 미리보기 1', '고를 제안 1', '실행 중인 세션 1', '보고서 1']);
  await unfold('실행 중인 세션');
  expect(rows()[0]!.textContent).toContain('작업자 · group-a');
  expect(rows()[0]!.textContent).toContain('마지막 신호');
});

it('opens the address of a branch preview and shows a session with its kind, task, tool, model and times', async () => {
  await openLive({ [LIVE]: notSetUp, [RECORD]: full(), [REPORTS]: page([]) });
  await unfold('Branch previews');
  const link = host().querySelector<HTMLAnchorElement>('.record a')!;
  expect(rows()[0]!.textContent).toContain('feature-list');
  expect([link.href, link.target, link.rel]).toEqual(['https://feature.example.test/', '_blank', 'noopener noreferrer']);
  await unfold('Branch previews');
  expect(rows()).toEqual([]);
  await unfold('Sessions at work');
  const words = rows()[0]!.textContent!;
  for (const said of ['Worker · group-a', 'T002', 'claude · model-small', 'Started 3 hours ago', 'Last sign of life 2 minutes ago']) expect(words).toContain(said);
  // Stop stays in the conversation.
  expect(rows()[0]!.querySelector('button')).toBeNull();
  expect(app!.post).not.toHaveBeenCalled();
});

/** A room with one open conversation, on a server with several conversations per place. */
async function withConversations(room: Record<string, unknown> = {}) {
  const server = conversationServer([lobbyStream, roomView.stream], { pageSize: 9 });
  const open = server.add(roomView.stream, [['First', 'One']]);
  app = await mount({ rooms: [{ ...project, state: 'idle', status: '', ...room }], answers: {
    [LIVE]: notSetUp, [RECORD]: full(), [REPORTS]: page([]),
    ...Object.fromEntries([lobbyStream, roomView.stream].map((stream) => [openTabsPath(stream), server.get(openTabsPath(stream))])),
  } });
  const other = app.get.getMockImplementation()!;
  app.get.mockImplementation(async (path) => server.get(path) ?? other(path));
  app.post.mockImplementation(async (path, body) => server.post(path, body as Record<string, unknown>) ?? {});
  await app.open(roomView);
  return `${roomView.stream}/${open}`;
}

it('prepares the request of a proposal in a new conversation and sends nothing', async () => {
  const open = await withConversations();
  await app!.type(BOX, 'Typed before');
  await app!.click('Live');
  await unfold('Proposals to choose');
  expect(rows()[0]!.textContent).toContain('Night candidate');
  await app!.click('Choose');
  expect(pressed()).toBe('Chat');
  expect(shownKey(app!.store.getState(), roomView.stream)).not.toBe(open);
  const text = proposalRequest('en', PROPOSAL);
  expect(text).toBe('Show me this Yammy candidate and let me choose: Night candidate (yammy:night)');
  expect(proposalRequest('ko', PROPOSAL)).toContain('Night candidate (yammy:night)');
  expect(host().querySelector<HTMLTextAreaElement>(BOX)!.value).toBe(text);
  expect(app!.store.getState().drafts[open]).toBe('Typed before');
  expect(app!.post.mock.calls.map(([path]) => path)).toEqual([newConversationPath(roomView.stream)]);
});

it('offers a held room and a lost connection no pick that starts work, and still shows the record', async () => {
  await withConversations({ kit: { state: 'older', installed: '1.0.0', server: '2.0.0' } });
  await app!.click('Live');
  expect(lineTexts()).toEqual(['Branch previews 1', 'Proposals to choose 1', 'Sessions at work 1']);
  await unfold('Proposals to choose');
  expect(rows()[0]!.textContent).toContain('Night candidate');
  expect(rows()[0]!.querySelector('button')).toBeNull();
  await app!.unmount();

  await withConversations();
  await app!.click('Live');
  await unfold('Proposals to choose');
  expect(rows()[0]!.querySelector('button')!.textContent).toBe('Choose');
  await app!.connect('lost');
  expect(rows()[0]!.querySelector('button')).toBeNull();
  expect(host().querySelector('.chat-scroll')!.textContent).toContain('No connection. The record is read again after reconnecting.');
});

it('opens a report from its row, leads back to the rows and reads more of them while scrolling', async () => {
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
  const cursor = '2026-01-05T03:00:00.000Z~b.md';
  await openLive({
    [LIVE]: notSetUp, [RECORD]: empty(),
    // An older server gives no count.
    [REPORTS]: { reports: [row('b.md', 'Later')], next: cursor },
    [`${REPORTS}?before=${encodeURIComponent(cursor)}`]: { reports: [row('a.md', 'Earlier', '2026-01-04T03:00:00.000Z')], next: null },
    [opened('b.md')]: { name: 'b.md', text: '## Findings\n\nAll of it.' },
  });
  expect(lineTexts()).toEqual(['Reports 1+']);
  // Folded, nothing more is asked for.
  expect(reads(`${REPORTS}?before=${encodeURIComponent(cursor)}`)).toBe(0);
  await unfold('Reports');
  const list = host().querySelector<HTMLElement>('.chat-scroll')!;
  Object.defineProperty(list, 'scrollTop', { value: 950, writable: true });
  await act(async () => list.dispatchEvent(new Event('scroll', { bubbles: true })));
  expect(rows().map((entry) => entry.querySelector('strong')!.textContent)).toEqual(['Later', 'Earlier']);
  expect(rows()[0]!.textContent).toContain('First lines of Later');
  expect(lineTexts()).toEqual(['Reports 2']);

  await press(rows()[0]!.querySelector('button'));
  expect(host().querySelector('article')!.textContent).toContain('All of it.');
  expect(lines()).toEqual([]);
  await app!.click('Back to the list');
  expect(host().querySelector('article')).toBeNull();
  expect(rows()).toHaveLength(2);
});

it('opens Live with the report that a link names', async () => {
  app = await mount({ answers: {
    [LIVE]: notSetUp, [RECORD]: empty(), [REPORTS]: page([row('b.md', 'Later')]), [opened('b.md')]: { name: 'b.md', text: 'All of it.' },
  } });
  await app.open({ ...roomView, report: 'b.md' });
  expect(pressed()).toBe('Live');
  expect(host().querySelector('article')!.textContent).toContain('All of it.');
  expect(reads(opened('b.md'))).toBe(1);
  await app.click('Back to the list');
  // Back at the reports, unfolded.
  expect(rows().map((entry) => entry.querySelector('strong')!.textContent)).toEqual(['Later']);
});

it('reads again on time and on a change of the room, only while the view is open, and keeps what it has', async () => {
  let broken: HttpError | undefined;
  const room = { ...project, state: 'idle', status: '' };
  const answers: Record<string, unknown> = { '/api/rooms': [room], [LIVE]: notSetUp, [REPORTS]: page([row('a.md', 'Night run')]) };
  Object.defineProperty(answers, RECORD, { enumerable: true, get: () => {
    if (broken) throw broken;
    return full();
  } });
  app = await mount({ answers });
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await app.open(roomView);
  expect(reads()).toBe(0);
  await app.click('Live');
  expect(reads()).toBe(1);
  expect(RECORD_VIEW.refreshMs).toBeLessThanOrEqual(60_000);
  const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(RECORD_VIEW.refreshMs); });
  await unfold('Sessions at work');
  await wait();
  expect(reads()).toBe(2);
  // What the owner unfolded stays over a new read.
  expect(rows()).toHaveLength(1);
  answers['/api/rooms'] = [{ ...room, state: 'working' }];
  await app.emit({ stream: 'system', kind: 'rooms', data: null });
  expect(reads()).toBe(3);

  const alertText = () => host().querySelector('.chat-scroll [role="alert"]')?.textContent;
  broken = new HttpError(424, { error: 'The progress could not be read: no Git', reason: 'failed' });
  await wait();
  expect(alertText()).toBe('The progress could not be read: no Git');
  expect(lineTexts()).toEqual(['Branch previews 1', 'Proposals to choose 1', 'Sessions at work 1', 'Reports 1']);
  broken = new HttpError(424, { error: 'Reading the progress took too long. Try again.', reason: 'timeout' });
  await app.click('Try again');
  expect(alertText()).toBe('Reading the record took too long.');
  broken = undefined;
  await app.click('Try again');
  expect(alertText()).toBeUndefined();

  const before = reads();
  await app.click('Chat');
  await wait();
  expect(reads()).toBe(before);
});

it('shows the product without a record on a server that has none', async () => {
  await openLive({ [LIVE]: notSetUp });
  expect(host().querySelector('.chat-scroll [role="alert"]')).toBeNull();
  expect(lines()).toEqual([]);
  expect(host().querySelector('.chat-scroll section')!.textContent).toContain('Not set up');
});

it('trusts no field of an answer and keeps older report rows over a new first page', () => {
  expect(readRecord(null)).toBeUndefined();
  expect(readRecord({ previews: [] })).toBeUndefined();
  expect(readRecord({
    previews: [{ id: 'p1', branch: 'a', url: 'https://a.example.test/', openedAt: 1 }, { id: 'p2' }, 'x'],
    // A sketch and a comparison stand in their own views.
    proposals: [{ kind: 'sketch', id: 's', title: 'S' }, { kind: 'yammy', id: 'y' }, { kind: 'yammy' }],
    running: { sessions: [{ kind: 'unheard', tag: 7, task: '', tool: 'claude' }, null] },
    tasks: { ready: [{ id: 'T001' }] }, inbox: { decided: 3 },
  })).toEqual({
    previews: [{ id: 'p1', branch: 'a', url: 'https://a.example.test/' }],
    proposals: [{ id: 'y', title: 'y' }],
    sessions: [{ kind: 'session', tag: null, task: null, question: null, tool: 'claude', model: null, startedAt: null, seenAt: null }],
  });

  expect(readReportPage({ reports: 'x' })).toBeUndefined();
  expect(readReportPage({ count: -1, reports: [{ name: 'a.md' }, { title: 'No name' }], next: 7 }))
    .toEqual({ count: null, reports: [{ name: 'a.md', title: 'a.md', at: '', summary: '' }], next: null });
  const at = (day: number) => `2026-01-0${day}T00:00:00.000Z`;
  const shown = { count: 3, reports: [row('c.md', 'C', at(3)), row('b.md', 'B', at(2)), row('a.md', 'A', at(1))], next: null };
  const first = { count: 4, reports: [row('d.md', 'D', at(4)), row('c.md', 'C', at(3))], next: `${at(3)}~c.md` };
  expect(refreshReports(shown, first)).toEqual({ count: 4, reports: [...first.reports, shown.reports[1], shown.reports[2]], next: null });
  const apart = { count: 9, reports: [row('z.md', 'Z', at(9))], next: `${at(9)}~z.md` };
  expect(refreshReports(shown, apart)).toBe(apart);
});
