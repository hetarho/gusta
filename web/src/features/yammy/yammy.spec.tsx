import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { HttpError } from '../../api/transport';
import { mount, roomView } from '../../test/harness';
import { MESSAGE_LENGTH } from '../setup/sheet';
import { hourChoices, savedHours, SETUP_WAIT_MS, startBody, timeLeft, YAMMY_HOURS } from './message';

const LEVELS = ['performance', 'quality', 'design', 'ux', 'product'];
const NAMES = ['Performance', 'Quality', 'Design', 'User flows', 'Product'];
const BUSY = 'A Yammy run already works in this room. Another can start once it ends.';
const RUN = '/api/rooms/sample/yammy';
const STOP = '/api/rooms/sample/yammy/stop';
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
  expect(description()).toBe('Makes proposals one after another for the hours you set');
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
  expect(dialog()!.querySelector('label:has(textarea)')!.textContent).toContain('What to look at (optional)');
  expect(dialog()!.textContent).not.toMatch(/required/i);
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

it('replaces the inputs with the run view when a run begins to work while the sheet is open', async () => {
  const run = {
    conversation: 'first', deadline: '2030-01-01T01:00:00.000Z', step: 'looking',
    proposals: [{ conversation: 'first', number: 1, title: 'Speed', state: 'working' }],
  };
  const rooms = [{ id: 'sample', name: 'Sample project', state: 'idle', status: '', yammy: null as unknown }];
  await open({ rooms });
  await openSheet();
  rooms[0]!.yammy = run;
  await app!.emit({ stream: 'lobby', kind: 'rooms', data: null });
  expect(dialog()!.querySelector('form')).toBeNull();
  expect(dialog()!.querySelectorAll('.yammy-runs button')).toHaveLength(1);
  expect(inDialog('Stop all')).toBeDefined();
});

it('lists the proposals of a working run in order with states, refreshes the time every minute, and stops all', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
  const run = {
    conversation: 'p4', deadline: '2030-01-01T00:48:30.000Z', step: 'sketching',
    proposals: [
      { conversation: 'p1', number: 1, title: '로그인 정리', state: 'waiting' },
      { conversation: 'p2', number: 2, title: '검색 속도', state: 'taken' },
      { conversation: 'p3', number: 3, title: '알림 문구', state: 'stopped' },
      { conversation: 'p4', number: 4, title: '설정 화면', state: 'working' },
    ],
  };
  await open({
    language: 'ko',
    rooms: [{ id: 'sample', name: 'Sample project', state: 'idle', status: '', yammy: run }],
  });
  expect(button().textContent).toBe('Yammy 작업 중');
  expect(button().querySelector('.chevron')?.getAttribute('data-direction')).toBe('right');
  expect(button().getAttribute('aria-disabled')).toBeNull();

  await press(button());
  expect(dialog()!.querySelector('form')).toBeNull();
  expect(dialog()!.querySelector('p')!.textContent).toBe('48분 남음 · 제안을 하나씩 차례로');
  const rows = [...dialog()!.querySelectorAll<HTMLButtonElement>('.yammy-runs button')];
  expect(rows.map((row) => [
    row.querySelector('.yammy-run-focus')!.textContent,
    row.querySelector('.menu-reason')!.textContent,
    Boolean(row.querySelector('.status-spinner')),
    row.querySelector('.chevron')?.getAttribute('data-direction'),
  ])).toEqual([
    ['1 · 로그인 정리', '확인을 기다림', false, 'right'],
    ['2 · 검색 속도', '넘겨받음', false, 'right'],
    ['3 · 알림 문구', '멈춤', false, 'right'],
    ['4 · 설정 화면', '스케치 중', true, 'right'],
  ]);
  const stopAll = inDialog('전체 멈춤') as HTMLButtonElement;
  expect(stopAll.querySelector('.icon')).toBeNull();

  await act(async () => { vi.advanceTimersByTime(60_000); });
  expect(dialog()!.querySelector('p')!.textContent).toBe('47분 남음 · 제안을 하나씩 차례로');

  // Stop all keeps the sheet open until the server answers, then closes it.
  let resolveStop!: (value: unknown) => void;
  app!.post.mockImplementationOnce(() => new Promise((resolve) => { resolveStop = resolve; }));
  await press(stopAll);
  expect(app!.post).toHaveBeenLastCalledWith(STOP, {});
  expect(dialog()).not.toBeNull();
  expect((inDialog('전체 멈춤') as HTMLButtonElement).disabled).toBe(true);
  await act(async () => resolveStop({}));
  expect(dialog()).toBeNull();
});

