import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { conversationId, conversationServer } from '../api/conversations.fake';
import { readOmakaseRoom } from '../api/omakase';
import { CONVERSATION_READ_KEY } from '../app/conversation-read';
import omakase from '../api/__fixtures__/omakase.json';
import { mount } from '../test/harness';
import { Home } from './Home';

let app: Awaited<ReturnType<typeof mount>> | undefined;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 4, 20, 18, 0) }); });
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.useRealTimers();
});

const chattedAt = (day: number, hour: number) => new Date(2026, 4, day, hour, 5).toISOString();
const room = (id: string, lastChat?: string | null) => ({ id, name: id, state: 'idle', status: '', lastChat });
const rooms = [
  room('silent', null), room('dated', chattedAt(2, 9)), room('today', chattedAt(20, 15)),
  room('yesterday', chattedAt(19, 9)), room('unsaid'),
];
const answers = { '/api/owner/screens': { screens: [{ id: 'notes', title: 'Notes' }] } };

const rows = () => [...app!.host.querySelectorAll('.room-row')].map((row) => [
  row.querySelector('strong')!.textContent, row.querySelector('.room-time')?.textContent ?? null,
]);

it.each([
  ['en', ['Today 3:05 PM', 'Yesterday 9:05 AM', 'May 2 9:05 AM'], 'No conversations yet.'],
  ['ko', ['오늘 오후 3:05', '어제 오전 9:05', '5월 2일 오전 9:05'], '아직 대화가 없습니다.'],
])('shows when each room was last chatted in, in %s', async (language, [today, yesterday, dated], none) => {
  app = await mount({ language, rooms, answers });
  const [lobby, ...rest] = rows();
  expect(lobby[1]).toBeNull();
  expect(rest).toEqual([
    ['today', today], ['yesterday', yesterday], ['dated', dated], ['silent', none], ['unsaid', null],
    ['Notes', null],
  ]);
});

it.each([
  ['en', 'Omakase', 'Check proposal', 'Check result', 'Needs an answer'],
  ['ko', '오마카세', '제안 확인', '결과 확인', '답변 필요'],
] as const)('lights only omakase rooms needing an answer in %s', (lang, status, proposal, result, other) => {
  const make = (state: 'question' | 'idle') => [
    { ...room('proposal', chattedAt(20, 15)), state, omakase: readOmakaseRoom(omakase.rooms.proposing) },
    { ...room('result', chattedAt(20, 14)), state: 'question' as const, omakase: readOmakaseRoom(omakase.rooms.asking) },
    { ...room('other', chattedAt(20, 13)), state: 'question' as const, omakase: readOmakaseRoom(omakase.rooms.building) },
    { ...room('ordinary', chattedAt(20, 12)), state: 'question' as const },
  ];
  const draw = (state: 'question' | 'idle', external: boolean) => {
    const markup = renderToStaticMarkup(<Home lang={lang} rooms={make(state)} screens={[]} unread={{ proposal: true }}
      lastConversation={undefined} unreadResult={false} unreadNotices={false} navigate={() => {}}
      external={external ? { state: 'active', confirm: '', device: '', projects: 'all', lobby: true, minutes: 240, notice: null, error: null, entering: false, reconnect: false, reconnecting: false } : null} logout={async () => true} />);
    const doc = new DOMParser().parseFromString(markup, 'text/html');
    return [...doc.querySelectorAll('.room-row:not(.lobby-row)')];
  };
  for (const external of [false, true]) {
    const rows = draw('question', external);
    expect(rows.slice(0, 3).map((row) => row.querySelector('.room-wait-pill')?.textContent)).toEqual([proposal, result, other]);
    for (const row of rows.slice(0, 3)) {
      expect(row.getAttribute('data-waits')).toBe('true');
      expect(row.querySelector('small')?.textContent).toBe(status);
      expect(row.querySelector('.room-time')?.textContent).toBeTruthy();
      expect(row.querySelector('.room-mark')?.getAttribute('aria-hidden')).toBe('true');
      expect(row.querySelector('.room-question')?.textContent).toBe('?');
      expect(row.querySelector('.unread-dot')).toBeNull();
      expect(row.querySelectorAll('button')).toHaveLength(0);
    }
    expect(rows[3].getAttribute('data-waits')).toBeNull();
    expect(rows[3].querySelector('.room-wait-pill')).toBeNull();
    const noLongerWaiting = draw('idle', external).find((row) => row.querySelector('strong')?.textContent === 'Choosing a name' || row.querySelector('strong')?.textContent === '이름을 정하는 중');
    expect(noLongerWaiting?.getAttribute('data-waits')).toBeNull();
    expect(noLongerWaiting?.querySelector('.unread-dot')).not.toBeNull();
  }
});

