import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import type { LearnedList } from '../../api/defaults';
import { HttpError } from '../../api/transport';
import { mount, roomView } from '../../test/harness';
import { afterPresses } from './DefaultsSheet';

const path = '/api/rooms/sample/defaults';
const own = { id: 'd1', line: 'Report in three lines', scope: 'project', at: '2026-12-20' } as const;
const every = { id: 'd2', line: 'Run the design work on the strongest model', scope: 'global', at: '2026-12-24' } as const;
const twice = { id: 'c1', line: 'Run the tests before a commit', days: ['2026-12-25', '2026-12-26'], counted: 2, asked: null };
const asked = { id: 'c2', line: 'Answer in short sentences', days: ['2026-12-20', '2026-12-24', '2026-12-27'], counted: 3, asked: 'main' };
const list = (fields: Partial<LearnedList> = {}): LearnedList => ({ defaults: [], candidates: [], conversations: 3, ...fields });
const full = list({ defaults: [own, every], candidates: [twice] });
const EXTERNAL = { '/api/session': { plane: 'external', state: 'active', projects: 'all', lobby: true, minutes: 30, language: 'en' } };

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
});

async function open(learned: LearnedList | undefined, options: Parameters<typeof mount>[0] = {}) {
  app = await mount({ ...options, answers: { ...(learned && { [path]: learned }), ...options.answers } });
  await app.open(roomView);
  await press(app.host.querySelector<HTMLElement>('.conversation-heading button[aria-haspopup="dialog"]')!);
  const name = options.language === 'ko' ? '학습된 기본값' : 'Learned defaults';
  await press([...document.body.querySelectorAll<HTMLElement>('.menu-row')].find((row) => row.textContent!.includes(name))!);
  return app;
}
const sheet = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
const rows = () => [...sheet().querySelectorAll('.inbox-row')];
const lines = () => rows().map((row) => row.querySelector('p')!.textContent);
const inRow = (line: string, name: string) => [...rows().find((row) => row.querySelector('p')!.textContent === line)!
  .querySelectorAll('button')].find((button) => button.textContent === name)!;
const press = (target: HTMLElement) => act(async () => target.click());

it('has a row between project settings and the inbox, without a count and without a mark on the menu button', async () => {
  app = await mount({ answers: { [path]: full } });
  await app.open(roomView);
  const menu = app.button('Room menu')!;
  await press(menu);
  const names = [...document.body.querySelectorAll('.menu-name')].map((name) => name.textContent);
  expect(names.slice(1, 4)).toEqual(['Project settings', 'Learned defaults', 'Inbox']);
  const row = [...document.body.querySelectorAll('.menu-row')].find((button) => button.textContent!.includes('Learned defaults'))!;
  expect(row.querySelector('.menu-badge')).toBeNull();
  expect(menu.querySelector('.menu-mark')).toBeNull();
  expect(menu.getAttribute('aria-label')).toBe('Room menu');
});

it('shows no row to an external session', async () => {
  app = await mount({ answers: EXTERNAL });
  await app.open(roomView);
  await press(app.button('Room menu')!);
  const names = [...document.body.querySelectorAll('.menu-name')].map((name) => name.textContent);
  expect(names).toEqual(['New conversation', 'Start Yammy', 'Past conversations']);
  expect(app.get.mock.calls.some(([asked]) => asked === path)).toBe(false);
});

