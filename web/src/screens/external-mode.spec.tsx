import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { conversationServer } from '../api/conversations.fake';
import { roomOmakasePath } from '../api/omakase';
import { openTabsPath, setOpenPath } from '../api/conversations';
import { externalRoutes, lobbyStream, routes } from '../api/transport';
import { createClientBuild } from '../app/client-build';
import { mount, project, roomView } from '../test/harness';

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
  document.querySelectorAll('link[rel="manifest"]').forEach((link) => link.remove());
  vi.restoreAllMocks();
});

const rights = `/api/rooms/${project.id}/rights`;
const exhibits = `/api/rooms/${project.id}/exhibits`;
const publishes = `/api/rooms/${project.id}/live/requests`;
const progress = `/api/rooms/${project.id}/progress`;
const releases = `/api/rooms/${project.id}/releases`;

type Stored = Pick<Storage, 'getItem' | 'setItem'>;

async function openPage({ lobby = false, language = 'en', storage, server, client, build }: {
  lobby?: boolean; language?: string; storage?: Stored; client?: ReturnType<typeof createClientBuild>; build?: string;
  /** A server with several conversations per place. */
  server?: ReturnType<typeof conversationServer>;
} = {}) {
  const session = { plane: 'external', state: 'active', language, lobby, minutes: 240, build,
    projects: [{ id: project.id, name: project.name }] };
  app = await mount({ storage, client, answers: {
    '/api/session': session,
    '/api/notices': [{ id: 1, stream: 'lobby', kind: 'notice', data: { kind: 'done', summary: 'The build passed.',
      project, links: { report: 'spec/reports/261223-a.md' } } }],
    // An external answer has no always-allowed list.
    [rights]: { requests: [{ id: 'r1', project: project.id, kind: 'system-package', reason: 'Needs a package.',
      at: '2026-01-05T00:00:00.000Z', state: 'waiting' }] },
    // As the external listener answers: the public preview base is the one source its pages may frame.
    [exhibits]: {
      frames: ['https://*.example.test'],
      sketch: { waiting: [{ slug: 'topic', title: 'Topic', day: null, options: [{ name: 'a', address: 'https://topic.example.test/a.html' }] }], past: [] },
      showcase: { waiting: [], past: [] },
    },
    // The page asks which kind of server this is as it opens: of the lobby, or of a room without it.
    ...(server && Object.fromEntries([lobbyStream, roomView.stream].map((stream) =>
      [openTabsPath(stream), server.get(openTabsPath(stream))]))),
  } });
  if (server) {
    const other = app.get.getMockImplementation()!;
    app.get.mockImplementation(async (path) => server.get(path) ?? other(path));
    app.post.mockImplementation(async (path, body) => server.post(path, body as Record<string, unknown>) ?? {});
  }
  return app;
}

const conversations = () => conversationServer([lobbyStream, roomView.stream], { pageSize: 9 });
const tabs = () => [...document.querySelectorAll('[role="tab"] .tab-title')].map((title) => title.textContent);
const tab = (name: string) => [...document.querySelectorAll('[role="tab"]')]
  .find((element) => element.querySelector('.tab-title')!.textContent === name);
const messages = () => document.querySelector('.message-list')!.textContent;

const buttons = () => [...document.querySelectorAll('button')]
  .map((element) => element.getAttribute('aria-label') || element.textContent);
const text = () => document.body.textContent!;
const press = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());
/** The word of a view in the switch, which can carry a count. */
const viewTab = (word: string) => [...document.querySelectorAll('.room-tabs button')].find((tab) => tab.textContent!.startsWith(word))!;
const pressIn = (name: string) => press([...document.querySelectorAll('button')]
  .find((element) => element.textContent === name || element.getAttribute('aria-label') === name));

