import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { InboxEntry, InboxKind } from '../../api/inbox';
import { HttpError } from '../../api/transport';
import { mount, roomView } from '../../test/harness';

const PATH = '/api/rooms/sample/inbox';
const PAGE = 4;
const entry = (id: string, kind: InboxKind, text: string, date = '261220'): InboxEntry =>
  ({ id, kind, refs: ['T001'], date, text });
/** Newest first, as the server answers. */
const ENTRIES = [
  entry('a1', 'waiting', 'Which way to connect payments?', '261224'),
  entry('a2', 'decided', 'Sessions end after 30 minutes', '261223'),
  entry('a3', 'parked', 'The delete script needs the owner', '261222'),
  entry('a4', 'suggest', 'Add the progress view to the guide', '261221'),
  entry('a5', 'decided', 'An empty list shows one line'),
  entry('a6', 'decided', 'A long decision. '.repeat(40)),
];

let app: Awaited<ReturnType<typeof mount>> | undefined;
let server: InboxEntry[];
/** What a read is refused with. */
let broken: string | undefined;
/** The list is taller than its box, so that only a scroll asks for more. */
let tall: boolean;

beforeEach(() => {
  server = [...ENTRIES];
  broken = undefined;
  tall = false;
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => tall ? 1000 : 0);
});
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.restoreAllMocks();
});

function answer(path: string) {
  const url = new URL(path, 'http://hyper');
  if (broken) throw new HttpError(424, { error: broken, reason: 'failed' });
  const kind = url.searchParams.get('kind');
  const rows = server.filter((row) => !kind || row.kind === kind);
  const before = url.searchParams.get('before');
  const start = before ? rows.findIndex(({ id }) => id === before) + 1 : 0;
  const entries = rows.slice(start, start + PAGE);
  const count = (name: string) => server.filter((row) => row.kind === name).length;
  return {
    counts: { waiting: count('waiting'), parked: count('parked'), decided: count('decided'), suggest: count('suggest') },
    entries, next: start + PAGE < rows.length ? entries.at(-1)!.id : null,
  };
}

async function start(options: Parameters<typeof mount>[0] = {}) {
  app = await mount(options);
  const other = app.get.getMockImplementation()!;
  app.get.mockImplementation(async (path: string) => path.startsWith(PATH) ? answer(path) : other(path));
  app.post.mockImplementation(async (path: string) => {
    if (path.startsWith(`${PATH}/`)) server = server.filter(({ id }) => `${PATH}/${id}` !== path);
    return { already: false };
  });
  await app.open();
  return app;
}

const menuButton = () => app!.host.querySelector<HTMLButtonElement>('.conversation-heading button[aria-label^="Room menu"]')!;
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
const press = (target: HTMLElement) => act(async () => target.click());
const button = (name: string, within: Element = dialog()) =>
  [...within.querySelectorAll('button')].find((element) => element.textContent === name)!;
const inboxRow = () => [...dialog().querySelectorAll<HTMLButtonElement>('.menu-row')]
  .find((row) => row.querySelector('.menu-name')!.textContent === 'Inbox')!;
async function openInbox() {
  await press(menuButton());
  await press(inboxRow());
}
const rows = () => [...dialog().querySelectorAll<HTMLElement>('.inbox-row')];
const texts = () => rows().map((row) => row.querySelector('.inbox-text')!.textContent);
const rowOf = (text: string) => rows().find((row) => row.querySelector('.inbox-text')!.textContent === text)!;
const filters = () => [...dialog().querySelectorAll('[role="group"] button')].map((element) => element.textContent);
const scroll = () => act(async () => {
  dialog().querySelector('.inbox-list')!.dispatchEvent(new Event('scroll', { bubbles: true }));
});
const posted = () => app!.post.mock.calls.map(([path]) => path);
const reads = () => app!.get.mock.calls.map(([path]) => path).filter((path) => path.startsWith(PATH));
const composer = () => app!.host.querySelector<HTMLTextAreaElement>('.composer textarea')!;
const [WAITING, DECIDED, PARKED, SUGGESTED, SECOND, LONG] = ENTRIES.map(({ text }) => text);

