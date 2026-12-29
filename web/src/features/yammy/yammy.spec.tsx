import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { HttpError } from '../../api/transport';
import { mount, roomView } from '../../test/harness';
import { MESSAGE_LENGTH } from '../setup/sheet';
import { hourChoices, savedHours, SETUP_WAIT_MS, textLimit, YAMMY_HOURS, yammyMessage } from './message';

const LEVELS = ['performance', 'quality', 'design', 'ux', 'product'];
const NAMES = ['Performance', 'Quality', 'Design', 'User flows', 'Product'];
const BUSY = 'The room is working. Start Yammy when it is done.';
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
  expect(button().textContent).toBe('Start Yammy');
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
  ['', '/gusta-yammy 8h level:design'],
  ['  the sign-in screen\nand its errors  ', '/gusta-yammy 8h level:design\nthe sign-in screen\nand its errors'],
])('sends one message with the choices and closes the sheet (text %j)', async (text, message) => {
  await open();
  app!.store.editDraft(roomView.stream, 'a draft');
  await openSheet();
  await pick('8 h');
  await pick('Design');
  await type(text);
  app!.post.mockClear();
  await press(inDialog('Start'));
  expect(app!.post.mock.calls).toEqual([[FRAME, { type: 'send', text: message }]]);
  expect(dialog()).toBeNull();
  expect(app!.store.getState().drafts[roomView.stream]).toBe('a draft');
});

const sending = () => [...app!.host.querySelectorAll('.owner-message')]
  .filter((message) => message.querySelector('.waiting-mark')).map((message) => message.textContent);

it.each([
  ['on a trusted device', {}],
  ['in an external session', { answers: { '/api/session':
    { plane: 'external', state: 'active', projects: 'all', lobby: false, minutes: 30, language: 'en' } } }],
])('closes the sheet and shows the message on its way before the server answers %s', async (name, options) => {
  await open(options);
  await press(button());
  if (!name.endsWith('session')) await reply();
  app!.post.mockImplementationOnce(() => new Promise(() => {}));
  await press(inDialog('Start'));
  expect(dialog()).toBeNull();
  expect(sending()).toEqual([expect.stringContaining('/gusta-yammy')]);
  // No second run is started beside the one on its way.
  expect(button().getAttribute('aria-disabled')).toBe('true');
});

it('opens the sheet again with the reason and the choices when the send is refused', async () => {
  await open();
  await openSheet();
  await pick('4 h');
  await pick('Product');
  await type('speed');
  app!.post.mockRejectedValueOnce(new HttpError(409, { state: 'idle', status: 'The engine is closing.' }));
  await press(inDialog('Start'));
  expect(alert()).toBe('The engine is closing.');
  expect(sending()).toEqual([]);
  expect(app!.store.getState().drafts[roomView.stream] ?? '').toBe('');
  expect(radios().map(({ checked }) => checked)).toEqual(['4 h', 'Product']);
  expect(dialog()!.querySelector('textarea')!.value).toBe('speed');
  expect(app!.store.getState().sendError).toBe(false);

  // Without an answer the message keeps its mark: the conversation from the server decides.
  app!.post.mockRejectedValueOnce(new Error('offline'));
  await press(inDialog('Start'));
  expect(dialog()).toBeNull();
  expect(sending()).toHaveLength(1);
  await app!.frame({ type: 'start', text: '/gusta-yammy 4h level:product\nspeed' });
  expect(sending()).toEqual([]);
});

