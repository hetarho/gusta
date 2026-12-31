// The line above Yammy now and its sheet: the work of the other conversations of a room (WEB-71).
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { conversationServer } from '../../api/conversations.fake';
import { workPath, type WorkRow } from '../../api/progress';
import { lobbyStream } from '../../api/transport';
import { mount as mountApp, roomView } from '../../test/harness';

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
  vi.restoreAllMocks();
});

const row = (now: Partial<WorkRow>): WorkRow =>
  ({ conversation: null, title: null, finished: null, total: null, phase: null, startedAt: null, ...now });

/** A room with the tabs First and Second, of which Second is shown, and the closed conversation Old. */
async function mount(work: (ids: { first: string; second: string; old: string }) => WorkRow[], language = 'en') {
  const server = conversationServer([lobbyStream, roomView.stream], { pageSize: 9 });
  const ids = {
    first: server.add(roomView.stream, [['First', 'One']]),
    old: server.add(roomView.stream, [['Old', 'Long ago']], false),
    second: server.add(roomView.stream, [['Second', 'Two']]),
  };
  const answers: Record<string, unknown> = { [workPath(roomView.id)]: { work: work(ids) } };
  const app = await mountApp({ answers, language });
  close = app.unmount;
  const others = app.get.getMockImplementation()!;
  app.get.mockImplementation(async (path) => server.get(path) ?? others(path));
  app.post.mockImplementation(async (path, body) => server.post(path, body as Record<string, unknown>) ?? {});
  // The client looks again, now at a server that keeps several conversations.
  await act(async () => app.store.start());
  await app.open();
  const line = () => app.host.querySelector<HTMLButtonElement>('.work-button');
  const sheet = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const press = (target: HTMLElement) => act(async () => target.click());
  return {
    ...app, ids, line, sheet, press,
    pressLine: () => press(line()!),
    rows: () => [...sheet()!.querySelectorAll<HTMLButtonElement>('.menu-row')],
    shown: () => app.store.getState().places[roomView.stream]!.shown,
    reads: () => app.get.mock.calls.filter(([path]) => path === workPath(roomView.id)).length,
    /** What the next read answers, read at once. */
    tell: async (next: WorkRow[]) => {
      answers[workPath(roomView.id)] = { work: next };
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    },
  };
}

it('names the work of one other conversation directly above the line of Yammy now, and a press shows it', async () => {
  const app = await mount(({ first }) => [row({ conversation: first, title: 'Repair order', finished: 2, total: 3, phase: 'verification' })]);
  expect(app.shown()).toBe(app.ids.second);
  expect(app.line()!.textContent).toBe('Repair order 2/3 · full check');
  expect(app.host.querySelector('.work-line')!.nextElementSibling!.classList).toContain('foot-line');
  const reads = app.reads();
  await app.pressLine();
  expect(app.shown()).toBe(app.ids.first);
  // Its own status tells its work there. The other tab has the line again without a new read.
  expect(app.line()).toBeNull();
  await act(async () => app.store.showConversation(roomView.stream, app.ids.second));
  expect(app.line()!.textContent).toContain('Repair order');
  expect(app.reads()).toBe(reads);
});

it('leaves out what is not known, and says each phase in Korean', async () => {
  const app = await mount(({ first }) => [row({ conversation: first, title: '주문 수리' })], 'ko');
  expect(app.line()!.textContent).toBe('주문 수리');
  for (const [phase, words] of [['implementation', '구현 중'], ['review', '리뷰 중'], ['integration', '합치는 중'],
    ['verification', '전체 검사 중'], ['waiting', '기다리는 중'], ['search', '조사 중']] as const) {
    await app.tell([row({ conversation: app.ids.first, title: '주문 수리', finished: 1, phase })]);
    expect(app.line()!.textContent).toBe(`주문 수리 ${words}`);
  }
});

it('names the newest of several with the number of the others, and the rows of its sheet show them', async () => {
  const app = await mount(({ first, old }) => [
    row({ conversation: old, title: 'Old', finished: 0, total: 2, phase: 'review' }),
    row({ conversation: first, title: 'First', phase: 'search' }), row({ title: 'Task of a terminal' }),
  ], 'ko');
  expect(app.line()!.textContent).toBe('Old 외 2개');
  await app.pressLine();
  expect(app.sheet()!.textContent).toContain('다른 대화의 작업');
  expect(app.rows().map((entry) => [...entry.querySelectorAll('.menu-text > span')].map((part) => part.textContent)))
    .toEqual([['Old', '0/2 · 리뷰 중'], ['First', '조사 중'], ['Task of a terminal']]);
  expect(app.shown()).toBe(app.ids.second);
  // The rows follow each read.
  await app.tell([row({ conversation: app.ids.old, title: 'Old', finished: 1, total: 2, phase: 'review' })]);
  expect(app.rows().map((entry) => entry.textContent)).toEqual(['Old1/2 · 리뷰 중']);
  // A closed conversation opens as a tab.
  await app.press(app.rows()[0]!);
  expect(app.sheet()).toBeNull();
  expect(app.shown()).toBe(app.ids.old);
  expect(app.store.getState().places[roomView.stream]!.records[app.ids.old]!.open).toBe(true);
});

