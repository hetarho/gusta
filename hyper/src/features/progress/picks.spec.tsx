import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { conversationServer } from '../../api/conversations.fake';
import { isTemporary, newConversationPath, openTabsPath } from '../../api/conversations';
import { lobbyStream } from '../../api/transport';
import { shownKey } from '../../app/places';
import { mount, project, roomView } from '../../test/harness';
import { allTasksRequest, proposalKinds, proposalRequest, taskRequest } from './picks';

const PROGRESS = `/api/rooms/${project.id}/progress`;
const REPORTS = `/api/rooms/${project.id}/reports`;
const INBOX = `/api/rooms/${project.id}/inbox`;
const EXTERNAL = { plane: 'external', state: 'active', projects: 'all', lobby: true, minutes: 30, language: 'en' };
const AT = '2026-01-05T03:00:00.000Z';
const BOX = '.composer textarea';

const READY = [{ id: 'T003', title: 'Ready one' }, { id: 'T005', title: null }];
const PROPOSAL = { kind: 'yammy' as const, id: 'yammy:night', title: 'Night candidate' };

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  vi.restoreAllMocks();
});

const press = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());
const box = () => app!.host.querySelector<HTMLTextAreaElement>(BOX)!;
const view = () => app!.host.querySelector('.room-tabs [aria-pressed="true"]')!.textContent;
const shown = () => shownKey(app!.store.getState(), roomView.stream);
const rowButtons = () => [...app!.host.querySelectorAll('.progress-part button')].map((button) => button.textContent);
const chip = (words: string) => press([...app!.host.querySelectorAll('.setting-choices button, .progress-summary button')]
  .find((button) => button.textContent!.startsWith(words)));
/** The button of the row that has the words. */
const pick = (words: string) => press([...app!.host.querySelectorAll('.progress-part li')]
  .find((row) => row.textContent!.includes(words))!.querySelector('button'));
/** What was asked of the server that is more than showing a conversation. */
const acted = () => app!.post.mock.calls.map(([path]) => path).filter((path) => !/\/conversations?(\/[^/]+)?$/.test(path));

/** A room at its Progress view: one conversation is a tab, two closed ones ask for something. */
async function start({ session, room = {} }: { session?: unknown; room?: Record<string, unknown> } = {}) {
  const server = conversationServer([lobbyStream, roomView.stream], { pageSize: 9 });
  const open = server.add(roomView.stream, [['First', 'One']]);
  const asking = server.add(roomView.stream, [['Second', 'Two']], false);
  const wanting = server.add(roomView.stream, [['Third', 'Three']], false);
  app = await mount({ rooms: [{ ...project, state: 'idle', status: '', ...room }], answers: {
    ...(session ? { '/api/session': session } : {}),
    [PROGRESS]: {
      at: AT, holding: 5, inbox: { decided: 7, suggest: 2 }, proposals: [PROPOSAL],
      waiting: {
        questions: [{ conversation: asking, title: 'Pick a colour', at: AT, count: 1, work: null }],
        rights: [{ id: 'r1', conversation: wanting, kind: 'system-package', reason: 'Needs a package.', at: AT }],
        parked: [{ id: 'p1', date: '261224', refs: ['T001'], text: 'Choose a plan' }],
        entries: [{ id: 'w1', date: '261224', refs: ['T004'], text: 'Which one?' }],
      },
      running: { sessions: [] },
      tasks: { working: [], done: [], left: READY, ready: READY, blocked: [] },
      landing: { count: 0, running: null, tag: null, holds: [] },
    },
    [REPORTS]: { reports: [], next: null },
    ...Object.fromEntries([lobbyStream, roomView.stream].map((stream) => [openTabsPath(stream), server.get(openTabsPath(stream))])),
  } });
  const other = app.get.getMockImplementation()!;
  app.get.mockImplementation(async (path) => path.startsWith(INBOX)
    ? { counts: { waiting: 0, parked: 1, decided: 7, suggest: 2 }, entries: [], next: null }
    : server.get(path) ?? other(path));
  app.post.mockImplementation(async (path, body) => server.post(path, body as Record<string, unknown>) ?? {});
  await app.open(roomView);
  return { server, key: (id: string) => `${roomView.stream}/${id}`, open, asking, wanting };
}

it('prepares a request in each language that names what was picked and holds no command', () => {
  for (const lang of ['en', 'ko'] as const) {
    const all = allTasksRequest(lang, READY);
    const texts = [...READY.map((row) => taskRequest(lang, row)), all,
      ...(Object.keys(proposalKinds) as (keyof typeof proposalKinds)[]).map((kind) => proposalRequest(lang, { ...PROPOSAL, kind }))];
    for (const text of texts) expect(text).not.toMatch(/[/{}]|null/);
    READY.forEach((row, index) => expect(texts[index]).toContain(row.id));
    for (const { id } of READY) expect(all).toContain(id);
    for (const text of texts.slice(3)) expect(text).toContain(PROPOSAL.id);
  }
});