it('lists the lobby and the rooms in scope, says what the page is and offers the log-out', async () => {
  const app = await openPage();
  expect(text()).toContain('This is an external session. It ends 4 hours after the last use.');
  expect([...app.host.querySelectorAll('.room-row strong')].map((row) => row.textContent)).toEqual(['Lobby', project.name]);
  expect(app.host.querySelectorAll('button')).toHaveLength(3);
  expect(buttons()).toContain('Log out');
  for (const name of ['Settings', 'Accounts', 'Add to home screen']) expect(text()).not.toContain(name);

  // A server that did not hear it keeps the session on screen.
  app.post.mockRejectedValueOnce(new TypeError('offline'));
  await app.click('Log out');
  expect(app.host.querySelector('[role="alert"]')!.textContent).toContain('Could not log out.');
  await app.click('Log out');
  expect(app.post).toHaveBeenLastCalledWith(externalRoutes.logout.path, {});
  expect(app.host.querySelector('#rooms-heading')).toBeNull();
});

it('takes no text any more once it loads the page again for another server build', async () => {
  const reload = vi.fn();
  const kept = { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() };
  const app = await openPage({ build: 'old', client: createClientBuild({ build: 'old', storage: kept, reload, reloaded: false }) });
  await app.open();
  await app.frame({ type: 'ready', waiting: true });
  await app.type('textarea', 'Half a sentence');
  const session = await app.get('/api/session') as object;
  const other = app.get.getMockImplementation()!;
  app.get.mockImplementation(async (path) => path === '/api/session' ? { ...session, build: 'new' } : other(path));
  await app.connect('lost');
  await app.connect('online');
  expect(reload).not.toHaveBeenCalled();
  expect(app.host.querySelector('textarea')!.value).toBe('Half a sentence');
  await app.type('textarea', '');
  expect(reload).toHaveBeenCalledTimes(1);
  expect(app.host.querySelector('textarea, input')).toBeNull();
  expect(kept.setItem).not.toHaveBeenCalled();
});

it.each([true, false])('keeps the lobby read-only, its conversation readable: %s', async (lobby) => {
  const app = await openPage({ lobby });
  await app.open({ stream: 'lobby' });
  if (lobby) {
    await app.frame({ type: 'ready', waiting: true }, 'lobby');
    await app.frame({ type: 'history', messages: [{ who: 'assistant', text: 'Run `/status` or `gusta start`.' }] }, 'lobby');
    await app.frame({ type: 'waiting', id: 'w', text: 'Later' }, 'lobby');
    await app.frame({ type: 'questions', questions: [{ text: 'Which room?', options: [{ label: 'This one' }] }] }, 'lobby');
    expect(app.host.querySelector('.message-list')!.textContent).toContain('gusta start');
    expect(text()).toContain('Which room?');
    expect(text()).not.toContain('not part of this session');
  } else {
    expect(text()).toContain('The lobby’s conversation is not part of this session.');
  }
  expect(app.host.querySelector('textarea, input, .composer, .message-list button')).toBeNull();
  // Back and the notice line are all there is to press.
  expect(buttons()).toEqual(['Back to rooms', 'Past notices']);
  await app.click('Past notices');
  const panel = document.querySelector('[role="dialog"]')!;
  expect(panel.textContent).toContain('The build passed.');
  await press(panel.querySelector('.notice-row'));
  expect([...panel.querySelectorAll('.notice-links button')].map((button) => button.textContent)).toEqual(['Open room']);
  // One that arrives in the session is unread, as on a trusted device.
  await press(panel.querySelector('[aria-label="Close"]'));
  // The stored notice has the first event id.
  await app.emit({ stream: 'lobby', kind: 'rooms', data: null });
  await app.emit({ stream: 'lobby', kind: 'notice', data: { kind: 'question', summary: 'Which one?', project } });
  expect(buttons()).toContain('1 Room notices');
});