it('filters by kind with the counts and shows the newest first', async () => {
  tall = true;
  await start();
  await openInbox();
  expect(filters()).toEqual(['All 6', 'Waiting 1', 'Parked 1', 'Decided 3', 'Suggested 1']);
  expect(button('All 6').getAttribute('aria-pressed')).toBe('true');
  expect(texts()).toEqual([WAITING, DECIDED, PARKED, SUGGESTED]);
  expect(rows()[0].querySelector('.inbox-meta')!.textContent).toMatch(/^WaitingT001 · \S/);
  await press(button('Decided 3'));
  expect(button('Decided 3').getAttribute('aria-pressed')).toBe('true');
  expect(texts()).toEqual([DECIDED, SECOND, LONG]);
  expect(reads().at(-1)).toBe(`${PATH}?kind=decided`);
});

it('loads more while the owner scrolls and opens a long text whole at a press', async () => {
  tall = true;
  await start();
  await openInbox();
  expect(texts()).toHaveLength(PAGE);
  await scroll();
  expect(texts()).toHaveLength(PAGE);
  tall = false;
  await scroll();
  expect(texts()).toEqual(ENTRIES.map(({ text }) => text));
  expect(reads().at(-1)).toBe(`${PATH}?before=a4`);

  const text = rowOf(LONG).querySelector<HTMLButtonElement>('.inbox-text')!;
  expect(text.getAttribute('aria-expanded')).toBe('false');
  expect(text.firstElementChild!.className).toBe('line-clamp-3');
  await press(text);
  expect(text.getAttribute('aria-expanded')).toBe('true');
  expect(text.firstElementChild!.className).not.toContain('line-clamp');
});

it('fills a list that the first page does not fill', async () => {
  await start();
  await openInbox();
  expect(texts()).toHaveLength(ENTRIES.length);
});

it('takes a confirmed row out at once, takes it back, and sends what stays when the sheet closes', async () => {
  await start();
  await openInbox();
  await press(button('Confirm', rowOf(DECIDED)));
  await press(button('Confirm', rowOf(PARKED)));
  await press(button('Confirm', rowOf(SUGGESTED)));
  expect(texts()).toEqual([WAITING, SECOND, LONG]);
  expect(filters()).toEqual(['All 3', 'Waiting 1', 'Parked 0', 'Decided 2', 'Suggested 0']);
  expect(dialog().textContent).toContain('3 confirmed. Saved when the inbox closes.');
  expect(document.activeElement).not.toBe(document.body);

  await press(button('Take back'));
  expect(texts()).toContain(SUGGESTED);
  expect(filters()).toContain('Suggested 1');
  expect(posted()).toEqual([]);

  await press(button('Close'));
  expect(posted()).toEqual([`${PATH}/a2`, `${PATH}/a3`]);
  expect(server.map(({ id }) => id)).toEqual(['a1', 'a4', 'a5', 'a6']);
  await openInbox();
  expect(texts()).toEqual([WAITING, SUGGESTED, SECOND, LONG]);
  expect(dialog().textContent).not.toContain('confirmed.');
});

it('sends the confirmations when the room is left with the sheet open', async () => {
  await start();
  await openInbox();
  await press(button('Confirm', rowOf(DECIDED)));
  await act(async () => app!.store.navigate(null));
  expect(posted()).toEqual([`${PATH}/a2`]);
});

it('reads again only after the confirmations were answered', async () => {
  await start();
  let taken!: () => void;
  app!.post.mockImplementation((path: string) => new Promise((resolve) => {
    taken = () => {
      server = server.filter(({ id }) => `${PATH}/${id}` !== path);
      resolve({ already: false });
    };
  }));
  await openInbox();
  await press(button('Confirm', rowOf(DECIDED)));
  await press(button('Close'));
  const before = reads().length;
  await openInbox();
  expect(reads()).toHaveLength(before);
  expect(texts()).toEqual([]);
  await act(async () => taken());
  expect(texts()).not.toContain(DECIDED);
  expect(texts()).toContain(SECOND);
});

