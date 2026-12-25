import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { conversationId, conversationServer } from '../../api/conversations.fake';
import { openTabsPath } from '../../api/conversations';
import { readProgress, refreshReports, type ReportRow } from '../../api/progress';
import { HttpError, lobbyStream } from '../../api/transport';
import { shownKey } from '../../app/places';
import { mount, project, roomView } from '../../test/harness';
import { PROGRESS_VIEW } from './Progress';

const PROGRESS = `/api/rooms/${project.id}/progress`;
const REPORTS = `/api/rooms/${project.id}/reports`;
const opened = (name: string) => `${REPORTS}/${name}`;

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const empty = () => ({
  at: new Date().toISOString(),
  waiting: { count: 0, questions: [], rights: [], parked: [] },
  running: { count: 0, sessions: [] },
  tasks: { count: 0, working: [], done: [], left: [] },
  landing: { count: 0, running: null, tag: null, holds: [] },
});
const full = (conversation = conversationId(1)) => ({
  ...empty(),
  waiting: {
    count: 3,
    questions: [{ conversation, title: 'Pick a colour', status: 'Needs an answer', at: ago(1000), count: 2, work: null }],
    rights: [{ id: 'r1', conversation: null, kind: 'system-package', reason: 'Needs a package.', at: ago(1000) }],
    parked: [{ id: 'p1', date: '261224', refs: ['T001'], text: 'Choose a plan' }],
  },
  running: { count: 1, sessions: [{ kind: 'worker', tag: 'group-a', task: 'T002', question: null, tool: 'claude',
    model: 'model-small', account: null, startedAt: ago(3 * 3_600_000), seenAt: ago(2 * 60_000) }] },
  tasks: { count: 3, working: [{ id: 'T002', title: 'Build the list' }], done: [{ id: 'T001', title: 'Read the file' }],
    left: [{ id: 'T003', title: null }] },
  landing: { count: 1, running: null, tag: null, holds: [{ reason: 'session-working', tag: 'other', detail: null }] },
});
const row = (name: string, title: string, at = '2026-01-05T03:00:00.000Z'): ReportRow =>
  ({ name, title, at, summary: `First lines of ${title}` });

const host = () => app!.host;
const parts = () => [...host().querySelectorAll<HTMLElement>('.progress-part')];
const part = (name: string) => parts().find((element) => element.getAttribute('aria-label') === name)!;
const counts = () => parts().map((element) => element.querySelector('.progress-count')!.textContent);
const pressed = () => host().querySelector('.room-tabs [aria-pressed="true"]')!.textContent;
const alertText = () => host().querySelector('.chat-scroll [role="alert"]')?.textContent;
const reads = (path = PROGRESS) => app!.get.mock.calls.filter(([asked]) => asked === path).length;
const press = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());

/** The room at its Progress view. */
async function openProgress(answers: Record<string, unknown>) {
  app = await mount({ answers });
  await app.open(roomView);
  await app.click('Progress');
}

it('shows the five parts in the order of the decision, each with its count and its rows', async () => {
  await openProgress({ [PROGRESS]: full(), [REPORTS]: { reports: [row('a.md', 'Night run')], next: null } });
  expect([...host().querySelectorAll('.room-tabs button')].map((button) => button.textContent))
    .toEqual(['Chat', 'Previews', 'Progress']);
  expect(parts().map((element) => element.getAttribute('aria-label')))
    .toEqual(['Waiting for you', 'Running now', 'Tasks', 'Landing', 'Reports']);
  expect(counts()).toEqual(['3', '1', '3', '1', '1']);
  expect(part('Waiting for you').textContent).toContain('Questions: 2');
  expect(part('Waiting for you').textContent).toContain('Rights request · System package');
  expect(part('Waiting for you').textContent).toContain('Parked · 261224 · T001');
  for (const text of ['Worker · group-a', 'T002', 'claude · model-small',
    'Started 3 hours ago · Last sign of life 2 minutes ago']) expect(part('Running now').textContent).toContain(text);
  expect([...part('Tasks').querySelectorAll('h3, li')].map((element) => element.textContent)).toEqual([
    'Working 1', 'T002 Build the list', 'Done, not landed 1', 'T001 Read the file', 'Left 1', 'T003 ']);
  expect(part('Landing').textContent).toContain('Waits for a session that still works · other');
  expect(part('Reports').textContent).toContain('Night run');
  expect(part('Reports').textContent).toContain('First lines of Night run');
  expect(host().querySelector('.progress-read')!.textContent).toMatch(/^Read at \d/);
});

it('says in words that a part is empty', async () => {
  await openProgress({ [PROGRESS]: empty(), [REPORTS]: { reports: [], next: null } });
  expect(counts()).toEqual(['0', '0', '0', '0', '0']);
  expect(parts().map((element) => element.querySelector('p')!.textContent)).toEqual(['Nothing waits for you.',
    'Nothing runs now.', 'No tasks are left.', 'Nothing waits to land.', 'No report yet.']);
});