it('keeps a room in scope with its commands and no setting', async () => {
  const app = await openPage();
  await app.open({ stream: 'lobby' });
  await app.open(roomView);
  await app.frame({ type: 'start', text: 'Change the policy' });
  await app.frame({ type: 'answer', text: 'It can be changed.', approval: { id: 'a', action: 'reply' },
    setting: { key: 'yammy-level', value: 'ux', current: 'performance', why: 'Wider.' } });
  await app.frame({ type: 'questions', questions: [{ text: 'Which one?', options: [{ label: 'The first' }] }] });
  // The line under the title is plain text without a model (WEB-38, WEB-32).
  const line = app.host.querySelector('.conversation-heading p')!;
  expect(line.textContent).toBe('Idle');
  expect(line.querySelector('button')).toBeNull();
  for (const name of ['Yammy now', 'Approve', 'Decline', 'The first', 'Attach files', 'Send',
    'Chat', 'Showcase', 'Status']) expect(buttons(), name).toContain(name);
  expect(buttons()).not.toContain('Room menu');
  // One sketch of the room waits: the word of its view carries the count.
  expect(viewTab('Sketch').textContent).toBe('Sketch1 waiting for your choice');
  expect(app.host.querySelector('textarea')).not.toBeNull();
  // Images only, so + picks them without a popover (WEB-72).
  expect([...app.host.querySelectorAll('input[type="file"]')].map((input) => input.getAttribute('accept'))).toEqual(['image/*']);
  expect(app.button('Attach files')!.hasAttribute('popovertarget')).toBe(false);
  await app.frame({ type: 'waiting', id: 'file', text: '[File notes.zip · /files/00000000-0000-4000-8000-000000000001/notes.zip]' });
  expect(app.host.querySelector('.waiting-message .file-row')?.textContent).toBe('notes.zip');
  expect(app.get).not.toHaveBeenCalledWith('/api/rooms/sample/files');
  expect(text()).not.toContain('Suggested setting');
  // A rights request waits for a trusted device: nothing here answers it, and nothing failed to load.
  const card = app.host.querySelector('.rights-card')!;
  expect(card.textContent).toContain('Waiting for an answer on a trusted device.');
  expect(card.querySelector('button, textarea')).toBeNull();
  expect(app.host.querySelector('[role="alert"], .always-allowed')).toBeNull();

  // Yammy asks the room for no setting: every scope is offered, the narrowest and shortest chosen.
  await app.click('Yammy now');
  expect(app.post).not.toHaveBeenCalled();
  expect(document.querySelectorAll('[role="dialog"] input[type="radio"]')).toHaveLength(9);
  await pressIn('Start');
  expect(app.post).toHaveBeenCalledWith('/api/rooms/sample/yammy', { hours: 1, level: 'performance' });

  await press(viewTab('Sketch'));
  expect(app.host.querySelector<HTMLAnchorElement>('.exhibit a')!.href).toBe('https://topic.example.test/a.html');
  expect(app.host.querySelector<HTMLIFrameElement>('.exhibit iframe')!.src).toBe('https://topic.example.test/a.html');
  // Status has no Live tab: nothing of the hosted product is shown or asked for (WEB-32).
  await app.click('Status');
  expect([...app.host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent).slice(-2)).toEqual(['Progress', 'Change Log']);
  expect(app.host.querySelector('.chat-scroll section')).toBeNull();
  expect(app.get.mock.calls.filter(([path]) => path === `/api/rooms/${project.id}/live`)).toEqual([]);
});

it('has no Live tab, and asks about a hosted product only for its publish cards', async () => {
  const app = await openPage();
  await app.open(roomView);
  expect([...app.host.querySelectorAll('.room-tabs button')].map((tab) => tab.textContent!.replace(/\d.*/, ''))).toEqual(['Chat', 'Sketch', 'Showcase', 'Status']);
  await app.click('Status');
  await app.emit({ stream: roomView.stream, kind: 'live' as never, data: { change: 'published' } });
  expect(app.get.mock.calls.filter(([path]) => path.includes('/live'))).toEqual([[publishes]]);
});