it('shows a confirmation that was refused with its reason, and the entry again', async () => {
  await start();
  app!.post.mockImplementation(async () => { throw new HttpError(424, { error: 'The record is locked.' }); });
  await openInbox();
  await press(button('Confirm', rowOf(DECIDED)));
  await press(button('Close'));
  await openInbox();
  expect(texts()).toContain(DECIDED);
  expect(dialog().querySelector('[role="alert"]')!.textContent)
    .toBe('A confirmation may not have been saved. The record is locked.');
  await press(button('Confirm', rowOf(DECIDED)));
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
});

it('keeps telling a refused confirmation until that entry is saved', async () => {
  await start();
  const accept = app!.post.getMockImplementation()!;
  const told = (within: Element) => within.querySelector('[role="alert"]')?.textContent;
  const banner = () => app!.host.querySelector('.inbox-unsaved');
  const LOCKED = 'A confirmation may not have been saved. The record is locked.';
  const BUSY = 'A confirmation may not have been saved. The record is busy.';
  app!.post.mockImplementation(async (path: string) => {
    throw new HttpError(424, { error: path.endsWith('/a2') ? 'The record is locked.' : 'The record is busy.' });
  });
  await openInbox();
  await press(button('Confirm', rowOf(DECIDED)));
  await press(button('Confirm', rowOf(PARKED)));
  await press(button('Close'));
  expect(told(banner()!)).toBe(`Sample project: ${LOCKED} The record is busy.`);
  app!.post.mockImplementation(accept);

  // Confirmed again and taken back: nothing was sent, so both are still told.
  await openInbox();
  await press(button('Confirm', rowOf(DECIDED)));
  expect(told(dialog())).toBe(BUSY);
  await press(button('Take back'));
  expect(told(dialog())).toBe(`${LOCKED} The record is busy.`);
  await press(button('Close'));
  expect(posted()).toHaveLength(2);
  expect(told(banner()!)).toBe(`Sample project: ${LOCKED} The record is busy.`);

  // Another entry that is saved changes nothing for them.
  await openInbox();
  await press(button('Confirm', rowOf(SUGGESTED)));
  await press(button('Close'));
  expect(told(banner()!)).toBe(`Sample project: ${LOCKED} The record is busy.`);

  // One of the two is saved, then the other.
  await openInbox();
  await press(button('Confirm', rowOf(DECIDED)));
  await press(button('Close'));
  expect(told(banner()!)).toBe(`Sample project: ${BUSY}`);
  await openInbox();
  await press(button('Confirm', rowOf(PARKED)));
  await press(button('Close'));
  expect(banner()).toBeNull();
});

it('tells a refused confirmation after the sheet closed and leads back to its entry', async () => {
  await start();
  app!.post.mockImplementation(async () => { throw new HttpError(424, { error: 'The record is locked.' }); });
  await openInbox();
  await press(button('Confirm', rowOf(DECIDED)));
  await press(button('Close'));
  expect(dialog()).toBeNull();
  expect(app!.host.querySelector('.inbox-unsaved [role="alert"]')!.textContent)
    .toBe('Sample project: A confirmation may not have been saved. The record is locked.');
  await app!.click('Open Inbox');
  expect(texts()).toContain(DECIDED);

  app!.post.mockImplementation(async () => ({ already: false }));
  await press(button('Confirm', rowOf(DECIDED)));
  await press(button('Close'));
  expect(posted()).toEqual([`${PATH}/a2`, `${PATH}/a2`]);
  expect(app!.host.querySelector('.inbox-unsaved')).toBeNull();
  // The request for the sheet was used up.
  expect(dialog()).toBeNull();
});

it('tells a confirmation that got no answer on the home screen, opens the inbox of its room, and can be closed', async () => {
  await start();
  app!.post.mockImplementation(async () => { throw new TypeError('offline'); });
  await openInbox();
  await press(button('Confirm', rowOf(DECIDED)));
  await act(async () => app!.store.navigate(null));
  expect(app!.host.querySelector('.inbox-unsaved [role="alert"]')!.textContent)
    .toBe('Sample project: A confirmation may not have been saved.');
  await app!.click('Open Inbox');
  expect(app!.store.getState().view?.id).toBe('sample');
  expect(texts()).toContain(DECIDED);
  await press(button('Close'));
  await press(button('Close', app!.host.querySelector('.inbox-unsaved')!));
  expect(app!.host.querySelector('.inbox-unsaved')).toBeNull();
});

