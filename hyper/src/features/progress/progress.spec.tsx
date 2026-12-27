import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { conversationId, conversationServer } from '../../api/conversations.fake';
import { openTabsPath } from '../../api/conversations';
import { readProgress, refreshReports, type ReportRow } from '../../api/progress';
import { HttpError, lobbyStream } from '../../api/transport';
import { shownKey } from '../../app/places';
import { mount, project, roomView } from '../../test/harness';
import { Progress, PROGRESS_VIEW, type ProgressPicks } from './Progress';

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
/** `full` with what was added later: an entry that waits, a proposal, the inbox counts and the tasks left in two. */
const dashboard = () => {
  const old = full();
  return {
    ...old,
    holding: 5,
    inbox: { decided: 7, suggest: 0 },
    proposals: [{ kind: 'yammy', id: 'yammy:night', title: 'Night candidate' }],
    waiting: { ...old.waiting, entries: [{ id: 'w1', date: '261224', refs: ['T004'], text: 'Which one?' }] },
    tasks: {
      ...old.tasks,
      ready: [{ id: 'T003', title: 'Ready one' }],
      blocked: [{ id: 'T004', title: 'Held one', tasks: ['T002'], entries: ['w1'], session: 'other', marked: true, reason: 'No key.' }],
    },
  };
};
const row = (name: string, title: string, at = '2026-01-05T03:00:00.000Z'): ReportRow =>
  ({ name, title, at, summary: `First lines of ${title}` });

const host = () => app!.host;
const part = () => host().querySelector<HTMLElement>('.progress-part')!;
const group = (name: 'Summary' | 'Kinds') => [...host().querySelectorAll<HTMLButtonElement>(`[aria-label="${name}"] button`)];
const texts = (elements: Element[]) => elements.map((element) => element.textContent);
const marked = (name: 'Summary' | 'Kinds') => texts(group(name).filter((button) => button.getAttribute('aria-pressed') === 'true'));
const rowTexts = () => texts([...part().querySelectorAll('li')]);
const pressed = () => host().querySelector('.room-tabs [aria-pressed="true"]')!.textContent;
const alertText = () => host().querySelector('.chat-scroll [role="alert"]')?.textContent;
const reads = (path = PROGRESS) => app!.get.mock.calls.filter(([asked]) => asked === path).length;
const press = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());
const choose = (name: 'Summary' | 'Kinds', words: string) =>
  press(group(name).find((button) => button.textContent!.startsWith(words)));

/** The room at its Progress view. */
async function openProgress(answers: Record<string, unknown>) {
  app = await mount({ answers });
  await app.open(roomView);
  await app.click('Progress');
}

it('shows the four counts in order, and a press shows its part and marks the count', async () => {
  await openProgress({ [PROGRESS]: dashboard(), [REPORTS]: { reports: [row('a.md', 'Night run')], next: null } });
  expect(texts([...host().querySelectorAll('.room-tabs button')])).toEqual(['Chat', 'Sketch', 'Showcase', 'Progress', 'Live']);
  expect(texts(group('Summary'))).toEqual(['To choose 5', 'Can start 1', 'Running 1', 'Finished 1']);
  for (const [words, name] of [['Can start', 'Can start'], ['Running', 'Running'], ['Finished', 'Finished'],
    ['To choose', 'To choose']] as const) {
    await choose('Summary', words);
    expect(marked('Summary')).toEqual([expect.stringContaining(words)]);
    expect(host().querySelectorAll('.progress-part')).toHaveLength(1);
    expect(part().getAttribute('aria-label')).toBe(name);
  }
  expect(host().querySelector('.progress-read')!.textContent).toMatch(/^Read at \d/);
});