it('shows the record of a room in scope, and a proposal leads to a new conversation with nothing sent', async () => {
  const server = conversations();
  server.add(roomView.stream, [['First', 'One']]);
  const app = await openPage({ server });
  const other = app.get.getMockImplementation()!;
  app.get.mockImplementation(async (path) => path === progress ? {
    at: new Date().toISOString(), previews: [{ id: 'p1', branch: 'feature-list', url: 'https://feature.example.test/' }],
    proposals: [{ kind: 'yammy', id: 'yammy:night', title: 'Night candidate' }], running: { sessions: [] },
  } : other(path));
  await app.open(roomView);
  await app.click('Status');
  const lines = () => [...app.host.querySelectorAll<HTMLButtonElement>('.record-line')];
  expect(lines().map((line) => line.textContent)).toEqual(['Proposals to choose1']);
  // No pick opens the inbox (WEB-32), and nothing says where it is.
  expect(text()).not.toContain('inbox');
  await press(lines()[0]);
  await app.click('Choose');
  expect(viewTab('Chat').getAttribute('aria-pressed')).toBe('true');
  expect(app.host.querySelector<HTMLTextAreaElement>('textarea')!.value).toContain('Night candidate');
  expect(app.post.mock.calls.map(([path]) => path)).toEqual([`/api/rooms/${project.id}/conversation`]);
});

it('shows the tabs and the past conversations of a room in scope and starts a new one', async () => {
  const server = conversations();
  server.add(roomView.stream, [['First', 'One']]);
  server.add(roomView.stream, [['Second', 'Two']]);
  const old = server.add(roomView.stream, [['Old', 'Long ago']], false);
  const storage = { getItem: () => null, setItem: vi.fn() };
  const written = vi.spyOn(Storage.prototype, 'setItem');
  const app = await openPage({ server, storage });
  await app.open(roomView);
  expect(tabs()).toEqual(['First', 'Second']);
  await press(tab('First'));
  expect(messages()).toContain('One');
  expect(app.host.querySelector('textarea')).not.toBeNull();

  // No tab is closed, by button or key, and no model is chosen.
  expect(app.host.querySelector('.tab-close, [aria-keyshortcuts]')).toBeNull();
  await act(async () => { tab('First')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })); });
  expect(tabs()).toEqual(['First', 'Second']);
  expect(app.host.querySelector('.conversation-heading p button')).toBeNull();

  await app.click('Past conversations');
  const sheet = document.querySelector('[role="dialog"]')!;
  expect([...sheet.querySelectorAll('.past-title')].map((title) => title.textContent)).toEqual(['Old', 'Second', 'First']);
  await press(sheet.querySelector('.past-list button'));
  expect(messages()).toContain('Long ago');
  expect(tabs()).toEqual(['First', 'Second']);
  // A message makes it a tab again.
  await app.type('textarea', 'Go on');
  await pressIn('Send');
  expect(app.post).toHaveBeenLastCalledWith('/api/rooms/sample/frame', { type: 'send', text: 'Go on', conversation: old });
  expect(tabs()).toEqual(['First', 'Second', 'Old']);

  await app.click('New conversation');
  expect(app.post).toHaveBeenLastCalledWith('/api/rooms/sample/conversation', {});
  expect(tabs()).toEqual(['First', 'Second', 'Old', 'New conversation']);
  expect(tab('New conversation')!.getAttribute('aria-selected')).toBe('true');
  await app.type('textarea', 'A draft');
  await press(tab('Second'));

  // No tab shown last, no draft and no read mark.
  expect(storage.setItem).not.toHaveBeenCalled();
  expect(written).not.toHaveBeenCalled();
});

