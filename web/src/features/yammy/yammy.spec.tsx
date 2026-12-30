import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { HttpError } from '../../api/transport';
import { mount, roomView } from '../../test/harness';
import { MESSAGE_LENGTH } from '../setup/sheet';
import { hourChoices, savedHours, SETUP_WAIT_MS, startBody, timeLeft, YAMMY_HOURS } from './message';

const LEVELS = ['performance', 'quality', 'design', 'ux', 'product'];
const NAMES = ['Performance', 'Quality', 'Design', 'User flows', 'Product'];
const BUSY = 'Two Yammy runs already work in this room. Another can start once one of them ends.';
const NEED_FOCUS = 'Another run works in this room, so write what to look at.';
const SAME_FOCUS = 'A Yammy run already works on this focus. Write another one.';
const RUN = '/api/rooms/sample/yammy';
const FRAME = '/api/rooms/sample/frame';

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.useRealTimers();
});

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const alert = () => dialog()!.querySelector('[role="alert"]')?.textContent;
const buttons = () => [...dialog()!.querySelectorAll('button')].map((button) => button.textContent);
const inDialog = (name: string) => [...dialog()!.querySelectorAll('button')].find((button) => button.textContent === name)!;
const press = (target: HTMLElement) => act(async () => target.click());
const radios = () => [...dialog()!.querySelectorAll<HTMLFieldSetElement>('fieldset')].map((group) => ({
  legend: group.querySelector('legend')!.textContent,
  options: [...group.querySelectorAll('label')].map((label) => label.textContent),
  checked: group.querySelector('input:checked')!.closest('label')!.textContent,
}));
const pick = (name: string) => press([...dialog()!.querySelectorAll('label')]
  .find((label) => label.textContent === name)!.querySelector('input')!);
const type = (value: string) => act(async () => {
  const field = dialog()!.querySelector('textarea')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});
const header = () => app!.host.querySelector('.conversation-heading')!;
const button = () => app!.host.querySelector<HTMLButtonElement>('.yammy-button')!;
const description = () => document.getElementById(button().getAttribute('aria-describedby') ?? '')?.textContent;
const frames = () => app!.frames() as { type: string; request?: number; text?: string }[];

async function open(options: Parameters<typeof mount>[0] = {}) {
  app = await mount(options);
  await app.open();
  return app;
}

async function reply(result: Record<string, unknown> | undefined = {}, error?: string) {
  const request = frames().findLast(({ type }) => type === 'setup')!.request!;
  await app!.frame({ type: 'setup', request, ...(error === undefined
    ? { result: { levels: LEVELS, yammyLevel: 'quality', yammyHours: '2', ...result } } : { error }) });
}

async function openSheet(result?: Record<string, unknown>) {
  await press(button());
  await reply(result);
}

it('shows the line only in the room chat above the composer', async () => {
  await open();
  expect(button().textContent).toBe('Yammy now');
  expect(description()).toBe('Improves the project for the hours you set');
  expect(button().closest('.chat-input')?.querySelector('.composer')).not.toBeNull();
  expect(header().textContent).not.toContain('Yammy');
  for (const tab of ['Sketch', 'Showcase', 'Status']) {
    await app!.click(tab);
    expect(app!.host.querySelector('.yammy-button')).toBeNull();
  }
  await app!.open({ stream: 'lobby' });
  expect(app!.host.querySelector('.yammy-button')).toBeNull();
});

it('asks the room for its setup and offers its hours, scopes and an empty text', async () => {
  await open();
  await press(button());
  expect(dialog()!.getAttribute('aria-label')).toBe('Yammy');
  expect(app!.post.mock.calls).toEqual([[FRAME, { type: 'setup', request: expect.any(Number) }]]);
  expect(buttons()).toEqual(['Close']);

  await reply({ yammyHours: '4' });
  expect(radios()).toEqual([
    { legend: 'Hours', options: ['1 h', '2 h', '4 h', '8 h'], checked: '4 h' },
    { legend: 'Yammy scope', options: NAMES, checked: 'Quality' },
  ]);
  expect(dialog()!.querySelector('textarea')!.value).toBe('');
  expect(buttons()).toEqual(['Cancel', 'Start']);
  await press(inDialog('Cancel'));
  expect(dialog()).toBeNull();
  expect(frames()).toHaveLength(1);
});