it('leads from a question to its conversation and offers no other action in the rows', async () => {
  const server = conversationServer([lobbyStream, roomView.stream], { pageSize: 9 });
  server.add(roomView.stream, [['First', 'One']]);
  const asking = server.add(roomView.stream, [['Second', 'Two']], false);
  app = await mount({ answers: {
    [PROGRESS]: full(asking), [REPORTS]: { reports: [], next: null },
    ...Object.fromEntries([lobbyStream, roomView.stream].map((stream) => [openTabsPath(stream), server.get(openTabsPath(stream))])),
  } });
  const other = app.get.getMockImplementation()!;
  app.get.mockImplementation(async (path) => server.get(path) ?? other(path));
  app.post.mockImplementation(async (path, body) => server.post(path, body as Record<string, unknown>) ?? {});
  await app.open(roomView);
  await app.click('Progress');
  // The parked entry, the rights request without a conversation and the running session are no buttons.
  const buttons = [...host().querySelectorAll('.progress-part button')];
  expect(buttons.map((button) => button.querySelector('span')!.textContent)).toEqual(['Pick a colour']);
  await press(buttons[0]);
  expect(pressed()).toBe('Chat');
  expect(shownKey(app.store.getState(), roomView.stream)).toBe(`${roomView.stream}/${asking}`);
  // As a link to a conversation does: nothing is sent into it.
  expect(app.post.mock.calls.map(([path]) => path)).toEqual([`/api/rooms/sample/conversations/${asking}`]);
});

it('opens a report from its row, leads back to the rows and reads more of them while scrolling', async () => {
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
  const cursor = '2026-01-05T03:00:00.000Z~b.md';
  await openProgress({
    [PROGRESS]: empty(),
    [REPORTS]: { reports: [row('b.md', 'Later')], next: cursor },
    [`${REPORTS}?before=${encodeURIComponent(cursor)}`]: { reports: [row('a.md', 'Earlier', '2026-01-04T03:00:00.000Z')], next: null },
    [opened('b.md')]: { name: 'b.md', text: '## Findings\n\nAll of it.' },
  });
  expect(part('Reports').querySelector('.progress-count')!.textContent).toBe('1+');
  const list = host().querySelector<HTMLElement>('.chat-scroll')!;
  Object.defineProperty(list, 'scrollTop', { value: 950, writable: true });
  await act(async () => list.dispatchEvent(new Event('scroll', { bubbles: true })));
  expect([...part('Reports').querySelectorAll('li button > span:first-child')].map((element) => element.textContent))
    .toEqual(['Later', 'Earlier']);
  expect(part('Reports').querySelector('.progress-count')!.textContent).toBe('2');

  await press(part('Reports').querySelector('li button'));
  expect(host().querySelector('article')!.textContent).toContain('All of it.');
  expect(parts()).toEqual([]);
  await app!.click('Back to the list');
  expect(host().querySelector('article')).toBeNull();
  expect(part('Reports').querySelectorAll('li')).toHaveLength(2);
});

it('opens with the report that a link names', async () => {
  app = await mount({ answers: {
    [PROGRESS]: empty(), [REPORTS]: { reports: [], next: null }, [opened('b.md')]: { name: 'b.md', text: 'All of it.' },
  } });
  await app.open({ ...roomView, report: 'b.md' });
  expect(pressed()).toBe('Progress');
  expect(host().querySelector('article')!.textContent).toContain('All of it.');
  expect(reads(opened('b.md'))).toBe(1);
  await app.click('Back to the list');
  expect(parts()).toHaveLength(5);
});

it('reads again on time and on a change of the room, only while the view is open, and keeps what it has', async () => {
  let broken: HttpError | undefined;
  const room = { ...project, state: 'idle', status: '' };
  const answers: Record<string, unknown> = { '/api/rooms': [room], [REPORTS]: { reports: [row('a.md', 'Night run')], next: null } };
  Object.defineProperty(answers, PROGRESS, { enumerable: true, get: () => {
    if (broken) throw broken;
    return full();
  } });
  app = await mount({ answers });
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  await app.open(roomView);
  expect(reads()).toBe(0);
  await app.click('Progress');
  expect(reads()).toBe(1);
  expect(PROGRESS_VIEW.refreshMs).toBeLessThanOrEqual(60_000);
  const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(PROGRESS_VIEW.refreshMs); });
  await wait();
  expect(reads()).toBe(2);
  answers['/api/rooms'] = [{ ...room, state: 'working' }];
  await app.emit({ stream: 'system', kind: 'rooms', data: null });
  expect(reads()).toBe(3);

  broken = new HttpError(424, { error: 'The progress could not be read: no Git', reason: 'failed' });
  await wait();
  expect(alertText()).toBe('The progress could not be read: no Git');
  expect(counts()).toEqual(['3', '1', '3', '1', '1']);
  broken = new HttpError(424, { error: 'Reading the progress took too long. Try again.', reason: 'timeout' });
  await app.click('Try again');
  expect(alertText()).toBe('Reading the progress took too long.');
  broken = undefined;
  await app.click('Try again');
  expect(alertText()).toBeUndefined();

  const before = reads();
  await app.click('Chat');
  await wait();
  expect(reads()).toBe(before);
});