it('follows a conversation link in a room of the external session', async () => {
  const server = conversations();
  const old = server.add(roomView.stream, [['Old', 'Long ago']], false);
  server.add(roomView.stream, [['First', `[Old](/rooms/${project.id}?view=chat&conversation=${old})`]]);
  const app = await openPage({ server });
  // A closed conversation need not be in the lists the client has read.
  const get = app.get.getMockImplementation()!;
  app.get.mockImplementation(async (path) => path === `${openTabsPath(roomView.stream).replace('?open=1', '')}?closed=1`
    ? { conversations: [], next: null, last: null, at: 0 } : get(path));
  await app.open(roomView);
  await press(app.host.querySelector('.message .text-link'));
  expect(messages()).toContain('Long ago');
});

it('says at a missing conversation link why it cannot be followed in an external session', async () => {
  const server = conversations();
  server.add(roomView.stream, [['First', `[Missing](/rooms/${project.id}?view=chat&conversation=00000000-0000-4000-8000-000000000099)`]]);
  const app = await openPage({ server });
  await app.open(roomView);
  const message = app.host.querySelector('.message-list')!;
  const before = app.store.getState().places[roomView.stream].shown;
  await press(message.querySelector('.text-link'));
  expect(message.querySelector('.text-link')?.nextElementSibling?.textContent).toBe('There is no such conversation.');
  expect(app.store.getState().places[roomView.stream].shown).toBe(before);
  expect(tab('First')?.getAttribute('aria-selected')).toBe('true');
});

it('shows the open conversations of a readable lobby as tabs to read', async () => {
  const server = conversations();
  server.add(lobbyStream, [['First', 'One']]);
  const second = server.add(lobbyStream, [['Second', 'Two']]);
  server.add(lobbyStream, [['Old', 'Long ago']], false);
  const storage = { getItem: () => null, setItem: vi.fn() };
  const app = await openPage({ lobby: true, server, storage });
  await app.open({ stream: lobbyStream });
  expect(tabs()).toEqual(['First', 'Second']);
  expect(messages()).toContain('Two');
  await press(tab('First'));
  expect(messages()).toContain('One');
  expect(messages()).not.toContain('Two');
  // No input box, no list of past ones, no new one and no closing.
  expect(app.host.querySelector('textarea, input, .composer, .tab-close, .message-list button')).toBeNull();
  expect(buttons()).not.toContain('Past conversations');
  expect(buttons()).not.toContain('New conversation');
  expect(app.post).not.toHaveBeenCalled();
  expect(app.get.mock.calls.map(([path]) => path)).not.toContain('/api/lobby/conversations');
  expect(storage.setItem).not.toHaveBeenCalled();

  // A trusted device closes the shown one. The next event about another tab brings the list.
  await press(tab('Second'));
  server.post(setOpenPath(lobbyStream, second), { open: false });
  const left = server.get(openTabsPath(lobbyStream)) as { conversations: unknown[] };
  await app.emit({ stream: lobbyStream, kind: 'conversations', data: left.conversations[0] });
  expect(tabs()).toEqual(['First']);
  expect(messages()).toContain('One');
  expect(messages()).not.toContain('Two');
});

it('puts the unread dot on the lobby’s row for an open conversation and not for a closed one', async () => {
  const server = conversations();
  const open = server.add(lobbyStream, [['First', 'One']]), closed = server.add(lobbyStream, [['Old', 'Long ago']], false);
  const app = await openPage({ lobby: true, server });
  // The first page that is read sets the marks of the session.
  await app.open({ stream: lobbyStream });
  await act(async () => app.store.navigate(null));
  const dot = () => app.host.querySelector('.lobby-row .unread-dot');
  const answer = (id: string) => {
    server.say(lobbyStream, id, { type: 'start', text: 'More', speaker: 'claude' });
    server.say(lobbyStream, id, { type: 'answer', text: 'Done' });
    return app.emit({ stream: lobbyStream, kind: 'conversations', data: server.record(lobbyStream, id) });
  };
  await answer(closed);
  expect(app.store.getState().places[lobbyStream]!.records[closed]).toMatchObject({ open: false });
  expect(dot()).toBeNull();
  await answer(open);
  expect(dot()!.getAttribute('aria-label')).toBe('Unread result');

  // A trusted device closes the tab. The listener tells only that (test/publish-external-listener.test.mjs).
  server.post(setOpenPath(lobbyStream, open), { open: false });
  await app.emit({ stream: lobbyStream, kind: 'conversations', data: { id: open, open: false } });
  expect(dot()).toBeNull();
});

