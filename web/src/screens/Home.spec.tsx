import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount } from '../test/harness';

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