it('offers saved hours that are none of the four as a fifth choice, and takes an older reply', async () => {
  await open();
  await openSheet({ yammyHours: '3' });
  expect(radios()[0]).toEqual({ legend: 'Hours', options: ['1 h', '2 h', '3 h', '4 h', '8 h'], checked: '3 h' });
  await press(inDialog('Cancel'));
  await openSheet({ yammyHours: undefined });
  expect(radios()[0]).toEqual({ legend: 'Hours', options: ['1 h', '2 h', '4 h', '8 h'], checked: '1 h' });
});

it.each([
  ['', {}],
  ['  the sign-in screen\nand its errors  ', { text: 'the sign-in screen\nand its errors' }],
])('starts a run by the route and sends nothing into the conversation (text %j)', async (text, focus) => {
  await open();
  app!.store.editDraft(roomView.stream, 'a draft');
  await openSheet();
  await pick('8 h');
  await pick('Design');
  await type(text);
  app!.post.mockClear();
  let answer!: (page: unknown) => void;
  app!.post.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  await press(inDialog('Start'));
  expect(app!.post.mock.calls).toEqual([[RUN, { hours: 8, level: 'design', ...focus }]]);
  // The sheet waits for the conversation, and a second press starts no second run.
  expect((inDialog('Starting…') as HTMLButtonElement).disabled).toBe(true);
  await act(async () => answer({}));
  expect(dialog()).toBeNull();
  expect(app!.post).toHaveBeenCalledOnce();
  expect(app!.host.querySelector('.owner-message')).toBeNull();
  expect(app!.store.getState().drafts[roomView.stream]).toBe('a draft');
});

it.each([
  ['held', 'The room is held until its GUSTA is ready, so no run can start.'],
  ['working', BUSY],
  ['focus', NEED_FOCUS],
  ['same-focus', SAME_FOCUS],
  ['quota', 'No allowed account has quota left for a run now.'],
  ['failed', 'The words of the server.'],
])('keeps the sheet with its choices when the start is refused as %s', async (reason, shown) => {
  await open();
  await openSheet();
  await pick('4 h');
  await pick('Product');
  await type('speed');
  app!.post.mockRejectedValueOnce(new HttpError(409, { error: 'The words of the server.', reason }));
  await press(inDialog('Start'));
  expect(alert()).toBe(shown);
  expect(radios().map(({ checked }) => checked)).toEqual(['4 h', 'Product']);
  expect(dialog()!.querySelector('textarea')!.value).toBe('speed');
  expect((inDialog('Start') as HTMLButtonElement).disabled).toBe(false);
});

it('says that a run may have started when no answer comes', async () => {
  await open();
  await openSheet();
  app!.post.mockRejectedValueOnce(new Error('offline'));
  await press(inDialog('Start'));
  expect(alert()).toBe('No answer came. Yammy may have started.');
});

it('shows a sheet that was closed during the start again when the start is refused', async () => {
  await open();
  await openSheet();
  await pick('4 h');
  let refuse!: () => void;
  app!.post.mockImplementationOnce(() => new Promise((_resolve, reject) => {
    refuse = () => reject(new HttpError(409, { reason: 'quota' }));
  }));
  await press(inDialog('Start'));
  await press(inDialog('Cancel'));
  expect(dialog()).toBeNull();
  await press(button());
  expect(inDialog('Starting…')).toBeDefined();
  await press(inDialog('Cancel'));
  await act(async () => refuse());
  expect(alert()).toBe('No allowed account has quota left for a run now.');
  expect(radios()[0]!.checked).toBe('4 h');
  await press(inDialog('Cancel'));
  expect(app!.store.getState().yammy).toEqual({});
});