const talk = (count: number, title: string, at: string, open = true) =>
  ({ id: conversationId(count), title, state: 'idle', status: '', open, at, result: null });
/** The lists of the lobby's conversations as the server answers them. */
const lobbyLists = (records: ReturnType<typeof talk>[]) => {
  const list = (conversations: typeof records) => ({ conversations, next: null, last: null, at: 0 });
  return {
    '/api/lobby/conversations?open=1': list(records.filter(({ open }) => open)),
    '/api/lobby/conversations?closed=1': list([]),
    '/api/lobby/conversations': list(records),
  };
};
/** The dots of the lobby's row from left to right, each with its text. */
const lobbyDots = () => [...app!.host.querySelectorAll('.lobby-row [role="img"]')]
  .map((dot) => `${dot.className}: ${dot.getAttribute('aria-label')}`);
const lobbyRow = () => {
  const row = app!.host.querySelector('.lobby-row')!;
  return [row.querySelector('small')!.textContent, row.querySelector('.room-time')?.textContent ?? null,
    ...lobbyDots()];
};
const noticeDot = 'notice-dot: Unread notices', resultDot = 'unread-dot: Unread result';
const hint = 'Send a request to your coordinator.';

it.each([
  ['en', 'Today 3:05 PM', hint],
  ['ko', '오늘 오후 3:05', '코디네이터에게 요청을 보내세요.'],
])('shows the title and the time of the lobby’s last conversation, or the hint, in %s', async (language, time, none) => {
  const empty = talk(3, '', chattedAt(20, 17));
  app = await mount({ language, rooms, answers: lobbyLists([empty, talk(2, 'Plan the week', chattedAt(20, 15), false), talk(1, 'Earlier', chattedAt(19, 9))]) });
  expect(lobbyRow()).toEqual(['Plan the week', time]);
  await app.unmount();
  app = await mount({ language, rooms, answers: lobbyLists([empty]) });
  expect(lobbyRow()).toEqual([none, null]);
});

it('changes the lobby’s row with the events while home is open', async () => {
  app = await mount({ rooms, answers: lobbyLists([talk(1, 'Earlier', chattedAt(19, 9), false)]) });
  const tell = (data: unknown) => app!.emit({ stream: 'lobby', kind: 'conversations', data });
  await tell(talk(2, 'Newer', chattedAt(20, 15), false));
  expect(lobbyRow()).toEqual(['Newer', 'Today 3:05 PM']);
  await tell(talk(2, '', chattedAt(20, 16), false));
  expect(lobbyRow()).toEqual(['Earlier', 'Yesterday 9:05 AM']);
  await tell(talk(1, '', chattedAt(20, 17), false));
  expect(lobbyRow()).toEqual([hint, null]);
});

it('puts a dot on the lobby’s row while a notice is unread, and its text nowhere on home', async () => {
  app = await mount({ rooms, answers: lobbyLists([talk(1, 'Earlier', chattedAt(19, 9))]), storage: { getItem: () => null, setItem: () => {} } });
  await app.emit({ stream: 'lobby', kind: 'notice', data: { project: { id: 'today', name: 'today' }, summary: 'The build passed.' } });
  expect(lobbyRow()).toEqual(['Earlier', 'Yesterday 9:05 AM', noticeDot]);
  expect(app.host.textContent).not.toContain('The build passed.');
  await act(async () => app!.store.readAllNotices());
  expect(lobbyRow()).toEqual(['Earlier', 'Yesterday 9:05 AM']);
});