it('filters each part by its chips, each with its count, and opens a part at its first kind', async () => {
  await openProgress({ [PROGRESS]: dashboard(), [REPORTS]: { reports: [row('a.md', 'Night run')], next: null } });
  expect(texts(group('Kinds'))).toEqual(['Holding work 5', 'Decided 7', 'Suggested 0']);
  expect(marked('Kinds')).toEqual(['Holding work 5']);
  expect(rowTexts()).toHaveLength(5);
  for (const text of ['Questions: 2', 'Rights request · System package', 'Parked · 261224 · T001',
    'Waits for an answer · 261224 · T004', 'Night candidateYammy candidate']) expect(part().textContent).toContain(text);
  await choose('Kinds', 'Decided');
  expect(rowTexts()).toEqual(['Decided entries in the inbox: 7Open inbox']);
  await choose('Kinds', 'Suggested');
  expect(part().textContent).toBe('No suggestion.');

  await choose('Summary', 'Can start');
  expect(texts(group('Kinds'))).toEqual(['Can start 1', 'Blocked 1']);
  expect(marked('Kinds')).toEqual(['Can start 1']);
  expect(rowTexts()).toEqual(['T003 Ready oneStart']);
  await choose('Kinds', 'Blocked');
  expect(rowTexts()).toHaveLength(1);
  for (const text of ['T004 Held one', 'Waits for T002', 'Parked · Which one?', 'Held by other', 'Marked blocked · No key.']) {
    expect(part().textContent).toContain(text);
  }

  await choose('Summary', 'Running');
  expect(texts(group('Kinds'))).toEqual(['Sessions 1', 'Tasks at work 2', 'Landing 1']);
  for (const text of ['Worker · group-a', 'T002', 'claude · model-small',
    'Started 3 hours ago · Last sign of life 2 minutes ago']) expect(part().textContent).toContain(text);
  await choose('Kinds', 'Tasks at work');
  expect(texts([...part().querySelectorAll('h3, li')]))
    .toEqual(['Working 1', 'T002 Build the list', 'Done, not landed 1', 'T001 Read the file']);
  await choose('Kinds', 'Landing');
  expect(part().textContent).toContain('Waits for a session that still works · other');

  await choose('Summary', 'Finished');
  // One kind has nothing to filter. Its count is the summary's.
  expect(host().querySelector('[aria-label="Kinds"]')).toBeNull();
  expect(part().textContent).toContain('Night run');
  expect(part().textContent).toContain('First lines of Night run');

  // A part opens at its first kind, also when another one was left chosen.
  await choose('Summary', 'Can start');
  expect(marked('Kinds')).toEqual(['Can start 1']);
});

it('opens on the first part that has a row', async () => {
  const report = { reports: [row('a.md', 'Night run')], next: null };
  const ready = { ...dashboard(), holding: 0, proposals: [], inbox: { decided: 0, suggest: 0 },
    waiting: { questions: [], rights: [], parked: [], entries: [] } };
  const running = { ...empty(), running: full().running };
  for (const [answer, name] of [[ready, 'Can start'], [running, 'Running'], [empty(), 'Finished']] as const) {
    await openProgress({ [PROGRESS]: answer, [REPORTS]: report });
    expect(part().getAttribute('aria-label')).toBe(name);
    await app!.unmount();
  }
  app = undefined;
});

it('says in words that a part is empty', async () => {
  await openProgress({ [PROGRESS]: empty(), [REPORTS]: { reports: [], next: null } });
  expect(texts(group('Summary'))).toEqual(['To choose 0', 'Can start 0', 'Running 0', 'Finished 0']);
  expect(part().textContent).toBe('Nothing waits for you.');
  const words: string[] = [];
  for (const name of ['Can start', 'Running', 'Finished']) {
    await choose('Summary', name);
    words.push(part().textContent!);
  }
  expect(words).toEqual(['No task can start.', 'Nothing runs now.', 'No report yet.']);
});