it('opens a new conversation with the request of a task, of every task or of a proposal, and sends nothing', async () => {
  for (const [part, press, text] of [
    ['Can start', () => pick('T003'), taskRequest('en', READY[0]!)],
    ['Can start', () => app!.click('Start all'), allTasksRequest('en', READY)],
    ['To choose', () => pick('Night candidate'), proposalRequest('en', PROPOSAL)],
  ] as const) {
    const { key, open } = await start();
    await app!.type(BOX, 'Typed before');
    await app!.click('Progress');
    await chip(part);
    await press();
    expect(view()).toBe('Chat');
    expect(shown()).not.toBe(key(open));
    expect(box().value).toBe(text);
    // The words of the conversation that was shown stay with it.
    expect(app!.store.getState().drafts[key(open)]).toBe('Typed before');
    expect(app!.post.mock.calls.map(([path]) => path)).toEqual([newConversationPath(roomView.stream)]);
    await app!.type(BOX, `${text} Slowly.`);
    expect(box().value).toBe(`${text} Slowly.`);
    await app!.unmount();
  }
  app = undefined;
});

it('keeps the request while the server names the conversation, and what is typed in an empty one', async () => {
  const { server } = await start();
  let answer!: () => void;
  app!.post.mockImplementationOnce((path, body) => new Promise((resolve) => {
    answer = () => resolve(server.post(path, body as Record<string, unknown>));
  }));
  await app!.click('Progress');
  await chip('Can start');
  await pick('T003');
  const first = taskRequest('en', READY[0]!);
  expect(isTemporary(shown().split('/')[1]!)).toBe(true);
  expect(box().value).toBe(first);
  await app!.type(BOX, `${first} Typed.`);
  await act(async () => answer());
  expect(isTemporary(shown().split('/')[1]!)).toBe(false);
  expect(box().value).toBe(`${first} Typed.`);

  // The empty conversation is the new one: what is in its box stays.
  await app!.click('Progress');
  await chip('Can start');
  await pick('T005');
  expect(box().value).toBe(`${first} Typed.\n${taskRequest('en', READY[1]!)}`);
  expect(acted()).toEqual([]);
});

it('opens the conversation of a question and of a rights request, a closed one as a tab', async () => {
  const { server, key, asking, wanting } = await start();
  for (const [words, id] of [['Pick a colour', asking], ['Needs a package.', wanting]] as const) {
    await app!.click('Progress');
    expect(server.record(roomView.stream, id).open).toBe(false);
    await pick(words);
    expect(view()).toBe('Chat');
    expect(shown()).toBe(key(id));
    expect(server.record(roomView.stream, id).open).toBe(true);
    expect(box().value).toBe('');
  }
  expect(acted()).toEqual([]);
});

it('puts the text of a parked or waiting entry into the input box after what is typed there', async () => {
  const { key, open } = await start();
  await app!.type(BOX, 'Typed before');
  await app!.click('Progress');
  await pick('Choose a plan');
  expect(view()).toBe('Chat');
  expect(shown()).toBe(key(open));
  expect(box().value).toBe('Typed before\nChoose a plan');
  await app!.click('Progress');
  await pick('Which one?');
  expect(box().value).toBe('Typed before\nChoose a plan\nWhich one?');
  expect(app!.post).not.toHaveBeenCalled();
});

it('opens the inbox at the kind of the row, and at every kind from the menu again', async () => {
  await start();
  await app!.click('Progress');
  const chosen = () => document.querySelector('[role="dialog"] .inbox [aria-pressed="true"]')!.textContent;
  for (const name of ['Decided', 'Suggested']) {
    await chip(name);
    await pick('in the inbox');
    expect(chosen()).toMatch(new RegExp(`^${name}`));
    await press([...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent === 'Close'));
    expect(view()).toBe('Progress');
  }
  await app!.fromMenu('Inbox');
  expect(chosen()).toMatch(/^All/);
  expect(app!.post).not.toHaveBeenCalled();
});

it('offers a held room and a lost connection no Start and no proposal', async () => {
  await start({ room: { kit: { state: 'older', installed: '1.0.0', server: '2.0.0' } } });
  await app!.click('Progress');
  expect(rowButtons()).toEqual(['Answer', 'Open', 'Answer', 'Answer']);
  await chip('Can start');
  expect(rowButtons()).toEqual([]);
  await app!.unmount();

  await start();
  await app!.click('Progress');
  await chip('Can start');
  expect(rowButtons()).toEqual(['Start all', 'Start', 'Start']);
  await app!.connect('lost');
  expect(rowButtons()).toEqual([]);
});

it('gives an external session its picks and none that opens the inbox', async () => {
  await start({ session: EXTERNAL });
  await app!.click('Progress');
  expect(rowButtons()).toEqual(['Answer', 'Open', 'Answer', 'Answer', 'Choose']);
  await chip('Decided');
  expect(rowButtons()).toEqual([]);
  await chip('Suggested');
  expect(rowButtons()).toEqual([]);
  await chip('Can start');
  await pick('T003');
  expect(view()).toBe('Chat');
  expect(box().value).toBe(taskRequest('en', READY[0]!));
  expect(acted()).toEqual([]);
});