it('keeps a refused run for its room while another one is shown', async () => {
  const other = { id: 'other', name: 'Other project', stream: 'room:other' };
  await open({ rooms: [roomView, other].map(({ id, name }) => ({ id, name, state: 'idle', status: '' })) });
  await openSheet();
  await type('speed');
  let refuse!: () => void;
  app!.post.mockImplementationOnce(() => new Promise((_resolve, reject) => {
    refuse = () => reject(new HttpError(409, { reason: 'quota' }));
  }));
  await press(inDialog('Start'));
  await app!.open(other);
  await act(async () => refuse());
  expect(dialog()).toBeNull();
  await app!.open();
  expect(alert()).toBe('No allowed account has quota left for a run now.');
  expect(dialog()!.querySelector('textarea')!.value).toBe('speed');
});

it.each([
  ['the reply fails', () => reply(undefined, 'No tool is signed in.'), 'No tool is signed in.'],
  ['the reply is unreadable', () => reply({ levels: null }), 'Could not open the settings.'],
])('shows the reason and no Start when %s', async (_name, answer, reason) => {
  await open();
  await press(button());
  await answer();
  expect(alert()).toBe(reason);
  expect(buttons()).toEqual(['Close']);
  await press(inDialog('Close'));
  expect(dialog()).toBeNull();
});

it('shows the reason when the request cannot be posted or no reply arrives', async () => {
  await open();
  app!.post.mockRejectedValueOnce(new Error('offline'));
  await press(button());
  expect(alert()).toBe('Could not open the settings.');
  expect(buttons()).toEqual(['Close']);
  await press(inDialog('Close'));

  vi.useFakeTimers();
  await press(button());
  expect(alert()).toBeUndefined();
  await act(async () => { vi.advanceTimersByTime(SETUP_WAIT_MS); });
  expect(alert()).toBe('Could not open the settings.');
  expect(buttons()).toEqual(['Close']);
});

it('is not dimmed by a turn of the shown conversation', async () => {
  await open();
  await app!.frame({ type: 'ready', waiting: true });
  await app!.frame({ type: 'start', text: 'work' });
  expect(button().getAttribute('aria-disabled')).toBeNull();
  await openSheet();
  await press(inDialog('Start'));
  expect(app!.post).toHaveBeenLastCalledWith(RUN, { hours: 2, level: 'quality' });
});

it('requires a focus once one run works in the room, and hides the inputs once two work', async () => {
  const first = { conversation: 'first', deadline: '2030-01-01T00:00:00.000Z', step: 'looking', focus: 'speed' };
  const second = { conversation: 'second', deadline: '2030-01-01T02:00:00.000Z', step: 'sketching', focus: 'theme' };
  const rooms = [{ id: 'sample', name: 'Sample project', state: 'idle', status: '', yammy: null as unknown, yammyRuns: [] as unknown[] }];
  await open({ rooms });
  await openSheet();
  rooms[0]!.yammy = first;
  rooms[0]!.yammyRuns = [first];
  await app!.emit({ stream: 'lobby', kind: 'rooms', data: null });
  expect(dialog()!.querySelector('h3')?.textContent).toBe('Start another');
  expect(dialog()!.querySelector('label:has(textarea)')!.textContent).toContain('What to look at (required)');
  expect((inDialog('Start') as HTMLButtonElement).disabled).toBe(true);
  await type('  ');
  expect((inDialog('Start') as HTMLButtonElement).disabled).toBe(true);
  await type('accessibility');
  expect((inDialog('Start') as HTMLButtonElement).disabled).toBe(false);

  rooms[0]!.yammy = second;
  rooms[0]!.yammyRuns = [first, second];
  await app!.emit({ stream: 'lobby', kind: 'rooms', data: null });
  expect(dialog()!.querySelector('form')).toBeNull();
  expect(dialog()!.querySelectorAll('.yammy-runs button')).toHaveLength(2);
  expect(dialog()!.textContent).toContain(BUSY);
  expect(buttons().at(-1)).toBe('Close');
});

