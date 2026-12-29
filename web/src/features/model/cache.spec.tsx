// The time left of the prompt cache in the model control (WEB-65).
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { conversationServer } from '../../api/conversations.fake';
import { lobbyStream } from '../../api/transport';
import type { ChatFrame, PromptCache } from '../../chat/reduce';
import { mount, project, roomView } from '../../test/harness';
import { cacheLeft } from './CacheClock';

const MINUTE = 60_000;
const NOW = Date.parse('2026-05-20T09:00:00Z');
const ROOM = '/api/rooms/sample/model';
const saved = (change: object = {}) => ({ tool: 'claude', choice: { tool: null }, model: null, models: ['large', 'small'],
  tools: ['claude', 'codex'].map((tool) => ({ tool, available: true, reason: null })), ...change });
const aged = (age: number, minutes = 60): PromptCache => ({ at: NOW - age * MINUTE, minutes });

let app: Awaited<ReturnType<typeof mount>>;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW }); });
afterEach(async () => {
  await app?.unmount();
  vi.useRealTimers();
});

async function open(room: object = saved(), language = 'en', several: Record<string, unknown> = {}) {
  const answers: Record<string, unknown> = { '/api/session': { paired: true, language }, [ROOM]: room, ...several };
  app = await mount({ answers, rooms: [{ ...project, state: 'idle', status: '' }] });
  await app.open(roomView);
  return answers;
}
async function turn(cache?: PromptCache, { tool = 'claude', model = 'large' } = {}) {
  await app.frame({ type: 'start', text: 'Go', speaker: tool });
  await app.frame({ type: 'answer', text: 'Done.', model, ...(cache ? { cache } : {}) });
}
const control = () => app.host.querySelector<HTMLButtonElement>('.composer .model-control')!;
const clock = () => control().querySelector<HTMLElement>('.cache-clock');
const time = () => clock()?.textContent ?? null;
const name = () => control().getAttribute('aria-label')!;
const sheet = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
const facts = () => [...sheet().querySelectorAll('.cache-facts dl > div, .cache-facts p')]
  .map((entry) => [...entry.children].map((part) => part.textContent).join(': ') || entry.textContent);
const pass = (minutes: number) => act(async () => { vi.advanceTimersByTime(minutes * MINUTE); });
const changed = () => app.emit({ stream: roomView.stream, kind: 'model' as 'rooms', data: {} });

it.each([
  [60, 0, 60, 'fresh'], [60, 18, 42, 'fresh'], [60, 49, 11, 'fresh'], [60, 49.5, 10, 'soon'], [60, 59.5, 0, 'soon'], [60, 60, 0, 'expired'],
  // A fifth of a short lifetime is less than ten minutes.
  [5, 3, 2, 'fresh'], [5, 3.5, 1, 'fresh'], [5, 4, 1, 'soon'], [5, 5, 0, 'expired'],
  // The device's clock is behind.
  [60, -3, 60, 'fresh'],
])('of %d minutes, %d after the response, leaves %d and is %s', (lifetime, age, minutes, state) => {
  const left = cacheLeft(aged(age, lifetime), NOW)!;
  expect(left).toMatchObject({ minutes, state });
  expect(left.share).toBeCloseTo(Math.min(1, 1 - age / lifetime));
});

it('gives nothing past a least lifetime', () => {
  expect(cacheLeft({ ...aged(24, 30), least: true }, NOW)).toMatchObject({ minutes: 6, state: 'soon' });
  expect(cacheLeft({ ...aged(30, 30), least: true }, NOW)).toBeNull();
});