/** Home on a device with read marks, of a lobby with an open and a closed conversation that this device has not shown. */
async function openUnread() {
  const server = conversationServer(['lobby'], { pageSize: 9 });
  const open = server.add('lobby', [['Open', 'One']]), closed = server.add('lobby', [['Closed', 'Two']], false);
  const lists = ['?open=1', '?closed=1', ''].map((query) => `/api/lobby/conversations${query}`);
  app = await mount({ rooms, answers: Object.fromEntries(lists.map((path) => [path, server.get(path)])),
    storage: { getItem: (key) => key === CONVERSATION_READ_KEY ? '{"before":1,"seen":{}}' : null, setItem: () => {} } });
  const other = app.get.getMockImplementation()!;
  app.get.mockImplementation(async (path) => server.get(path) ?? other(path));
  /** Shows a conversation of the lobby and goes back to home. */
  const read = async (id: string) => {
    await app!.open({ stream: 'lobby' });
    await act(async () => app!.store.showConversation('lobby', id));
    await act(async () => app!.store.navigate(null));
  };
  return { open, closed, read };
}
const tellNotice = () => app!.emit({ stream: 'lobby', kind: 'notice', data: { project: { id: 'today', name: 'today' }, summary: 'The build passed.' } });

it('keeps the unread dot on the lobby’s row until its open and its closed conversation were shown', async () => {
  const { open, closed, read } = await openUnread();
  expect(lobbyDots()).toEqual([resultDot]);
  await read(open);
  expect(lobbyDots()).toEqual([resultDot]);
  await read(closed);
  expect(lobbyDots()).toEqual([]);
});

it('shows a dot of its own for a notice, which stays when the conversations were read', async () => {
  const { open, closed, read } = await openUnread();
  await tellNotice();
  expect(lobbyDots()).toEqual([noticeDot, resultDot]);
  await read(open);
  await read(closed);
  expect(lobbyDots()).toEqual([noticeDot]);
  await act(async () => app!.store.readAllNotices());
  expect(lobbyDots()).toEqual([]);
});

it.each([
  ['without the lobby', false, ['Room notices of this session.', null]],
  ['with the lobby readable', true, ['Open', 'Yesterday 9:05 AM']],
])('shows an external session %s only what it may read', async (_, lobby, expected) => {
  app = await mount({ rooms, answers: {
    ...lobbyLists([talk(2, 'Closed', chattedAt(20, 15), false), talk(1, 'Open', chattedAt(19, 9))]),
    '/api/rooms/today/conversations?open=1': { conversations: [], next: null, last: null, at: 0 },
    '/api/session': { plane: 'external', state: 'active', language: 'en', lobby, minutes: 240, projects: 'all' },
  } });
  await app.emit({ stream: 'lobby', kind: 'conversations', data: talk(3, 'Closed later', chattedAt(20, 16), false) });
  expect(lobbyRow()).toEqual(expected);
  expect(app.get.mock.calls.filter(([path]) => path.startsWith('/api/lobby/conversations')).map(([path]) => path))
    .toEqual(lobby ? ['/api/lobby/conversations?open=1'] : []);
});

const omakaseRows = () => [...app!.host.querySelectorAll('.room-row:not(.lobby-row)')].map((row) => [
  row.getAttribute('data-mark'), row.querySelector('.room-mark')!.textContent, row.querySelector('strong')!.textContent, row.querySelector('small')?.textContent,
]);

it.each([
  ['en', 'C', 'Choosing a name', 'Omakase · Discussing', 'Omakase · Building · 1/3 features', 'Idle'],
  ['ko', '이', '이름을 정하는 중', '오마카세 · 토의 중', '오마카세 · 만드는 중 · 기능 1/3', '대기 중'],
])('marks the row of an omakase project in words too and leaves it in its order, in %s', async (language, initial, unnamed, discussing, building, idle) => {
  const { rooms: steps } = omakase;
  app = await mount({ language, rooms: [
    { ...room('omakase-ab12cd', chattedAt(20, 12)), omakase: steps.discussing }, { ...room('Sound map', chattedAt(19, 9)), omakase: steps.building },
    { ...room('taken', chattedAt(18, 9)), omakase: null }, room('newest', chattedAt(20, 15)),
  ] });
  expect(omakaseRows().slice(0, 4)).toEqual([
    [null, 'N', 'newest', idle], ['omakase', initial, unnamed, discussing], ['omakase', 'S', 'Sound map', building], [null, 'T', 'taken', idle],
  ]);
});