it.each([
  ['Answer', WAITING],
  ['Change', DECIDED],
])('%s closes the sheet and puts the text into the input box without sending', async (name, text) => {
  await start();
  await app!.type('.composer textarea', 'About this:');
  await press([...app!.host.querySelectorAll<HTMLButtonElement>('.room-tabs button')].find((tab) => tab.textContent === 'Progress')!);
  await openInbox();
  await press(button(name, rowOf(text)));
  expect(dialog()).toBeNull();
  expect(composer().value).toBe(`About this:\n${text}`);
  expect(posted()).toEqual([]);
});

it('offers each row its own actions and none that settles several', async () => {
  await start();
  await openInbox();
  const actions = (text: string) => [...rowOf(text).querySelectorAll('.chat-actions button')].map((each) => each.textContent);
  expect(actions(WAITING)).toEqual(['Answer']);
  expect(actions(DECIDED)).toEqual(['Confirm', 'Change']);
  expect(actions(PARKED)).toEqual(['Confirm']);
  expect(actions(SUGGESTED)).toEqual(['Confirm']);
  // Outside the rows: the five kinds and Close.
  const others = [...dialog().querySelectorAll('button')].filter((each) => !each.closest('.inbox-row'));
  expect(others.map((each) => each.textContent)).toEqual([...filters(), 'Close']);
});

it('marks the menu button while an entry waits and counts it on the inbox row', async () => {
  await start();
  expect(menuButton().getAttribute('aria-label')).toBe('Room menu, an entry waits for your answer');
  expect(menuButton().querySelector('.menu-mark')).not.toBeNull();
  await press(menuButton());
  const row = inboxRow();
  expect(document.getElementById(row.getAttribute('aria-describedby')!)!.textContent).toBe('Waiting 1');
});

it('reads the waiting count again when the state of the room changes', async () => {
  server = server.filter(({ kind }) => kind !== 'waiting');
  const rooms = [{ id: 'sample', name: 'Sample project', state: 'idle', status: '' }];
  await start({ rooms });
  expect(menuButton().getAttribute('aria-label')).toBe('Room menu');
  server = [ENTRIES[0], ...server];
  rooms[0] = { ...rooms[0], state: 'question' };
  app!.get.mockClear();
  await app!.emit({ stream: roomView.stream, kind: 'rooms', data: {} });
  expect(reads()).toEqual([`${PATH}?kind=waiting`]);
  expect(menuButton().getAttribute('aria-label')).toBe('Room menu, an entry waits for your answer');
});

it('keeps what was shown when a read fails, says why and tries again', async () => {
  await start();
  await openInbox();
  await press(button('Decided 3'));
  await press(button('All 6'));
  broken = 'The inbox could not be read or changed: no record';
  await press(button('Decided 3'));
  expect(texts()).toEqual([DECIDED, SECOND, LONG]);
  expect(dialog().querySelector('[role="alert"]')!.textContent).toBe(broken);
  broken = undefined;
  server = server.filter(({ id }) => id !== 'a5');
  await press(button('Try again'));
  expect(texts()).toEqual([DECIDED, LONG]);
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
});

it('tries a failed next page again and keeps the first', async () => {
  tall = true;
  await start();
  await openInbox();
  broken = 'No answer';
  tall = false;
  await scroll();
  expect(texts()).toHaveLength(PAGE);
  const asked = reads().length;
  await scroll();
  expect(reads()).toHaveLength(asked);
  broken = undefined;
  await press(button('Try again'));
  expect(texts()).toHaveLength(ENTRIES.length);
});

it('has no inbox row and reads none in an external session', async () => {
  await start({ answers: { '/api/session':
    { plane: 'external', state: 'active', projects: 'all', lobby: true, minutes: 30, language: 'en' } } });
  await press(menuButton());
  expect(inboxRow()).toBeUndefined();
  expect(reads()).toEqual([]);
});