it('shows no tab of its own for a readable lobby without an open conversation', async () => {
  const app = await openPage({ lobby: true, server: conversations() });
  await app.open({ stream: lobbyStream });
  expect(app.host.querySelector('[role="tablist"]')).not.toBeNull();
  expect(tabs()).toEqual([]);
});

it('requests nothing outside the external routes and writes nothing on the device', async () => {
  const values: Record<string, string> = { 'hyper:language': 'ko' };
  const storage = { getItem: (key: string) => values[key] ?? null, setItem: vi.fn() };
  const written = vi.spyOn(Storage.prototype, 'setItem');
  const app = await openPage({ lobby: true, storage });
  // The language is the session answer's, not one stored on this device.
  expect(app.host.querySelector('#rooms-heading')!.textContent).toBe('Rooms');
  await app.emit({ stream: 'lobby', kind: 'notice', data: { kind: 'done', summary: 'Done.', project } });
  // Events that make a trusted device read a list.
  for (const kind of ['rooms', 'accounts', 'owner', 'domain', 'external'] as const) {
    await app.emit({ stream: 'system', kind: kind as 'rooms', data: {} });
  }
  await app.emit({ stream: 'system', kind: 'upgrade' as never, data: { state: 'running' } });
  // Neither the devices that may reconnect nor a waiting reconnect request is shown or asked for (WEB-32).
  for (const name of ['Devices that may reconnect', 'asks to reconnect', 'External access']) expect(text()).not.toContain(name);
  await app.connect('lost');
  await app.connect('online');
  await app.open({ stream: 'lobby' });
  await app.open(roomView);
  await app.type('textarea', 'Check the build');
  await pressIn('Send');
  await press(viewTab('Sketch'));
  await app.click('Status');
  await app.click('Chat');
  await app.click('New conversation');
  await app.open(null);
  await app.click('Log out');

  const allowed = [
    ['get', routes.session.path], ['get', routes.rooms.path], ['get', routes.notices.path], ['get', rights], ['get', publishes],
    ['get', routes.theme.path], ['get', exhibits], ['get', progress], ['get', routes.roomWork.path.replace(':id', project.id)], ['get', releases], ['get', `${routes.lobbyConversations.path}?open=1`], ['post', `/api/rooms/${project.id}/frame`],
    ['post', `/api/rooms/${project.id}/conversation`], ['post', externalRoutes.logout.path],
    // An external session reads the omakase record of a room in its scope (WEB-68).
    ['get', roomOmakasePath(project.id)],
  ].map((entry) => entry.join(' '));
  const sent = [
    ...app.get.mock.calls.map(([path]) => `get ${path}`), ...app.post.mock.calls.map(([path]) => `post ${path}`),
    ...app.del.mock.calls.map(([path]) => `del ${path}`),
  ];
  expect([...new Set(sent)].sort()).toEqual(allowed.sort());
  expect(app.post.mock.calls.flatMap(([, body]) => (body as { type?: string }).type ?? [])).toEqual(['send']);
  expect(storage.setItem).not.toHaveBeenCalled();
  expect(written).not.toHaveBeenCalled();
});

it('asks for no install', async () => {
  const link = document.createElement('link');
  link.rel = 'manifest';
  document.head.append(link);
  await openPage();
  expect(document.querySelector('link[rel="manifest"]')).toBeNull();
  expect(text()).not.toContain('Add to home screen');
});