it.each([
  ['while', false],
  ['before', true],
])('keeps a refused run for its room when it is refused %s another room opens its sheet', async (_when, refusedFirst) => {
  const other = { id: 'other', name: 'Other project', stream: 'room:other' };
  await open({ rooms: [roomView, other].map(({ id, name }) => ({ id, name, state: 'idle', status: '' })) });
  await openSheet();
  await pick('4 h');
  await pick('Product');
  await type('speed');
  let refuse!: () => void;
  app!.post.mockImplementationOnce(() => new Promise((_resolve, reject) => {
    refuse = () => reject(new HttpError(409, { state: 'idle', status: 'The engine is closing.' }));
  }));
  await press(inDialog('Start'));
  await app!.open(other);
  if (refusedFirst) await act(async () => refuse());
  expect(dialog()).toBeNull();

  await press(button());
  const request = frames().findLast((frame) => frame.type === 'setup')!.request!;
  await app!.frame({ type: 'setup', request, result: { levels: LEVELS, yammyLevel: 'quality', yammyHours: '2' } }, other.stream);
  await type('the other focus');
  if (!refusedFirst) await act(async () => refuse());
  // The other room's sheet keeps what the owner is typing and shows no foreign reason.
  expect(alert()).toBeUndefined();
  expect(radios().map(({ checked }) => checked)).toEqual(['2 h', 'Quality']);
  expect(dialog()!.querySelector('textarea')!.value).toBe('the other focus');

  await app!.open();
  expect(alert()).toBe('The engine is closing.');
  expect(radios().map(({ checked }) => checked)).toEqual(['4 h', 'Product']);
  expect(dialog()!.querySelector('textarea')!.value).toBe('speed');
  // The reason stands in the sheet only, and closing the sheet ends it.
  expect(app!.store.getState().messageErrors[roomView.stream]).toBe(false);
  await press(inDialog('Cancel'));
  expect(app!.store.getState().yammy).toEqual({});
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

it('is dimmed during a turn and sends nothing on a press', async () => {
  await open();
  // A server that keeps messages waiting still starts no run beside the working one.
  await app!.frame({ type: 'ready', waiting: true });
  await app!.frame({ type: 'start', text: 'work' });
  expect(button().getAttribute('aria-disabled')).toBe('true');
  expect(description()).toBe(BUSY);
  await press(button());
  expect(dialog()).toBeNull();
  expect(frames().filter(({ type }) => type === 'setup' || type === 'send')).toEqual([]);
});


it('replaces the line with the run band while a run works', async () => {
  await open();
  await app!.frame({ type: 'ready', waiting: true });
  await app!.frame({ type: 'run', state: 'working', status: { step: 'exploring' } });
  expect(app!.host.querySelector('.yammy-button')).toBeNull();
  expect(app!.host.querySelector('.run-band')).not.toBeNull();
});

it('cannot start from an open sheet once the room works', async () => {
  await open();
  await openSheet();
  await app!.frame({ type: 'start', text: 'work' });
  expect(dialog()!.textContent).toContain(BUSY);
  expect((inDialog('Start') as HTMLButtonElement).disabled).toBe(true);
  await act(async () => app!.store.startYammy(roomView, { hours: 1, level: 'quality', text: '' }));
  expect(frames().map(({ type }) => type)).toEqual(['setup']);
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

it('builds the message and its choices', () => {
  expect(YAMMY_HOURS).toEqual([1, 2, 4, 8]);
  expect([savedHours({ yammyHours: '0.5' }), savedHours({}), savedHours(null)]).toEqual([0.5, 1, 1]);
  expect(hourChoices(2)).toEqual([1, 2, 4, 8]);
  expect(hourChoices(0.5)).toEqual([0.5, 1, 2, 4, 8]);
  expect(yammyMessage({ hours: 2, level: 'ux', text: ' \n ' })).toBe('/gusta-yammy 2h level:ux');
  expect(yammyMessage({ hours: 2, level: 'ux', text: ' focus ' })).toBe('/gusta-yammy 2h level:ux\nfocus');
});

it('keeps the message within the limit a turn takes', async () => {
  const setup = { levels: LEVELS, level: 'ux', hours: 2 };
  const full = 'a'.repeat(textLimit(setup));
  const longest = yammyMessage({ hours: 8, level: 'performance', text: full });
  expect(longest).toHaveLength(MESSAGE_LENGTH);
  expect(longest.endsWith(full)).toBe(true);
  expect(yammyMessage({ hours: 1, level: 'ux', text: 'a'.repeat(MESSAGE_LENGTH + 1) })).toHaveLength(MESSAGE_LENGTH);

  await open();
  await openSheet();
  const field = dialog()!.querySelector('textarea')!;
  expect(field.maxLength).toBe(textLimit(setup));
  await type('a'.repeat(MESSAGE_LENGTH));
  expect(field.value).toHaveLength(textLimit(setup));
});