it('counts down beside the model, warns and expires, with the words in the name alone', async () => {
  await open();
  await turn(aged(18));
  expect([time(), clock()!.dataset.state]).toEqual(['42m', 'fresh']);
  expect(name()).toBe('claude · Automatic (large) · Idle · prompt cache 42 minutes left');
  expect(clock()!.closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
  expect(clock()!.getAttribute('aria-hidden')).toBe('true');
  await pass(34);
  expect([time(), clock()!.dataset.state]).toEqual(['8m', 'soon']);
  await pass(7.5);
  expect(time()).toBe('<1m');
  expect(name()).toContain('prompt cache less than a minute left');
  await pass(1);
  expect([time(), clock()!.dataset.state]).toEqual(['expired', 'expired']);
  expect(name()).toContain('prompt cache expired');
});

it('reads the time when the page becomes visible again', async () => {
  await open();
  await turn(aged(18));
  vi.setSystemTime(NOW + 5 * MINUTE);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(time()).toBe('37m');
});

it('marks a least time as about and shows nothing past it', async () => {
  await open(saved({ tool: 'codex' }), 'ko');
  await turn({ ...aged(6, 30), least: true }, { tool: 'codex' });
  expect(time()).toBe('약 24분');
  expect(name()).toContain('캐시 약 24분 남음');
  await act(async () => control().click());
  expect(facts()).toEqual(['남은 시간: 약 24분', '마지막 응답 후: 6분', '유지 시간: 30분 이상',
    '시간 안에 보내면 캐시를 읽고 시간이 다시 시작됩니다. 지나면 대화 전체를 다시 쓸 수 있습니다.']);
  await pass(24);
  expect(time()).toBeNull();
  expect(name()).not.toContain('캐시');
  expect(facts()).toEqual([]);
});

it('has the facts in the sheet, also once expired', async () => {
  await open(undefined, 'ko');
  await act(async () => control().click());
  expect(facts()).toEqual([]);
  await turn(aged(0));
  const rule = '시간 안에 보내면 캐시를 읽고 시간이 다시 시작됩니다. 지나면 대화 전체를 다시 씁니다.';
  expect(facts()).toEqual(['남은 시간: 60분', '마지막 응답 후: 1분 미만', '유지 시간: 1시간', rule]);
  await pass(61);
  expect(facts()).toEqual(['남은 시간: 만료', '마지막 응답 후: 61분', '유지 시간: 1시간', rule]);
});

it('is hidden while its own turn works and goes with an answer that has none', async () => {
  await open();
  await turn(aged(18));
  await app.frame({ type: 'start', text: 'More', speaker: 'claude' });
  expect(time()).toBeNull();
  // It is no new response of the tool.
  await app.frame({ type: 'fatal', text: 'Gone.' });
  expect(time()).toBe('42m');
  await turn(aged(0));
  expect(time()).toBe('60m');
  await app.frame({ type: 'start', text: 'More', speaker: 'claude' });
  await app.frame({ type: 'answer', text: 'Cut.', error: true, cut: true });
  expect(time()).toBeNull();
});

it('is hidden while another tool or model is chosen, and back with the choice', async () => {
  const answers = await open();
  await turn(aged(18));
  for (const other of [{ model: 'small' }, { tool: 'codex', choice: { tool: 'codex' } }, { tool: null }]) {
    answers[ROOM] = saved(other);
    await changed();
    expect(time(), JSON.stringify(other)).toBeNull();
    answers[ROOM] = saved({ model: 'large' });
    await changed();
    expect(time()).toBe('42m');
  }
  // A choice on its way counts at once.
  app.post.mockReturnValueOnce(new Promise(() => {}));
  await act(async () => app.store.chooseModel(roomView.stream, 'claude', 'small'));
  expect(time()).toBeNull();
  app.post.mockReturnValueOnce(new Promise(() => {}));
  await act(async () => app.store.chooseModel(roomView.stream, 'claude', null));
  expect(time()).toBe('42m');
});

it('takes an alias for the model that ran by the server’s name, and shows nothing for what it cannot compare', async () => {
  const alias = { model: 'large', names: { large: 'large 5' } };
  const answers = await open(saved({ ...alias, ran: { model: 'large-5-0', name: 'large 5' } }));
  await turn(aged(18), { model: 'large-5-0' });
  expect(time()).toBe('42m');
  answers[ROOM] = saved(alias);
  await changed();
  expect(time()).toBeNull();
});

it('shows nothing when the tool that ran is not known', async () => {
  await open();
  await app.frame({ type: 'answer', text: 'Done.', model: 'large', cache: aged(18) });
  expect(time()).toBeNull();
});

it('belongs to the tool that answered, not to the one the lobby started with, live and from the page', async () => {
  const frames: ChatFrame[] = [{ type: 'start', text: 'Go', speaker: 'claude' },
    { type: 'answer', text: 'Done.', model: 'large', tool: 'codex', cache: { ...aged(6, 30), least: true } }];
  const lobby = async (answers: Record<string, unknown>) => {
    app = await mount({ answers });
    await app.open({ stream: lobbyStream });
  };
  await lobby({ '/api/lobby/model': saved({ tool: 'codex' }) });
  for (const frame of frames) await app.frame(frame, lobbyStream);
  expect(time()).toBe('~24m');
  expect(name()).toContain('Automatic (large)');
  await app.unmount();

  const server = conversationServer([lobbyStream]), id = server.add(lobbyStream);
  for (const frame of frames) server.say(lobbyStream, id, frame);
  await lobby({ [`/api/lobby/model?conversation=${id}`]: saved({ tool: 'codex' }),
    ...Object.fromEntries(['/api/lobby/conversations?open=1', `/api/lobby/conversations/${id}`].map((path) => [path, server.get(path)])) });
  expect(time()).toBe('~24m');
});

it('comes back from the page of the conversation, and work in another conversation of the room does not hide it', async () => {
  const server = conversationServer([lobbyStream, roomView.stream]);
  const frames: ChatFrame[] = [{ type: 'start', text: 'Go', speaker: 'claude' }, { type: 'answer', text: 'Done.', model: 'large', cache: aged(18) }];
  const other = server.add(roomView.stream), id = server.add(roomView.stream);
  for (const frame of frames) server.say(roomView.stream, id, frame);
  server.say(roomView.stream, other, { type: 'start', text: 'Work', speaker: 'claude' });
  await open(undefined, 'en', { ...Object.fromEntries(['/api/lobby/conversations?open=1', '/api/rooms/sample/conversations?open=1',
    ...[id, other].map((one) => `/api/rooms/sample/conversations/${one}`)].map((path) => [path, server.get(path)])),
  ...Object.fromEntries([id, other].map((one) => [`${ROOM}?conversation=${one}`, saved()])) });
  await act(async () => app.store.showConversation(roomView.stream, id));
  expect(time()).toBe('42m');
  await act(async () => app.store.showConversation(roomView.stream, other));
  expect(time()).toBeNull();
});