it('closes a sheet that has no row left, and does not open it again by itself', async () => {
  const app = await mount(({ first }) => [row({ conversation: first, title: 'First' }), row({ title: 'Another' })]);
  await app.pressLine();
  await app.tell([]);
  expect(app.sheet()).toBeNull();
  expect(app.line()).toBeNull();
  await app.tell([row({ conversation: app.ids.first, title: 'First' }), row({ title: 'Another' })]);
  expect(app.line()).not.toBeNull();
  expect(app.sheet()).toBeNull();
});

it('leads from work without a conversation to the Progress tab of Status, from the line and from the sheet', async () => {
  const app = await mount(() => [row({ phase: 'implementation' })]);
  const onProgress = () => app.host.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
  expect(app.line()!.textContent).toBe('Work started outside a conversation implementing');
  await app.pressLine();
  expect(onProgress()).toBe('Progress');
  expect(app.line()).toBeNull();
  await app.click('Chat');
  await app.tell([row({ title: 'One' }), row({})]);
  await app.pressLine();
  await app.press(app.rows()[1]!);
  expect(app.sheet()).toBeNull();
  expect(onProgress()).toBe('Progress');
});

it('says at the line why a conversation cannot be shown', async () => {
  const app = await mount(() => [row({ conversation: '00000000-0000-4000-8000-000000000099', title: 'Gone' })]);
  await app.pressLine();
  expect(app.shown()).toBe(app.ids.second);
  expect(app.host.querySelector('.work-line [role="alert"]')!.textContent).toBe('There is no such conversation.');
});

it('has no line without work, for work of the shown conversation alone and in the lobby', async () => {
  const app = await mount(() => []);
  expect(app.reads()).toBeGreaterThan(0);
  expect(app.line()).toBeNull();
  await app.tell([row({ conversation: app.ids.second, title: 'Second', phase: 'review' })]);
  expect(app.line()).toBeNull();
  await app.tell([row({ conversation: app.ids.first, title: 'First' })]);
  expect(app.line()).not.toBeNull();
  await app.open({ stream: lobbyStream });
  expect(app.host.querySelector('textarea')).not.toBeNull();
  expect(app.line()).toBeNull();
});

it('keeps the end of the conversation, a place further up, the draft and the focus when the line comes and goes', async () => {
  const app = await mount(() => []);
  const work = [row({ conversation: app.ids.first, title: 'First' })];
  const list = app.host.querySelector<HTMLElement>('.chat-scroll')!;
  // The list ends with as much room as the box below is high, so the line makes it longer.
  const end = () => (app.line() ? 1444 : 1400);
  let top = 0;
  Object.defineProperties(list, {
    scrollHeight: { configurable: true, get: () => end() + 600 }, clientHeight: { configurable: true, value: 600 },
    scrollTop: { configurable: true, get: () => Math.min(top, end()), set: (value: number) => { top = Math.max(0, Math.min(value, end())); } },
  });
  const scroll = (to: number) => act(async () => {
    list.scrollTop = to;
    list.dispatchEvent(new Event('scroll'));
  });
  await app.type('textarea', 'Half a thought');
  const field = app.host.querySelector('textarea')!;
  field.focus();
  const kept = () => {
    expect(app.host.querySelector('textarea')).toBe(field);
    expect(field.value).toBe('Half a thought');
    expect(document.activeElement).toBe(field);
  };
  await scroll(1400);
  await app.tell(work);
  expect(app.line()).not.toBeNull();
  expect(list.scrollTop).toBe(1444);
  kept();
  await app.tell([]);
  expect(app.line()).toBeNull();
  expect(list.scrollTop).toBe(1400);
  kept();
  await scroll(500);
  await app.tell(work);
  expect(list.scrollTop).toBe(500);
  await app.tell([]);
  expect(list.scrollTop).toBe(500);
  kept();
});
