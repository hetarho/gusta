import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { readInboxPage } from '../../api/inbox';
import { HttpError } from '../../api/transport';
import { createEngine } from '../../mock/engine';
import { createMockTransport } from '../../mock/transport';
import { tables } from '../../i18n/strings';
import { mount, roomView } from '../../test/harness';

const PATH = '/api/rooms/sample/inbox';

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
});

/** The room of the harness on the mock's inbox. `broken`: what the next requests of a method are refused with. */
async function start(options: Parameters<typeof mount>[0] = {}) {
  app = await mount(options);
  const mock = createMockTransport(createEngine('default'));
  const at = (path: string) => path.replace('/sample/', '/shop/');
  const broken: { get?: unknown; post?: unknown } = {};
  const [get, post] = [app.get.getMockImplementation()!, app.post.getMockImplementation()!];
  app.get.mockImplementation(async (path) => {
    if (!path.startsWith(PATH)) return get(path);
    if (broken.get) throw broken.get;
    return mock.get(at(path));
  });
  app.post.mockImplementation(async (path, body) => {
    if (!path.startsWith(PATH)) return post(path, body);
    if (broken.post) throw broken.post;
    return mock.post(at(path), body);
  });
  await app.open();
  /** What another session does to the same inbox. */
  const elsewhere = (path: string, body: unknown) => mock.post(at(`${PATH}/${path}`), body);
  return { broken, elsewhere };
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
const press = (target: HTMLElement) => act(async () => target.click());
const buttons = () => [...dialog().querySelectorAll('button')];
const button = (name: string) => buttons().find((element) => element.textContent === name)!;
const menuButton = () => app!.host.querySelector<HTMLButtonElement>('.conversation-heading button[aria-label^="Room menu"]')!;
async function openInbox() {
  await press(menuButton());
  await press([...dialog().querySelectorAll<HTMLButtonElement>('.menu-row')].find((row) => row.querySelector('.menu-name')!.textContent === 'Inbox')!);
}
const tabs = () => [...dialog().querySelectorAll<HTMLElement>('[role="tab"]')];
const tabTexts = () => tabs().map(({ textContent }) => textContent);
const chosen = () => tabs().find((tab) => tab.getAttribute('aria-selected') === 'true')?.textContent;
const choose = (name: string) => press(tabs().find((tab) => tab.textContent!.startsWith(name))!);
const entry = () => dialog().querySelector('.inbox-entry')?.textContent;
const does = () => [...dialog().querySelectorAll('.inbox-foot [id$="-does"] p')].map(({ textContent }) => textContent);
const place = () => dialog().querySelector('.inbox-foot [aria-live]')?.textContent;
const alertText = () => dialog().querySelector('[role="alert"]')?.textContent;
const posted = () => app!.post.mock.calls.filter(([path]) => path.startsWith(PATH)).map(([path, body]) => [path.slice(PATH.length + 1), body]);
const reads = () => app!.get.mock.calls.map(([path]) => path).filter((path) => path.startsWith(PATH));
const composer = () => app!.host.querySelector<HTMLTextAreaElement>('.composer textarea')!;

it('opens on the first level that holds an entry and shows one entry large', async () => {
  await start();
  await openInbox();
  expect(tabTexts()).toEqual(['Level 1 2', 'Level 2 3', 'Level 3 2', 'Level 4 64', 'Not graded yet 1']);
  expect(chosen()).toBe('Level 1 2');
  expect(dialog().textContent).toContain('you must judge');
  expect(entry()).toMatch(/^Level 1끝난 작업의 .*If approved 원격에 .*Detail지금은 .*T041 · Parked · /s);
  expect(does()).toEqual([
    'Approve: leaves a request to go on with the recommended option, for this entry alone',
    'Reject: leaves a request to settle this another way',
  ]);
  expect(button('Approve all')).toBeUndefined();

  // The next one waits for its command alone.
  await press(button('Next'));
  expect(place()).toBe('2 / 2');
  expect([button('Approve').disabled, button('Reject').disabled, button('Next').disabled]).toEqual([true, true, true]);
  expect(does()).toEqual(['This entry takes no answer: it leaves the inbox when its command ends.']);

  await choose('Not graded yet');
  expect(entry()).toContain('이전 형식으로 적힌 줄');
  expect(dialog().textContent).toContain('저장된 inbox 줄의 등급 매기기');
  expect(button('Approve all')).toBeUndefined();
  expect(posted()).toEqual([]);
});

it('opens on a lower level when the ones above are empty, and has no tab for ungraded lines without one', async () => {
  const { elsewhere } = await start();
  await elsewhere('10000001', { answer: 'approve' });
  await elsewhere('50000001', { answer: 'approve' });
  const read = app!.get.getMockImplementation()!;
  // The entry that waits for its command takes no answer, so it is left out here.
  app!.get.mockImplementation(async (path) => {
    const data = await read(path) as { counts: Record<string, number> };
    return path.startsWith(PATH) ? { ...data, counts: { ...data.counts, 1: 0 } } : data;
  });
  await openInbox();
  expect(chosen()).toBe('Level 2 3');
  expect(entry()).toContain('알림을 어디까지');
  expect(tabTexts()).toHaveLength(4);
});

it('answers an entry, shows the next and says what each answer does to a decided and a suggested one', async () => {
  await start();
  await openInbox();
  await choose('Level 2');
  expect(does()).toEqual([
    'Approve: keeps this decision, and the entry leaves the inbox',
    'Reject: leaves a request to change this decision, which is built already',
  ]);
  await press(button('Approve'));
  expect(posted()).toEqual([['20000001', { answer: 'approve' }]]);
  expect(entry()).toContain('검색 결과에');
  expect([place(), chosen()]).toEqual(['1 / 2', 'Level 2 2']);
  expect(does()).toEqual([
    'Approve: leaves a request to make a task of this suggestion',
    'Reject: drops this suggestion, and the entry leaves the inbox',
  ]);
  expect(dialog().textContent).not.toContain('Requests waiting');

  // At the end of the level the last one is shown, and then the empty line with what takes the answers back.
  await press(button('Next'));
  await press(button('Reject'));
  expect(entry()).toContain('검색 결과에');
  expect(dialog().textContent).toContain('Requests waiting for planning: 1');
  await press(button('Reject'));
  expect(entry()).toBeUndefined();
  expect(dialog().querySelector('.empty-line')!.textContent).toBe('Nothing here.');
  expect(chosen()).toBe('Level 2 0');

  // One press for each answer, newest first. The entry shows again in its place.
  await press(button('Take back the last answer'));
  expect(entry()).toContain('검색 결과에');
  await choose('Level 4');
  await press(button('Take back the last answer'));
  expect([entry()!.includes('빈 화면에'), place(), chosen()]).toEqual([true, '2 / 2', 'Level 2 2']);
  await press(button('Take back the last answer'));
  expect([entry()!.includes('알림을 어디까지'), place()]).toEqual([true, '1 / 3']);
  expect(button('Take back the last answer')).toBeUndefined();
});

it('approves a level after its counts and the yes, and takes it back', async () => {
  await start();
  await openInbox();
  await choose('Level 3');
  await press(button('Approve all'));
  expect(posted()).toEqual([['level/3', { dryRun: true }]]);
  expect(dialog().textContent).toContain('Kept as decided and leaving: 1. Becoming requests: 1. Taking no answer and staying: 0.');
  await press(button('Cancel'));
  expect(posted()).toHaveLength(1);
  await press(button('Approve all'));
  // The counts belong to their level.
  await choose('Level 2');
  expect(button('Yes, approve')).toBeUndefined();
  await choose('Level 3');
  await press(button('Approve all'));
  await press(button('Yes, approve'));
  expect(posted().at(-1)).toEqual(['level/3', { ids: ['30000001', '30000002'] }]);
  expect(chosen()).toBe('Level 3 0');
  await press(button('Take back approving all of Level 3'));
  expect([chosen(), place()]).toEqual(['Level 3 2', '1 / 2']);
  expect(dialog().textContent).not.toContain('Requests waiting');
});

it('tells what another session settled meanwhile, for one entry and for a level', async () => {
  const { elsewhere } = await start();
  await openInbox();
  await choose('Level 2');
  await elsewhere('20000001', { answer: 'approve' });
  await press(button('Reject'));
  expect(entry()).toContain('검색 결과에');
  expect(dialog().textContent).toContain('settled elsewhere, so your answer did nothing');
  expect(button('Take back the last answer')).toBeUndefined();

  await choose('Level 3');
  await press(button('Approve all'));
  await elsewhere('30000001', { answer: 'approve' });
  await press(button('Yes, approve'));
  expect(dialog().textContent).toContain('settled elsewhere: 1.');
});

it('moves without an answer and reads the next page when it is needed', async () => {
  await start();
  await openInbox();
  await choose('Level 4');
  expect(button('Previous').disabled).toBe(true);
  for (let step = 1; step < 30; step++) await press(button('Next'));
  expect(place()).toBe('30 / 64');
  const before = reads().length;
  await press(button('Next'));
  expect(reads().slice(before)).toEqual([`${PATH}?level=4&before=40000039`]);
  expect([place(), entry()!.includes('기록 31')]).toEqual(['31 / 64', true]);
  // The read after an answer goes as far as the entry that is shown.
  await press(button('Approve'));
  expect([place(), entry()!.includes('기록 32')]).toEqual(['31 / 63', true]);
  await press(button('Previous'));
  expect(place()).toBe('30 / 63');
});

it('shows the next entry after the last one of a page, and only at the end of the level the one before', async () => {
  await start();
  await openInbox();
  await choose('Level 4');
  for (let step = 1; step < 30; step++) await press(button('Next'));
  await press(button('Approve'));
  expect([place(), entry()!.includes('기록 31')]).toEqual(['30 / 63', true]);
  for (let step = 30; step < 63; step++) await press(button('Next'));
  expect(place()).toBe('63 / 63');
  await press(button('Approve'));
  expect([place(), entry()!.includes('기록 63')]).toEqual(['62 / 62', true]);
  // An entry of the third page comes back into view, though the level was read anew from another place.
  for (let step = 62; step > 1; step--) await press(button('Previous'));
  await choose('Level 3');
  await choose('Level 4');
  await press(button('Take back the last answer'));
  expect([place(), entry()!.includes('기록 64')]).toEqual(['63 / 63', true]);
});

it('leaves the entry and says why when an answer, an undo or a read is refused', async () => {
  const { broken } = await start();
  await openInbox();
  await choose('Level 2');
  broken.post = new HttpError(409, { error: 'The remote is away.', reason: 'remote' });
  await press(button('Approve'));
  expect(alertText()).toBe('The answer may not have been saved. The remote is away.');
  expect(entry()).toContain('알림을 어디까지');
  expect(button('Take back the last answer')).toBeUndefined();

  broken.post = undefined;
  await press(button('Approve'));
  expect(alertText()).toBeUndefined();
  broken.post = new HttpError(409, { error: 'The remote is away.', reason: 'remote' });
  await press(button('Take back the last answer'));
  expect(alertText()).toBe('The answer could not be taken back. The remote is away.');
  // One that a planning took is never taken back, so its button goes.
  broken.post = new HttpError(409, { error: 'A planning took it.', reason: 'taken' });
  await press(button('Take back the last answer'));
  expect(alertText()).toContain('A planning took it.');
  expect(button('Take back the last answer')).toBeUndefined();
  await press(button('Dismiss notice'));
  expect(alertText()).toBeUndefined();

  broken.get = new HttpError(424, { error: 'No record', reason: 'failed' });
  await choose('Level 3');
  expect([alertText(), entry()]).toEqual(['No record', undefined]);
  await choose('Level 2');
  expect(entry()).toContain('검색 결과에');
  broken.get = undefined;
  await press(button('Try again'));
  expect(alertText()).toBeUndefined();
});

it('leaves the tab without a level with its last entry, and takes that answer back', async () => {
  await start();
  await openInbox();
  await choose('Not graded yet');
  await press(button('Approve'));
  expect(tabTexts()).toEqual(['Level 1 2', 'Level 2 3', 'Level 3 2', 'Level 4 64']);
  expect([chosen(), place()]).toEqual(['Level 1 2', '1 / 2']);
  expect(dialog().textContent).not.toContain('저장된 inbox 줄의 등급 매기기');
  await press(button('Take back the last answer'));
  expect([chosen(), place()]).toEqual(['Not graded yet 1', '1 / 1']);
  expect(entry()).toContain('이전 형식으로 적힌 줄');
});

it('stays on the level the owner went to while the last entry without a level was answered', async () => {
  await start();
  await openInbox();
  await choose('Not graded yet');
  const send = app!.post.getMockImplementation()!;
  let go!: () => void;
  app!.post.mockImplementation((path, body) => new Promise((resolve) => { go = () => resolve(send(path, body)); }));
  await press(button('Approve'));
  await choose('Level 3');
  await act(async () => go());
  expect([chosen(), tabs().length]).toEqual(['Level 3 2', 4]);
});

it('keeps the refused read of the open level when the one of another level is refused later', async () => {
  await start();
  await openInbox();
  const read = app!.get.getMockImplementation()!;
  const refuse: Record<string, () => void> = {};
  app!.get.mockImplementation((path) => new Promise((_resolve, reject) => {
    refuse[path.slice(-1)] = () => reject(new HttpError(424, { error: `No level ${path.slice(-1)}`, reason: 'failed' }));
  }));
  await choose('Level 2');
  await choose('Level 3');
  await act(async () => refuse[3]!());
  await act(async () => refuse[2]!());
  expect([chosen(), alertText()]).toEqual(['Level 3 2', 'No level 3']);
  app!.get.mockImplementation(read);
  await press(button('Try again'));
  expect([alertText(), place()]).toEqual([undefined, '1 / 2']);
});

it('sends one answer for two presses and dims the answers without a connection', async () => {
  await start();
  await openInbox();
  await choose('Level 2');
  const send = app!.post.getMockImplementation()!;
  let go!: () => void;
  app!.post.mockImplementation((path, body) => new Promise((resolve) => { go = () => resolve(send(path, body)); }));
  const approve = button('Approve');
  await press(approve);
  await press(approve);
  expect(approve.getAttribute('aria-busy')).toBe('true');
  expect(button('Reject').disabled).toBe(true);
  await act(async () => go());
  expect(posted()).toHaveLength(1);

  await app!.connect('lost');
  for (const name of ['Approve', 'Reject', 'Approve all', 'Take back the last answer']) expect(button(name).disabled, name).toBe(true);
  const reason = button('Approve').getAttribute('aria-describedby')!.split(' ')[0]!;
  expect(document.getElementById(reason)!.getAttribute('role')).toBe('status');
});

it('puts an entry and the start of planning into the input box and sends nothing', async () => {
  await start();
  await app!.type('.composer textarea', 'About this:');
  await openInbox();
  await choose('Level 2');
  await press(button('Detail in Chat'));
  expect(dialog()).toBeNull();
  expect(composer().value).toBe('About this:\nInbox 20000001 · Level 2\n알림을 어디까지 보일지 정했습니다.\n완료와 질문만 보입니다.\n다른 방법: 계정 알림도 보이기');
  expect(app!.post).not.toHaveBeenCalled();

  await app!.type('.composer textarea', '');
  await openInbox();
  await press(button('Approve'));
  await press(button('Start planning'));
  expect(dialog()).toBeNull();
  expect(composer().value).toBe(tables.en.inboxPlanningText);
  expect(app!.post).toHaveBeenCalledTimes(1);
});

const sent = () => app!.frames().flatMap((frame) => (frame as { type: string }).type === 'send' ? [(frame as { text: string }).text] : []);
const PLANNING = tables.en.inboxPlanningText;

it('sends the planning by itself and gives the draft back, a command too', async () => {
  await start();
  await openInbox();
  await choose('Level 2');
  await press(button('Reject'));
  await app!.type('.composer textarea', '/status');
  // Twice: what is held is not lost.
  for (let round = 0; round < 2; round++) {
    if (round) await openInbox();
    await press(button('Start planning'));
    expect(composer().value).toBe(PLANNING);
  }
  expect(app!.host.textContent).toContain('What you had typed comes back');
  expect(sent()).toEqual([]);
  await act(async () => { await app!.store.send(roomView); });
  expect(sent()).toEqual([PLANNING]);
  expect(composer().value).toBe('/status');
  expect(app!.host.textContent).not.toContain('What you had typed comes back');

  // Emptied instead of sent. An entry never becomes the argument of a command either.
  await openInbox();
  await press(button('Detail in Chat'));
  expect(composer().value).toMatch(/^Inbox /);
  await app!.type('.composer textarea', '');
  expect(composer().value).toBe('/status');
});

it.each(['', 'Look'])('sends the planning without a photo that was still being prepared for the draft "%s"', async (typed) => {
  const photo = (data: string) => ({ mediaType: 'image/jpeg' as const, data });
  const ready: ((data: string) => void)[] = [];
  await start({ prepare: () => new Promise((resolve) => ready.push((data) => resolve({ image: photo(data) }))) });
  const { stream } = roomView;
  const box = () => ({ text: composer().value, photos: app!.store.getState().attachments[stream] ?? [] });
  const prepared = (data: string) => act(async () => ready.shift()!(data));
  await openInbox();
  await choose('Level 2');
  await press(button('Reject'));
  if (typed) await app!.type('.composer textarea', typed);
  await act(async () => { void app!.store.addImages(stream, [new Blob(['one']), new Blob(['two'])]); });
  if (typed) await prepared('one');
  await press(button('Start planning'));
  if (!typed) await prepared('one');
  await prepared('two');
  expect(box()).toEqual({ text: PLANNING, photos: [] });
  await act(async () => { await app!.store.send(roomView); });
  const frames = app!.frames().filter((frame) => ['send', 'image'].includes((frame as { type: string }).type));
  expect(frames).toEqual([expect.objectContaining({ type: 'send', text: PLANNING })]);
  expect(JSON.stringify(frames)).not.toContain('image');
  expect(box()).toEqual({ text: typed, photos: [photo('one'), photo('two')] });
});

it('gives a photo back to the draft that returned before it was prepared', async () => {
  let ready!: () => void;
  const image = { mediaType: 'image/jpeg' as const, data: 'one' };
  await start({ prepare: () => new Promise((resolve) => { ready = () => resolve({ image }); }) });
  await openInbox();
  await choose('Level 2');
  await press(button('Reject'));
  await app!.type('.composer textarea', 'Look');
  await act(async () => { void app!.store.addImages(roomView.stream, [new Blob(['one'])]); });
  await press(button('Start planning'));
  await app!.type('.composer textarea', '');
  await act(async () => ready());
  expect(composer().value).toBe('Look');
  expect(app!.store.getState().attachments[roomView.stream]).toEqual([image]);
});

it('tells a refused answer on the level that is open by then, with its level and entry, until it is put away', async () => {
  await start();
  await openInbox();
  await choose('Level 2');
  let refuse!: () => void;
  app!.post.mockImplementation(() => new Promise((_resolve, reject) => {
    refuse = () => reject(new HttpError(409, { error: 'The remote is away.', reason: 'remote' }));
  }));
  await press(button('Approve'));
  await choose('Level 3');
  await act(async () => refuse());
  const reason = 'The answer may not have been saved. The remote is away.';
  const named = `Level 2 · 알림을 어디까지 보일지 정했습니다. — ${reason}`;
  expect([chosen(), alertText()]).toEqual(['Level 3 2', named]);
  await choose('Level 4');
  expect(alertText()).toBe(named);
  // Beside the entry itself its reason is enough.
  await choose('Level 2');
  expect([alertText(), entry()!.includes('알림을 어디까지')]).toEqual([reason, true]);
  await press(button('Dismiss notice'));
  expect(alertText()).toBeUndefined();
});

it('tells an answer that was refused after the sheet had closed', async () => {
  await start();
  await openInbox();
  await choose('Level 2');
  let refuse!: () => void;
  app!.post.mockImplementation(() => new Promise((_resolve, reject) => {
    refuse = () => reject(new HttpError(409, { error: 'The remote is away.', reason: 'remote' }));
  }));
  await press(button('Approve'));
  await press(button('Close'));
  await act(async () => app!.store.navigate(null));
  const told = () => app!.host.querySelector('.inbox-late');
  expect(told()).toBeNull();
  await act(async () => refuse());
  expect(told()!.querySelector('[role="alert"]')!.textContent)
    .toBe('Sample project: Level 2 · 알림을 어디까지 보일지 정했습니다. — The answer may not have been saved. The remote is away.');
  await press(told()!.querySelector('button')!);
  expect(told()).toBeNull();
});

it('asks for the grading and the planning in the words that the start skill takes', () => {
  const skill = readFileSync(join(import.meta.dirname, '../../../../skills/gusta-start/SKILL.md'), 'utf8');
  for (const words of ['저장된 inbox 줄의 등급 매기기', '요청 기획']) expect(skill).toContain(words);
  for (const table of [tables.en, tables.ko]) {
    expect(table.inboxAboutNone).toContain('저장된 inbox 줄의 등급 매기기');
    expect(table.inboxPlanningText).toMatch(/^gusta-start 요청 기획: /);
  }
});

it.each([
  ['a level 1 entry', { 1: 3, waiting: 0 }, true, 'InboxLevel 1: 3'],
  ['an entry that waits for an answer', { 1: 0, waiting: 1 }, true, 'Inbox'],
  ['neither', { 1: 0, 2: 4, waiting: 0 }, false, 'Inbox'],
])('marks the menu button and counts level 1 on the row: %s', async (_name, counts, marked, row) => {
  app = await mount({ answers: { [`${PATH}?level=1`]: { counts, entries: [], next: null } } });
  await app.open();
  expect(reads()).toEqual([`${PATH}?level=1`]);
  expect(menuButton().querySelector('.menu-mark') !== null).toBe(marked);
  expect(menuButton().getAttribute('aria-label')).toBe(marked ? 'Room menu, an entry waits for your answer' : 'Room menu');
  await press(menuButton());
  expect([...dialog().querySelectorAll('.menu-row')].at(-1)!.textContent).toBe(row);
});

it('has no inbox and reads none in an external session', async () => {
  await start({ answers: { '/api/session':
    { plane: 'external', state: 'active', projects: 'all', lobby: true, minutes: 30, language: 'en' } } });
  await app!.open(roomView);
  expect(menuButton()).toBeNull();
  expect(reads()).toEqual([]);
});

it('takes no answer to an entry whose outcomes the server does not say', () => {
  expect(readInboxPage({ entries: [] })).toBeUndefined();
  expect(readInboxPage({ counts: { 1: 2, none: -1 }, entries: [{ id: 'a', kind: 'parked', level: 9, refs: ['T001', 7] }, { id: 'b' }], next: 3 })).toEqual({
    counts: { 1: 2, 2: 0, 3: 0, 4: 0, none: 0, requests: 0, waiting: 0 }, next: null,
    entries: [{ id: 'a', level: 'none', why: '', result: '', detail: '', kind: 'parked', refs: ['T001'], date: '', text: '',
      answers: { approve: { outcome: 'refused' }, reject: { outcome: 'refused' } } }],
  });
});