it('gives a row its button only for a pick that is given', async () => {
  const data = readProgress({ ...dashboard(), inbox: { decided: 7, suggest: 2 } })!;
  const picks = { entry: vi.fn(), proposal: vi.fn(), task: vi.fn(), allTasks: vi.fn(), settled: vi.fn() } satisfies ProgressPicks;
  const element = document.body.appendChild(document.createElement('div'));
  const root = createRoot(element);
  const reads = {
    progress: async () => ({ progress: data }), reports: async () => ({ page: { reports: [], next: null } }),
  };
  await act(async () => root.render(<Progress lang="en" roomId="r" online reads={reads} openReport={() => {}}
    openConversation={() => {}} loadReport={async () => ({ error: '' }) as never} picks={picks} />));
  const button = (words: string) => [...element.querySelectorAll('button')].find((one) => one.textContent!.startsWith(words));
  const rowButtons = (words: string) => [...element.querySelectorAll('li button')].filter((one) => one.textContent === words);

  // The parked entry and the one that waits for an answer, after the question.
  await press(rowButtons('Answer')[1]);
  await press(rowButtons('Answer')[2]);
  await press(rowButtons('Choose')[0]);
  expect(picks.entry.mock.calls.map(([entry]) => entry.id)).toEqual(['p1', 'w1']);
  expect(picks.proposal).toHaveBeenCalledWith(data.proposals[0]);
  await press(button('Suggested'));
  await press(rowButtons('Open inbox')[0]);
  expect(picks.settled).toHaveBeenCalledWith('suggest');
  await press(button('Can start'));
  await press(rowButtons('Start')[0]);
  await press(button('Start all'));
  expect(picks.task).toHaveBeenCalledWith(data.tasks.ready[0]);
  expect(picks.allTasks).toHaveBeenCalledWith(data.tasks.ready);
  await act(async () => root.unmount());
  element.remove();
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
  // The question and the parked entry. The rights request without a conversation has no button.
  const buttons = [...part().querySelectorAll('button')];
  expect(texts(buttons)).toEqual(['Answer', 'Answer']);
  // A screen reader hears the row with the button.
  expect(host().querySelector(`[id="${buttons[0]!.getAttribute('aria-describedby')}"]`)!.textContent).toContain('Pick a colour');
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
  expect(part().getAttribute('aria-label')).toBe('Finished');
  expect(texts(group('Summary')).at(-1)).toBe('Finished 1+');
  const list = host().querySelector<HTMLElement>('.chat-scroll')!;
  Object.defineProperty(list, 'scrollTop', { value: 950, writable: true });
  await act(async () => list.dispatchEvent(new Event('scroll', { bubbles: true })));
  expect(texts([...part().querySelectorAll('li button strong')])).toEqual(['Later', 'Earlier']);
  expect(texts(group('Summary')).at(-1)).toBe('Finished 2');

  await press(part().querySelector('li button'));
  expect(host().querySelector('article')!.textContent).toContain('All of it.');
  expect(part()).toBeNull();
  await app!.click('Back to the list');
  expect(host().querySelector('article')).toBeNull();
  expect(part().querySelectorAll('li')).toHaveLength(2);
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
  expect(part().getAttribute('aria-label')).toBe('Finished');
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
  await choose('Summary', 'Running');
  await choose('Kinds', 'Landing');
  await wait();
  expect(reads()).toBe(2);
  // What the owner chose stays over a new read.
  expect([...marked('Summary'), ...marked('Kinds')]).toEqual(['Running 1', 'Landing 1']);
  answers['/api/rooms'] = [{ ...room, state: 'working' }];
  await app.emit({ stream: 'system', kind: 'rooms', data: null });
  expect(reads()).toBe(3);

  broken = new HttpError(424, { error: 'The progress could not be read: no Git', reason: 'failed' });
  await wait();
  expect(alertText()).toBe('The progress could not be read: no Git');
  expect(texts(group('Summary'))).toEqual(['To choose 3', 'Can start 0', 'Running 1', 'Finished 1']);
  expect([...marked('Summary'), ...marked('Kinds')]).toEqual(['Running 1', 'Landing 1']);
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
  expect(part()).toBeNull();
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