it('shows the working count with a chevron, lists the run with its step and time left, and refreshes every minute', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
  const run = { conversation: 'run-1', deadline: '2030-01-01T01:12:30.000Z', step: 'sketching', focus: '로그인 화면' };
  await open({
    language: 'ko',
    rooms: [{ id: 'sample', name: 'Sample project', state: 'idle', status: '', yammy: run, yammyRuns: [run] }],
  });
  expect(button().textContent).toBe('Yammy 1개 작업 중');
  expect(button().querySelector('.chevron')?.getAttribute('data-direction')).toBe('right');
  expect(button().getAttribute('aria-disabled')).toBeNull();

  // Rows stand before setup replies, and also after it fails.
  await press(button());
  expect(dialog()!.textContent).not.toContain('정한 시간 동안 스스로 개선');
  const row = () => dialog()!.querySelector<HTMLButtonElement>('.yammy-runs button')!;
  expect(row().querySelector('.yammy-run-focus')!.textContent).toBe('로그인 화면');
  expect(row().querySelector('.menu-reason')!.textContent).toBe('스케치 중 · 1시간 12분 남음');
  expect(row().querySelector('.chevron')?.getAttribute('data-direction')).toBe('right');
  expect(dialog()!.querySelector('h3')!.textContent).toBe('하나 더 시작');

  await reply(undefined, 'No tool is signed in.');
  expect(row().querySelector('.yammy-run-focus')!.textContent).toBe('로그인 화면');
  expect(alert()).toBe('No tool is signed in.');

  await act(async () => { vi.advanceTimersByTime(60_000); });
  expect(row().querySelector('.menu-reason')!.textContent).toBe('스케치 중 · 1시간 11분 남음');
  await press(inDialog('닫기'));

  await openSheet();
  expect(dialog()!.querySelector('label:has(textarea)')!.textContent).toContain('살펴볼 것(필수)');
  expect((inDialog('시작') as HTMLButtonElement).disabled).toBe(true);
});

it('falls back to the conversation title or No focus, and omits unknown step and passed deadline', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-01-01T02:00:00.000Z'));
  const runA = '11111111-1111-4111-8111-111111111111';
  const runB = '22222222-2222-4222-8222-222222222222';
  const talk = '33333333-3333-4333-8333-333333333333';
  const runs = [
    { conversation: runA, deadline: '2030-01-01T01:00:00.000Z', step: 'future-step', focus: null },
    { conversation: runB, deadline: 'not-a-date', step: 'planning', focus: '' },
  ];
  await open({
    rooms: [{ id: 'sample', name: 'Sample project', state: 'idle', status: '', yammy: runs[1], yammyRuns: runs }],
    answers: {
      '/api/lobby/conversations?open=1': { conversations: [], last: null },
      '/api/rooms/sample/conversations?open=1': {
        conversations: [
          { id: talk, title: 'Main', state: 'idle', status: '', open: true, at: '2030-01-01T00:00:00.000Z', result: null },
          { id: runA, title: 'Untitled work', state: 'working', status: '', open: true, at: '2030-01-01T00:01:00.000Z', result: null, mark: 'yammy' },
        ],
        last: talk,
      },
      [`/api/rooms/sample/conversations/${talk}`]: {
        conversation: { id: talk, title: 'Main', state: 'idle', status: '', open: true, at: '2030-01-01T00:00:00.000Z', result: null },
        turns: [], next: null, at: 0, standing: [], frames: [],
      },
      [`/api/rooms/sample/conversations/${runA}`]: {
        conversation: { id: runA, title: 'Untitled work', state: 'working', status: '', open: true, at: '2030-01-01T00:01:00.000Z', result: null, mark: 'yammy' },
        turns: [], next: null, at: 0, standing: [], frames: [],
      },
    },
  });
  expect(button().textContent).toBe('Yammy: 2 working');
  await press(button());
  const rows = [...dialog()!.querySelectorAll<HTMLButtonElement>('.yammy-runs button')];
  expect(rows).toHaveLength(2);
  expect(rows[0]!.querySelector('.yammy-run-focus')!.textContent).toBe('Untitled work');
  expect(rows[0]!.querySelector('.menu-reason')).toBeNull();
  expect(rows[1]!.querySelector('.yammy-run-focus')!.textContent).toBe('No focus');
  expect(rows[1]!.querySelector('.menu-reason')!.textContent).toBe('Planning');

  await press(rows[0]!);
  expect(dialog()).toBeNull();
  expect(app!.store.getState().places[roomView.stream]!.shown).toBe(runA);
});