it('falls back to conversation title or looking, uses Working for an unknown step, and keeps the quiet line without a time', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-01-01T02:00:00.000Z'));
  const runA = '11111111-1111-4111-8111-111111111111';
  const runB = '22222222-2222-4222-8222-222222222222';
  const talk = '33333333-3333-4333-8333-333333333333';
  const rooms = [{ id: 'sample', name: 'Sample project', state: 'idle', status: '',
    yammy: {
      conversation: runA, deadline: '2030-01-01T01:00:00.000Z', step: 'future-step',
      proposals: [
        { conversation: runA, number: 1, title: null, state: 'working' },
        { conversation: runB, number: 2, title: '', state: 'waiting' },
      ],
    } }];
  await open({
    rooms,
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
  await press(button());
  expect(dialog()!.querySelector('p')!.textContent).toBe('proposals one after another');
  const rows = [...dialog()!.querySelectorAll<HTMLButtonElement>('.yammy-runs button')];
  expect(rows.map((row) => [row.querySelector('.yammy-run-focus')!.textContent, row.querySelector('.menu-reason')!.textContent])).toEqual([
    ['1 · Untitled work', 'Working'],
    ['2 · Looking for a proposal', 'Waits for you'],
  ]);

  await press(rows[0]!);
  expect(dialog()).toBeNull();
  expect(app!.store.getState().places[roomView.stream]!.shown).toBe(runA);
});

it('shows the preparing-next state in the button and sheet during step next, and lets Stop all work', async () => {
  const run = {
    conversation: 'p1', deadline: '2030-01-01T01:00:00.000Z', step: 'next',
    proposals: [{ conversation: 'p1', number: 1, title: 'First', state: 'waiting' }],
  };
  await open({
    language: 'ko',
    rooms: [{ id: 'sample', name: 'Sample project', state: 'idle', status: '', yammy: run }],
  });
  expect(button().textContent).toBe('Yammy · 다음 제안 준비 중');
  expect(button().querySelector('.chevron')?.getAttribute('data-direction')).toBe('right');
  await press(button());
  const nextLine = dialog()!.querySelector('.yammy-next')!;
  expect(nextLine.textContent).toBe('다음 제안을 준비하는 중');
  expect(nextLine.querySelector('.status-spinner')).not.toBeNull();
  await press(inDialog('전체 멈춤'));
  expect(app!.post).toHaveBeenLastCalledWith(STOP, {});
  expect(dialog()).toBeNull();
});

it('keeps the form steady while starting even when the new run appears in the room', async () => {
  const run = { conversation: 'first', deadline: '2030-01-01T01:00:00.000Z', step: 'looking' };
  const rooms = [{ id: 'sample', name: 'Sample project', state: 'idle', status: '', yammy: null as unknown }];
  await open({ rooms });
  await openSheet();
  let answer!: (page: unknown) => void;
  app!.post.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  await press(inDialog('Start'));

  rooms[0]!.yammy = run;
  await app!.emit({ stream: 'lobby', kind: 'rooms', data: null });
  expect(button().textContent).toBe('Yammy working');
  expect(dialog()!.querySelectorAll('.yammy-runs button')).toHaveLength(0);
  expect((inDialog('Starting…') as HTMLButtonElement).disabled).toBe(true);

  await act(async () => answer({}));
  expect(dialog()).toBeNull();
});

it('opens the sheet on dev and in a held room while a run works, leads to the proposal, disables Stop all on dev and offline, and allows it in a held room', async () => {
  const runId = '44444444-4444-4444-8444-444444444444';
  const talkId = '55555555-5555-4555-8555-555555555555';
  const run = {
    conversation: runId, deadline: '2030-01-01T01:00:00.000Z', step: 'planning',
    proposals: [{ conversation: runId, number: 1, title: 'Speed', state: 'working' }],
  };
  await open({
    rooms: [{ id: 'sample', name: 'Sample project', state: 'idle', status: '', yammy: run }],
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
  expect((inDialog('Stop all') as HTMLButtonElement).disabled).toBe(true);
  await press(dialog()!.querySelector<HTMLButtonElement>('.yammy-runs button')!);
  expect(dialog()).toBeNull();
  expect(app!.store.getState().places[roomView.stream]!.shown).toBe(runId);
  await app!.unmount();
  app = undefined;

  // Held room: opens the sheet, rows lead on, Stop all works online and is disabled offline.
  await open({
    rooms: [{
      id: 'sample', name: 'Sample project', state: 'idle', status: '',
      kit: { state: 'missing', installed: null, server: '1.0.0' }, yammy: run,
    }],
  });
  expect(button().getAttribute('aria-disabled')).toBeNull();
  await press(button());
  expect(dialog()!.querySelector('form')).toBeNull();
  expect(dialog()!.querySelectorAll('.yammy-runs button')).toHaveLength(1);
  expect((inDialog('Stop all') as HTMLButtonElement).disabled).toBe(false);
  await app!.connect('lost');
  expect((inDialog('Stop all') as HTMLButtonElement).disabled).toBe(true);
  await app!.connect('online');
  await press(inDialog('Stop all'));
  expect(app!.post).toHaveBeenLastCalledWith(STOP, {});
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