it('has its own words while it loads and while the connection is lost', async () => {
  await openProgress({ [PROGRESS]: new Promise(() => {}), [REPORTS]: { reports: [], next: null } });
  expect(host().querySelector('.chat-scroll')!.textContent).toBe('Reading the progress…');
  await app!.connect('lost');
  expect(host().querySelector('.chat-scroll')!.textContent)
    .toBe('No connection. The progress is read again after reconnecting.');
  const before = reads();
  await app!.connect('online');
  expect(reads()).toBe(before + 1);
});

it('shows the latest report as before with a server that has no progress route', async () => {
  app = await mount({ answers: {
    '/api/notices': [{ id: 1, stream: 'lobby', kind: 'notice', data: { kind: 'done', summary: 'Done.', project,
      links: { report: 'spec/reports/a.md' } } }],
    [opened('a.md')]: { name: 'a.md', text: 'All checks passed.' },
  } });
  await app.open(roomView);
  await app.click('Progress');
  expect(host().querySelector('article')!.textContent).toContain('All checks passed.');
  expect(parts()).toEqual([]);
  expect(app.button('Back to the list')).toBeUndefined();
});

it('reads what can start, what blocks and what waits for a choice, and refuses an answer with a part of it', () => {
  const old = full();
  expect(readProgress(old)).toMatchObject({ holding: 3, proposals: [], waiting: { entries: [] }, tasks: { ready: [], blocked: [] } });
  const entry = { id: 'w1', date: '261224', refs: ['T004'], text: 'Which one?' };
  const proposal = { kind: 'yammy', id: 'yammy:night', title: 'night' };
  const blocked = { id: 'T004', title: null, tasks: ['T003'], entries: ['w1'], session: null, marked: true, reason: 'No key.' };
  const ready = [{ id: 'T003', title: null }];
  const answer = { ...old, holding: 5, inbox: { decided: 7, suggest: 2 }, proposals: [proposal, { kind: 'other', id: 'x' }],
    waiting: { ...old.waiting, entries: [entry] }, tasks: { ...old.tasks, ready, blocked: [blocked] } };
  expect(readProgress(answer)).toMatchObject({ holding: 5, inbox: { decided: 7, suggest: 2 }, proposals: [proposal],
    waiting: { entries: [entry] }, tasks: { ready, blocked: [blocked] } });
  for (const reason of [undefined, 1]) {
    expect(readProgress({ ...answer, tasks: { ...answer.tasks, blocked: [{ ...blocked, reason }] } })!.tasks.blocked).toEqual([{ ...blocked, reason: null }]);
  }
  for (const wrong of [undefined, null, 'x', {}, -1]) {
    for (const key of ['holding', 'inbox', 'proposals']) expect(readProgress({ ...answer, [key]: wrong })).toBeUndefined();
    expect(readProgress({ ...answer, waiting: { ...answer.waiting, entries: wrong } })).toBeUndefined();
    for (const key of ['ready', 'blocked']) {
      expect(readProgress({ ...answer, tasks: { ...answer.tasks, [key]: wrong } })).toBeUndefined();
    }
  }
});

it('trusts no field of an answer and keeps older report rows over a new first page', () => {
  expect(readProgress({ at: 'now' })).toBeUndefined();
  expect(readProgress({ waiting: { questions: [{ title: 'No id' }, null] }, running: {}, tasks: {}, landing: {
    count: 'two', running: 'other', holds: [{ reason: 'new-reason' }] } })).toEqual({
    at: '', holding: 0, waiting: { questions: [], rights: [], parked: [], entries: [] }, inbox: { decided: 0, suggest: 0 },
    proposals: [], running: [], tasks: { working: [], done: [], left: [], ready: [], blocked: [] },
    landing: { count: 0, running: null, tag: null, holds: [{ reason: 'unknown', tag: null, detail: null }] },
  });
  const [c, b, a] = ['c', 'b', 'a'].map((name, index) => row(name, name, `2026-01-0${3 - index}T00:00:00.000Z`));
  const shown = { reports: [b!, a!], next: 'older' };
  expect(refreshReports(shown, { reports: [c!, b!], next: 'after-b' })).toEqual({ reports: [c, b, a], next: 'older' });
  // No report in common: others can lie between them.
  expect(refreshReports(shown, { reports: [c!], next: 'after-c' })).toEqual({ reports: [c], next: 'after-c' });
  expect(refreshReports(shown, { reports: [c!], next: null })).toEqual({ reports: [c], next: null });
});