it('keeps the form and rows steady while starting even when the new run appears in the room', async () => {
  const first = { conversation: 'first', deadline: '2030-01-01T01:00:00.000Z', step: 'looking', focus: 'speed' };
  const second = { conversation: 'second', deadline: '2030-01-01T02:00:00.000Z', step: 'looking', focus: 'theme' };
  const rooms = [{ id: 'sample', name: 'Sample project', state: 'idle', status: '', yammy: first, yammyRuns: [first] }];
  await open({ rooms });
  await openSheet();
  await type('theme');
  let answer!: (page: unknown) => void;
  app!.post.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  await press(inDialog('Start'));

  rooms[0]!.yammy = second;
  rooms[0]!.yammyRuns = [first, second];
  await app!.emit({ stream: 'lobby', kind: 'rooms', data: null });
  expect(button().textContent).toBe('Yammy: 2 working');
  expect(dialog()!.querySelectorAll('.yammy-runs button')).toHaveLength(1);
  expect((inDialog('Starting…') as HTMLButtonElement).disabled).toBe(true);

  await act(async () => answer({}));
  expect(dialog()).toBeNull();
});

it('opens the sheet on dev and in a held room while a run works, leads to the run, and blocks starting with the reason', async () => {
  const runId = '44444444-4444-4444-8444-444444444444';
  const talkId = '55555555-5555-4555-8555-555555555555';
  const run = { conversation: runId, deadline: '2030-01-01T01:00:00.000Z', step: 'planning', focus: 'speed' };
  await open({
    rooms: [{ id: 'sample', name: 'Sample project', state: 'idle', status: '', yammy: run, yammyRuns: [run] }],
    answers: {
      '/api/session': { paired: true, language: 'en', instance: 'dev' },
      '/api/lobby/conversations?open=1': { conversations: [], last: null },
      '/api/rooms/sample/conversations?open=1': {
        conversations: [
          { id: talkId, title: 'Main', state: 'idle', status: '', open: true, at: '2030-01-01T00:00:00.000Z', result: null },
          { id: runId, title: 'Speed', state: 'working', status: '', open: true, at: '2030-01-01T00:01:00.000Z', result: null, mark: 'yammy' },
        ],
        last: talkId,
      },
      [`/api/rooms/sample/conversations/${talkId}`]: {
        conversation: { id: talkId, title: 'Main', state: 'idle', status: '', open: true, at: '2030-01-01T00:00:00.000Z', result: null },
        turns: [], next: null, at: 0, standing: [], frames: [],
      },
      [`/api/rooms/sample/conversations/${runId}`]: {
        conversation: { id: runId, title: 'Speed', state: 'working', status: '', open: true, at: '2030-01-01T00:01:00.000Z', result: null, mark: 'yammy' },
        turns: [], next: null, at: 0, standing: [], frames: [],
      },
    },
  });
  expect(button().getAttribute('aria-disabled')).toBeNull();
  await press(button());
  expect(app!.post).not.toHaveBeenCalled();
  expect(dialog()!.querySelector('form')).toBeNull();
  expect(dialog()!.textContent).toContain('Dev:');
  await press(dialog()!.querySelector<HTMLButtonElement>('.yammy-runs button')!);
  expect(dialog()).toBeNull();
  expect(app!.store.getState().places[roomView.stream]!.shown).toBe(runId);
  await app!.unmount();
  app = undefined;

  // Held room: opens the sheet, rows lead on, and Start stays disabled with the held reason.
  await open({
    rooms: [{
      id: 'sample', name: 'Sample project', state: 'idle', status: '',
      kit: { state: 'missing', installed: null, server: '1.0.0' }, yammy: run, yammyRuns: [run],
    }],
  });
  expect(button().getAttribute('aria-disabled')).toBeNull();
  await openSheet();
  await type('another focus');
  expect(dialog()!.textContent).toContain('GUSTA is not installed in this project.');
  expect((inDialog('Start') as HTMLButtonElement).disabled).toBe(true);
});

