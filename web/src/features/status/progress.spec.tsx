import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { progressPath } from '../../api/progress';
import { createEngine } from '../../mock/engine';
import { createMockTransport } from '../../mock/transport';
import { mount, project, roomView } from '../../test/harness';

const RECORD = progressPath(project.id);

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
});

const mocked = () => createMockTransport(createEngine('default')).get<Record<string, unknown>>(progressPath('shop'));
const cards = () => [...app!.host.querySelectorAll<HTMLButtonElement>('.lanes button')];
const words = (element: Element) => [...element.querySelectorAll('span, strong')]
  .filter((part) => !part.querySelector('span, strong') && part.textContent).map((part) => part.textContent!.trim());
const press = (element: HTMLElement) => act(async () => element.click());
const view = () => app!.host.querySelector('.chat-scroll')!;

async function openProgress(answer: unknown, language = 'en') {
  app = await mount({ language, answers: { [RECORD]: answer } });
  await app.open(roomView);
  await app.click(language === 'ko' ? '상태' : 'Status');
}

const lines = () => [...app!.host.querySelectorAll('.lanes > p')].map((line) => line.textContent);
const rows = () => [...app!.host.querySelectorAll('.lanes .view-row')].map((row) => row.textContent);

it('shows how many tasks nobody holds and one card a lane, and unfolds and folds the tasks of one', async () => {
  await openProgress(await mocked());
  expect(lines()).toEqual(['Tasks nobody holds: 5 · Can start now: 2']);
  expect(cards().map(words)).toEqual([
    ['search', 'Tasks nobody holds: 2 · Can start now: 1'],
    ['settings', 'Tasks nobody holds: 2 · Can start now: 0'],
    ['Tasks without a lane', 'Tasks nobody holds: 1 · Can start now: 1'],
  ]);
  expect(view().querySelector('.lanes [role="progressbar"]')).toBeNull();
  expect(cards().map((card) => card.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false']);
  // The sessions at work stand under the lanes.
  expect(view().querySelector('.record-line')!.textContent).toContain('Sessions at work');
  expect(view().querySelector('.lanes')!.compareDocumentPosition(view().querySelector('.record')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

  expect(rows()).toEqual([]);
  await press(cards()[0]!);
  expect(cards()[0]!.getAttribute('aria-expanded')).toBe('true');
  expect(rows()).toEqual(['T044 검색어 자동 완성Can start', 'T045 검색 결과 정렬Waits for an earlier task']);
  await press(cards()[1]!);
  expect(rows().slice(2)).toEqual(['T046 알림 설정 화면Waits for the files of session checkout', 'T047 언어 선택Blocked']);
  // A shape of its own stands beside the words of each state.
  expect(new Set([...app!.host.querySelectorAll('.lanes [data-state] svg')].map((shape) => shape.innerHTML)).size).toBe(4);
  await press(cards()[1]!);
  await press(cards()[0]!);
  expect(cards()[0]!.getAttribute('aria-expanded')).toBe('false');
  expect(rows()).toEqual([]);
  expect(app!.post).not.toHaveBeenCalled();
});

it('names the counts and the states in Korean', async () => {
  const task = (id: string, state: string, tag?: string) => ({ id, title: 'x', state, tag });
  await openProgress({ remaining: 5, free: 5, ready: 1, running: { sessions: [] }, lanes: [{ lane: 'a', free: 5, ready: 1, tasks: [
    task('T001', 'ready'), task('T002', 'files', 'night'), task('T003', 'files'), task('T004', 'waiting'), task('T005', 'blocked')] }] }, 'ko');
  expect(lines()).toEqual(['아무도 안 맡은 태스크 5개 · 지금 시작 가능 1개']);
  await press(cards()[0]!);
  expect(rows()).toEqual(['T001 x시작 가능', 'T002 xnight 세션의 파일을 기다림', 'T003 x다른 세션의 파일을 기다림', 'T004 x앞선 태스크를 기다림', 'T005 x막힘']);
});

it('says that sessions hold every task left, only when none is free', async () => {
  await openProgress({ ...await mocked(), free: 0, ready: 0, lanes: [] });
  expect(lines()).toEqual(['Tasks nobody holds: 0 · Can start now: 0', 'Sessions hold every task left.']);
  expect(cards()).toEqual([]);
});

it('says that no task is left and still lists the sessions, in the language of the owner', async () => {
  await openProgress({ ...await mocked(), remaining: 0, free: 0, ready: 0, lanes: [] }, 'ko');
  expect(app!.host.querySelector('.lanes')!.textContent).toBe('남은 태스크가 없습니다.');
  expect(view().querySelector('.record-line')!.textContent).toContain('실행 중인 세션');
  await app!.unmount();

  await openProgress({ remaining: 0, lanes: [], proposals: [], running: { sessions: [] } });
  expect(view().textContent).toBe('No task left.');
});

it('leaves out what the read does not give and counts nothing itself', async () => {
  await openProgress({ remaining: 9, free: 3, lanes: [
    { lane: 'odd', free: 2, tasks: [{ id: 'T001', state: 'paused' }, { title: 'No ID' }] },
    { free: 1, tasks: [] },
  ], running: { sessions: [] } });
  expect(view().textContent).toBe('Tasks nobody holds: 3oddTasks nobody holds: 2');
  await press(cards()[0]!);
  expect(rows()).toEqual(['T001 ']);
  await app!.unmount();

  // An older server counts every task left and lists those that sessions hold: none of it is shown as free.
  await openProgress({ remaining: 6, working: 1, waiting: 1, running: { sessions: [] },
    lanes: [{ lane: 'checkout', state: 'working', done: 3, total: 5, left: 2, tasks: [{ id: 'T041', title: 'Held', state: 'working' }] }] });
  expect(view().textContent).toBe('No session is at work and no candidate waits for a choice.');
});
