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

it('shows the counts and one card a lane, and unfolds and folds the tasks of one', async () => {
  await openProgress(await mocked());
  expect(app!.host.querySelector('.lanes > p')!.textContent).toBe('Tasks left: 6 · Lanes at work: 1 · Lanes waiting: 1');
  expect(cards().map(words)).toEqual([
    ['checkout', 'At work', '3 / 5', '2 left'],
    ['search', 'In review', '1 / 2', '1 left'],
    ['settings', 'Waiting', '0 / 2', '2 left'],
    ['Tasks without a lane', '1 left'],
  ]);
  expect(cards().map((card) => card.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'))).toEqual(['3', '1', '0', undefined]);
  // A shape of its own stands beside each word.
  expect(new Set(cards().slice(0, 3).map((card) => card.querySelector('[data-state] svg')!.innerHTML)).size).toBe(3);
  expect(cards().map((card) => card.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false', 'false']);
  // The sessions at work stand under the lanes.
  expect(view().querySelector('.record-line')!.textContent).toContain('Sessions at work');
  expect(view().querySelector('.lanes')!.compareDocumentPosition(view().querySelector('.record')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

  const rows = () => [...app!.host.querySelectorAll('.lanes .view-row')].map((row) => row.textContent);
  expect(rows()).toEqual([]);
  await press(cards()[0]!);
  expect(cards()[0]!.getAttribute('aria-expanded')).toBe('true');
  expect(rows()).toEqual(['T041 장바구니 수량 바꾸기At work', 'T042 결제 실패 안내Waiting']);
  await press(cards()[0]!);
  expect(cards()[0]!.getAttribute('aria-expanded')).toBe('false');
  expect(rows()).toEqual([]);
  expect(app!.post).not.toHaveBeenCalled();
});

it('says that no task is left and still lists the sessions, in the language of the owner', async () => {
  await openProgress({ ...await mocked(), remaining: 0, working: 0, waiting: 0, lanes: [] }, 'ko');
  expect(app!.host.querySelector('.lanes')!.textContent).toBe('남은 태스크가 없습니다.');
  expect(view().querySelector('.record-line')!.textContent).toContain('실행 중인 세션');
  await app!.unmount();

  await openProgress({ remaining: 0, lanes: [], proposals: [], running: { sessions: [] } });
  expect(view().textContent).toBe('No task left.');
});

it('leaves out what the read does not give and counts nothing itself', async () => {
  await openProgress({ remaining: 9, lanes: [
    { lane: 'odd', state: 'paused', total: 4, tasks: [{ id: 'T001' }, { title: 'No ID' }] },
    { state: 'working', tasks: [] },
  ], running: { sessions: [] } });
  expect(view().textContent).toBe('Tasks left: 9odd');
  await press(cards()[0]!);
  expect([...app!.host.querySelectorAll('.lanes .view-row')].map((row) => row.textContent)).toEqual(['T001 ']);
});