it('starts none on the dev instance', async () => {
  await open({ answers: { '/api/session': { paired: true, language: 'en', instance: 'dev' } } });
  expect(button().getAttribute('aria-disabled')).toBe('true');
  expect(description()).toContain('Dev:');
  await press(button());
  expect(dialog()).toBeNull();
  expect(app!.post).not.toHaveBeenCalled();
});

it('disables Start offline and closes with the room', async () => {
  await open();
  await openSheet();
  await app!.connect('lost');
  expect((inDialog('Start') as HTMLButtonElement).disabled).toBe(true);
  await app!.open(null);
  expect(dialog()).toBeNull();
  expect(app!.store.getState().yammy).toEqual({});
});

it('uses the Korean names of the agents sheet', async () => {
  await open({ language: 'ko' });
  await openSheet();
  expect(radios()).toEqual([
    { legend: '시간', options: ['1시간', '2시간', '4시간', '8시간'], checked: '2시간' },
    { legend: 'Yammy 범위', options: ['성능', '품질', '디자인', '사용 흐름', '기획'], checked: '품질' },
  ]);
});

it('builds the choices, remaining time, and what the route takes', () => {
  expect(YAMMY_HOURS).toEqual([1, 2, 4, 8]);
  expect([savedHours({ yammyHours: '0.5' }), savedHours({}), savedHours(null)]).toEqual([0.5, 1, 1]);
  expect(hourChoices(2)).toEqual([1, 2, 4, 8]);
  expect(hourChoices(0.5)).toEqual([0.5, 1, 2, 4, 8]);
  expect(startBody({ hours: 2, level: 'ux', text: ' \n ' })).toEqual({ hours: 2, level: 'ux' });
  const base = Date.parse('2030-01-01T00:00:00.000Z');
  expect(timeLeft('ko', '2030-01-01T01:12:59.000Z', base)).toBe('1시간 12분 남음');
  expect(timeLeft('en', '2030-01-01T01:12:59.000Z', base)).toBe('1h 12m left');
  expect(timeLeft('ko', '2030-01-01T01:00:00.000Z', base)).toBe('1시간 남음');
  expect(timeLeft('en', '2030-01-01T00:45:30.000Z', base)).toBe('45m left');
  expect(timeLeft('ko', '2030-01-01T00:00:45.000Z', base)).toBe('1분 미만 남음');
  expect(timeLeft('en', '2030-01-01T00:00:01.000Z', base)).toBe('Less than 1m left');
  expect(timeLeft('ko', '2030-01-01T00:00:00.000Z', base)).toBeUndefined();
  expect(timeLeft('en', '2029-12-31T23:59:00.000Z', base)).toBeUndefined();
  expect(timeLeft('ko', 'bad', base)).toBeUndefined();
});

it('takes a focus as long as a message may be', async () => {
  await open();
  await openSheet();
  const field = dialog()!.querySelector('textarea')!;
  expect(field.maxLength).toBe(MESSAGE_LENGTH);
  await type('a'.repeat(MESSAGE_LENGTH + 1));
  expect(field.value).toHaveLength(MESSAGE_LENGTH);
});