it('lists the defaults first with their day, a mark for every project and a remove button, then the candidates', async () => {
  await open(full);
  expect(sheet().getAttribute('aria-label')).toBe('Learned defaults');
  expect(lines()).toEqual([own.line, every.line, twice.line]);
  expect(rows().map((row) => row.querySelector('.inbox-meta')!.textContent)).toEqual(['Confirmed Dec 20', 'Every projectConfirmed Dec 24', '']);
  expect(rows().map((row) => [...row.querySelectorAll('button')].map((button) => button.textContent))).toEqual([
    ['Remove'], ['Remove'], ['Default of this project now', 'Discard'],
  ]);
  const heading = sheet().querySelector('h3')!;
  expect(heading.textContent).toBe('Candidates: asked about after 3 conversations');
  expect(rows()[1].compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const marks = rows()[2].querySelector('[role="img"]')!;
  expect(marks.getAttribute('aria-label')).toBe('2 of 3 conversations');
  expect([...marks.children].map((mark) => mark.getAttribute('data-filled'))).toEqual(['true', 'true', 'false']);
});

it('draws as many marks as the server counts conversations', async () => {
  await open(list({ candidates: [twice], conversations: 5 }));
  expect(sheet().querySelector('h3')!.textContent).toBe('Candidates: asked about after 5 conversations');
  expect(sheet().querySelector('[role="img"]')!.children).toHaveLength(5);
});

it('changes the list at the press and keeps what the server answers', async () => {
  const { post } = await open(full);
  let answer!: (data: unknown) => void;
  post.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  await press(inRow(every.line, 'Remove'));
  expect(lines()).toEqual([own.line, twice.line]);
  expect(post.mock.calls.at(-1)).toEqual([path, { action: 'remove', id: 'd2' }]);
  await act(async () => answer(list({ defaults: [own], candidates: [twice] })));
  expect(lines()).toEqual([own.line, twice.line]);

  await press(inRow(twice.line, 'Default of this project now'));
  expect(post.mock.calls.at(-1)).toEqual([path, { action: 'confirm', id: 'c1', scope: 'project' }]);
  expect(sheet().querySelector('h3')).toBeNull();
  expect(lines()).toEqual([own.line, twice.line]);
  await act(async () => answer(list({ defaults: [own, { id: 'd3', line: twice.line, scope: 'project', at: '2026-12-27' }] })));
  expect(rows()[1].querySelector('.inbox-meta')!.textContent).toBe('Confirmed Dec 27');
});

it('discards a candidate with one press', async () => {
  const { post } = await open(list({ candidates: [twice] }));
  post.mockResolvedValue(list());
  await press(inRow(twice.line, 'Discard'));
  expect(post.mock.calls.at(-1)).toEqual([path, { action: 'refuse', id: 'c1' }]);
  expect(rows()).toHaveLength(0);
  expect(sheet().textContent).toContain('repeat in 3 conversations');
});

it('returns the row with the reason when the server refuses', async () => {
  const { post } = await open(full);
  post.mockRejectedValue(new HttpError(409, { error: 'This project already holds 12 defaults. Remove one first.', reason: 'full' }));
  await press(inRow(twice.line, 'Default of this project now'));
  expect(lines()).toEqual([own.line, every.line, twice.line]);
  expect(sheet().querySelector('[role="alert"]')!.textContent).toBe('This project already holds 12 defaults. Remove one first.');
  post.mockRejectedValue(new Error('offline'));
  await press(inRow(own.line, 'Remove'));
  expect(lines()).toEqual([own.line, every.line, twice.line]);
  expect(sheet().querySelector('[role="alert"]')!.textContent).toBe('Could not save the answer.');
});

it('says in one line how a default comes about when there is nothing to list', async () => {
  await open(list());
  expect(rows()).toHaveLength(0);
  expect([...sheet().querySelectorAll('p')].map((line) => line.textContent)).toEqual([
    'An instruction on how to work that you repeat in 3 conversations is asked about, and your confirmation makes it a default.',
  ]);
});

it('offers to read again when the list cannot be read', async () => {
  const { get } = await open(undefined);
  expect(sheet().querySelector('[role="alert"]')!.textContent).toBe('Could not read the learned defaults.');
  get.mockResolvedValueOnce(list({ defaults: [own] }));
  await press([...sheet().querySelectorAll('button')].find((button) => button.textContent === 'Try again')!);
  expect(lines()).toEqual([own.line]);
});

it('closes the card of the conversation when its candidate is answered in the sheet', async () => {
  const card = () => app!.host.querySelector('[aria-label="Make this a default?"]');
  app = await mount({ answers: { [path]: list({ candidates: [asked] }) } });
  await app.open(roomView);
  await app.frame({ type: 'start', text: 'Short sentences from now on', speaker: 'claude' });
  await app.frame({ type: 'answer', text: 'Noted.', learned: { id: asked.id, line: asked.line, days: asked.days } });
  expect(card()).not.toBeNull();
  await app.fromMenu('Learned defaults');
  app.post.mockResolvedValue(list());
  await press(inRow(asked.line, 'Discard'));
  expect(card()).toBeNull();
});

it('has every string in Korean', async () => {
  await open(full, { language: 'ko' });
  expect(sheet().getAttribute('aria-label')).toBe('학습된 기본값');
  expect(sheet().querySelector('h3')!.textContent).toBe('후보: 대화 3번에서 말하면 물어봅니다');
  expect(sheet().querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('대화 3번 중 2번');
  expect(rows().map((row) => [...row.querySelectorAll('button')].map((button) => button.textContent))).toEqual([
    ['제거'], ['제거'], ['지금 이 프로젝트 기본값으로', '버리기'],
  ]);
  expect(rows()[1].querySelector('.inbox-meta')!.textContent).toBe('모든 프로젝트12월 24일 확정');
});

it('applies the presses on their way to the list', () => {
  expect(afterPresses(full, { d1: 'remove', c1: 'confirm' })).toEqual({
    defaults: [every, { id: 'c1', line: twice.line, scope: 'project', at: '' }], candidates: [],
  });
  expect(afterPresses(full, { c1: 'refuse' })).toEqual({ defaults: [own, every], candidates: [] });
});
