import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { HttpError, lobbyStream } from '../../api/transport';
import { conversationServer } from '../../api/conversations.fake';
import { mount, project, roomView } from '../../test/harness';

const LOBBY = '/api/lobby/model';
const ROOM = '/api/rooms/sample/model';
const lobbyView = { stream: lobbyStream };
const models = ['model-large', 'model-small'];
const saved = (model: string | null = null, tool: string | null = 'claude') =>
  ({ tool, model, models: tool ? models : [] });

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  await app?.unmount();
  app = undefined;
});

async function open({ instance, language = 'en', lobby = saved(), room = saved(), rooms, several }: {
  instance?: string; language?: string; lobby?: unknown; room?: unknown;
  /** The room list, when a test needs a room's own status. */
  rooms?: unknown[];
  /** The conversation routes, of a server that has them. */
  several?: Record<string, unknown>;
} = {}) {
  const answers: Record<string, unknown> = {
    '/api/session': { paired: true, language, instance },
    '/api/version': { current: '1.2.3', latest: null },
    [LOBBY]: lobby, [ROOM]: room, ...several,
  };
  app = await mount({ answers, rooms });
  return { app, answers };
}

const line = () => app!.host.querySelector<HTMLButtonElement>('.composer .model-control');
/** The control's visible word, and its accessible name: the words of the sheet's top. */
const word = () => line()!.textContent;
const words = () => line()!.getAttribute('aria-label');
const closeSheet = () => press([...dialog()!.querySelectorAll('button')].find((entry) => entry.textContent === 'Close')!);
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const options = () => [...dialog()!.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')];
const marked = () => options().filter((entry) => entry.getAttribute('aria-pressed') === 'true')
  .map((entry) => entry.textContent);
const press = (target: HTMLElement) => act(async () => target.click());
const openSheet = () => press(line()!);
const pick = (name: string) => press(options().find((entry) => entry.textContent!.replace('✓', '') === name)!);
const answer = (model?: string, stream = roomView.stream) =>
  app!.frame({ type: 'answer', text: 'Done.', ...(model ? { model } : {}) }, stream);
const changed = (stream = roomView.stream) => app!.emit({ stream, kind: 'model' as 'rooms', data: {} });
const gets = (path: string) => app!.get.mock.calls.filter(([called]) => called === path).length;

it('names the tool and the model, then the status or the version, in the lobby and in a room', async () => {
  const { app } = await open({ room: saved('model-small') });
  await app.open(lobbyView);
  expect(words()).toBe('claude · Automatic · GUSTA 1.2.3');
  expect(word()).toBe('Automatic');
  await answer('model-large', lobbyStream);
  expect(words()).toBe('claude · Automatic (model-large) · GUSTA 1.2.3');

  await app.open(roomView);
  expect(words()).toBe('claude · model-small · Idle');
  expect(word()).toBe('model-small');

  await app.open({ stream: 'accounts', screen: 'accounts' });
  expect(line()).toBeNull();
});

it.each([['the lobby', lobbyView], ['a room', roomView]])(
  'stands in the input box of %s before voice mode, and the sheet returns the focus to it', async (_place, view) => {
    const { app } = await open();
    await app.open(view);
    const row = [...app.host.querySelectorAll('.composer .tool-row > button')];
    expect(row.indexOf(line()!)).toBe(row.indexOf(app.button('Voice mode')!) - 1);
    // A word with a mark that it can be pressed.
    expect(line()!.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(line()!.type).toBe('button');
    await openSheet();
    expect(dialog()!.getAttribute('aria-label')).toBe('Model');
    await closeSheet();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(line());
    expect(app.post).not.toHaveBeenCalled();
  });

it('has the chosen model as its word, the chosen tool without one and automatic without either', async () => {
  const { app, answers } = await open({ room: offered() });
  await app.open(roomView);
  expect([word(), words()]).toEqual(['Automatic', 'claude · Automatic · Idle']);
  answers[ROOM] = offered('codex');
  await changed();
  expect([word(), words()]).toEqual(['codex', 'codex · Automatic · Idle']);
  answers[ROOM] = { ...offered('codex'), model: 'model-small' };
  await changed();
  expect([word(), words()]).toEqual(['model-small', 'codex · model-small · Idle']);
  await openSheet();
  expect(dialog()!.querySelector('p')!.textContent).toBe(words());
});

it('keeps the title a name that opens nothing, with no control in the views without an input box', async () => {
  const { app } = await open({ several: { '/api/rooms/sample/live': product } });
  const title = async () => {
    const heading = app.host.querySelector<HTMLElement>('.conversation-heading h1')!;
    expect(heading.closest('button')).toBeNull();
    // Nothing stands beside the name: no mark and no line to press.
    expect(heading.parentElement!.children).toHaveLength(1);
    expect(heading.querySelector('button, svg')).toBeNull();
    await press(heading);
    expect(dialog()).toBeNull();
  };
  await app.open(lobbyView);
  await title();
  await app.open(roomView);
  for (const view of ['Chat', 'Sketch', 'Showcase', 'Progress', 'Live']) {
    await app.click(view);
    await title();
    expect(line() !== null, view).toBe(view === 'Chat');
  }
});

it('shows no control in the input box of an external session', async () => {
  app = await mount({ answers: {
    '/api/session': { plane: 'external', state: 'active', language: 'en', lobby: false, minutes: 240,
      projects: [{ id: project.id, name: project.name }] },
    '/api/notices': [],
  } });
  await app.open(roomView);
  expect(app.host.querySelector('.composer textarea')).not.toBeNull();
  expect(line()).toBeNull();
  expect([...app.host.querySelectorAll('.composer .tool-row > button')].map((tool) => tool.getAttribute('aria-label')))
    .toEqual(['Attach photos', 'Voice mode', 'Send']);
  expect(app.host.querySelector('.conversation-heading p')!.textContent).toBe('Idle');
});

it('keeps the tool and the model at the start of the line when the room has a long status', async () => {
  const status = 'Reading every file of the project and writing a long report for the owner about each change made today';
  const { app } = await open({ room: saved('model-small'), rooms: [{ ...project, state: 'idle', status }] });
  await app.open(roomView);
  expect(word()).toBe('model-small');
  expect(words()).toBe(`claude · model-small · ${status}`);
  await openSheet();
  expect(dialog()!.querySelector('p')!.textContent).toBe(`claude · model-small · ${status}`);
});

it('offers automatic and the tool’s models and shows a pressed one before the server answers', async () => {
  const { app } = await open();
  await app.open(roomView);
  await openSheet();
  expect(options().map((entry) => entry.textContent)).toEqual(['✓Automatic', ...models]);

  let done!: (value: unknown) => void;
  app.post.mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
  await pick('model-small');
  expect(dialog()).toBeNull();
  expect(words()).toBe('claude · model-small · Idle');
  expect(document.activeElement).toBe(line());
  expect(app.post).toHaveBeenLastCalledWith(ROOM, { tool: 'claude', model: 'model-small' });
  await act(async () => done(saved('model-small')));
  expect(words()).toBe('claude · model-small · Idle');

  // The present choice saves nothing again. Automatic is sent as null.
  await openSheet();
  expect(marked()).toEqual(['✓model-small']);
  await pick('model-small');
  expect(app.post).toHaveBeenCalledTimes(1);
  await openSheet();
  app.post.mockResolvedValueOnce(saved());
  await pick('Automatic');
  expect(app.post).toHaveBeenLastCalledWith(ROOM, { tool: 'claude', model: null });
  expect(words()).toBe('claude · Automatic · Idle');
});

it('takes a refused or lost choice back with the reason in view', async () => {
  const { app, answers } = await open({ lobby: saved('model-large') });
  await app.open(lobbyView);
  await openSheet();
  answers[LOBBY] = saved(null, 'codex');
  app.post.mockRejectedValueOnce(new HttpError(409, { ...saved(null, 'codex'), error: 'Choose again.' }));
  await pick('model-small');
  expect(words()).toBe('codex · Automatic · GUSTA 1.2.3');
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Choose again.');
  await press([...dialog()!.querySelectorAll('button')].find((entry) => entry.textContent === 'Close')!);
  expect(dialog()).toBeNull();

  answers[LOBBY] = saved('model-large');
  await changed(lobbyStream);
  await openSheet();
  app.post.mockRejectedValueOnce(new TypeError('lost'));
  await pick('model-small');
  expect(words()).toBe('claude · model-large · GUSTA 1.2.3');
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Could not save the choice. Try again.');
});

it('says while a turn works that the change applies from the next turn', async () => {
  const { app } = await open();
  await app.open(roomView);
  await app.frame({ type: 'start', text: 'Go', speaker: 'claude' });
  await openSheet();
  expect(dialog()!.textContent).toContain('The change applies from the next turn.');
  app.post.mockResolvedValueOnce(saved('model-small'));
  await pick('model-small');
  expect(app.post).toHaveBeenLastCalledWith(ROOM, { tool: 'claude', model: 'model-small' });
});

it('follows a change of another device, a move to another tool and a new conversation', async () => {
  const { app, answers } = await open();
  // An event of a room that was never opened asks nothing.
  await changed();
  expect(gets(ROOM)).toBe(0);
  await app.open(roomView);
  await app.frame({ type: 'start', text: 'Go', speaker: 'claude' });
  await answer('model-large');
  expect(words()).toBe('claude · Automatic (model-large) · Idle');

  answers[ROOM] = saved('model-small');
  await changed();
  expect(words()).toBe('claude · model-small · Idle');
  // The last turn ran another tool: its model says nothing about this one.
  answers[ROOM] = saved(null, 'codex');
  await changed();
  expect(words()).toBe('codex · Automatic · Idle');
  answers[ROOM] = saved();
  await changed();
  await app.frame({ type: 'history', messages: [] });
  expect(words()).toBe('claude · Automatic · Idle');
});

it('leaves the last model with the old conversation before the server answers a new one', async () => {
  const server = conversationServer([lobbyStream, roomView.stream]);
  const id = server.add(roomView.stream);
  server.say(roomView.stream, id, { type: 'start', text: 'Go', speaker: 'claude' });
  server.say(roomView.stream, id, { type: 'answer', text: 'Done.', model: 'model-large' });
  const { app } = await open({ several: { ...Object.fromEntries(['/api/lobby/conversations?open=1',
    '/api/rooms/sample/conversations?open=1', `/api/rooms/sample/conversations/${id}`].map((path) => [path, server.get(path)])),
  [`${ROOM}?conversation=${id}`]: saved() } });
  await app.open(roomView);
  expect(words()).toBe('claude · Automatic (model-large) · Idle');
  let refuse!: (error: unknown) => void;
  app.post.mockReturnValueOnce(new Promise((_resolve, reject) => { refuse = reject; }));
  await app.click('New conversation');
  // The server does not have the new one yet, so the control says nothing of a choice.
  expect([word(), words()]).toEqual(['Model', 'Model · Idle']);
  // A refused one brings the conversation back, and its model with it.
  await act(async () => refuse(new HttpError(409, null)));
  expect(words()).toBe('claude · Automatic (model-large) · Idle');
});

it('shows and changes the choice of the shown conversation only', async () => {
  const server = conversationServer([lobbyStream, roomView.stream]);
  const first = server.add(roomView.stream, [['First', 'Done']]);
  const second = server.add(roomView.stream, [['Second', 'Done']]);
  const of = (id: string) => `${ROOM}?conversation=${id}`;
  const { app, answers } = await open({ several: {
    ...Object.fromEntries(['/api/lobby/conversations?open=1', '/api/rooms/sample/conversations?open=1',
      `/api/rooms/sample/conversations/${first}`, `/api/rooms/sample/conversations/${second}`]
      .map((path) => [path, server.get(path)])),
    [of(first)]: saved('model-large'), [of(second)]: saved('model-small'),
  } });
  const show = (id: string) => act(async () => app.store.showConversation(roomView.stream, id));
  await app.open(roomView);
  await show(first);
  expect(words()).toBe('claude · model-large · Idle');
  await show(second);
  expect(words()).toBe('claude · model-small · Idle');

  // A choice on its way keeps its own conversation as its target.
  await openSheet();
  let done!: (value: unknown) => void;
  app.post.mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
  await pick('Automatic');
  expect(app.post).toHaveBeenLastCalledWith(ROOM, { tool: 'claude', model: null, conversation: second });
  await show(first);
  expect(words()).toBe('claude · model-large · Idle');
  answers[of(second)] = saved();
  await act(async () => done(saved()));
  expect(words()).toBe('claude · model-large · Idle');
  await show(second);
  expect(words()).toBe('claude · Automatic · Idle');

  // A change of another device is of the conversation its event names.
  answers[of(first)] = saved('model-small');
  await app.emit({ stream: roomView.stream, kind: 'model' as 'rooms', data: {}, conversation: first } as never);
  expect(words()).toBe('claude · Automatic · Idle');
  await show(first);
  expect(words()).toBe('claude · model-small · Idle');
});

it('reads the choice again after a reconnection', async () => {
  const { app, answers } = await open();
  await app.open(roomView);
  answers[ROOM] = saved('model-small');
  await app.connect('lost');
  await app.connect('online');
  expect(words()).toBe('claude · model-small · Idle');
});

it.each([
  ['without a connection', {}, 'Connection lost. Reconnecting…'],
  ['when no tool can run', { room: saved(null, null) }, 'No tool can run now.'],
])('gives the reason and saves nothing %s', async (name, options, reason) => {
  const { app } = await open(options);
  await app.open(roomView);
  if (name === 'without a connection') await app.connect('lost');
  await openSheet();
  expect(dialog()!.textContent).toContain(reason);
  expect(dialog()!.querySelectorAll('button[aria-pressed]')).toHaveLength(0);
  expect(app.post.mock.calls.filter(([path]) => path === ROOM)).toEqual([]);
});


type Unavailable = Record<string, string>;
const offered = (choice: string | null = null, tool = choice ?? 'claude', unavailable: Unavailable = {}) => ({
  ...saved(null, tool),
  choice: { tool: choice },
  tools: ['claude', 'codex', 'agy'].map((name) => ({ tool: name, available: !unavailable[name], reason: unavailable[name] ?? null })),
});
/** The buttons of the sheet's two groups, the tools first. */
const groups = () => [...dialog()!.querySelectorAll('fieldset')]
  .map((group) => [...group.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]);
const texts = () => groups().map((group) => group.map((entry) => entry.textContent!.trim()));
const pickTool = (name: string) => press(groups()[0].find((entry) => entry.textContent!.replace('✓', '').trim() === name)!);

it('lists the tools above the models, marks the conversation’s and says what another one means', async () => {
  const { app } = await open({ room: offered() });
  await app.open(roomView);
  expect(words()).toBe('claude · Automatic · Idle');
  await openSheet();
  expect(texts()).toEqual([['✓Automatic', 'claude', 'codex', 'agy'], ['✓Automatic', ...models]]);
  expect(dialog()!.textContent).toContain('from its saved history, in a new session of that tool');
  expect(dialog()!.textContent).not.toContain('next turn');

  await app.frame({ type: 'start', text: 'Go', speaker: 'claude' });
  expect(dialog()!.textContent).toContain('from its saved history');
  expect(dialog()!.textContent).toContain('The change applies from the next turn.');
});

it.each([
  ['en', ['Not installed on the server.', 'Not signed in.', 'The agents policy does not allow it.', 'Cannot be used in a room.',
    'Not signed in for rooms. Sign in from the accounts view.']],
  ['ko', ['서버에 설치되어 있지 않습니다.', '로그인되어 있지 않습니다.', 'agents 정책이 허용하지 않습니다.', '작업방에서 쓸 수 없습니다.',
    '작업방용으로 로그인되어 있지 않습니다. 계정 화면에서 로그인하세요.']],
])('lists a tool that cannot run with its reason in words (%s)', async (language, reasons) => {
  // `not-in-rooms` is what an earlier server sends for `signed-out-in-rooms`.
  const codes = ['not-installed', 'signed-out', 'not-allowed', 'not-in-rooms', 'signed-out-in-rooms'];
  const { app } = await open({ language, room: { ...offered(), tools: codes.map((reason) => (
    { tool: reason, available: false, reason })) } });
  await app.open(roomView);
  await openSheet();
  const listed = groups()[0].slice(1);
  expect(listed.map((entry) => entry.textContent)).toEqual(codes.map((code, index) => `${code} — ${reasons[index]}`));
  expect(listed.every((entry) => entry.disabled)).toBe(true);
  await press(listed[0]);
  expect(app.post.mock.calls.filter(([path]) => path === ROOM)).toEqual([]);
});

it('moves the conversation to a pressed tool before the server answers', async () => {
  const { app } = await open({ room: offered() });
  await app.open(roomView);
  await app.frame({ type: 'start', text: 'Go', speaker: 'claude' });
  await answer('model-large');
  await openSheet();
  let done!: (value: unknown) => void;
  app.post.mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
  await pickTool('codex');
  expect(dialog()).toBeNull();
  expect(words()).toBe('codex · Idle');
  expect(document.activeElement).toBe(line());
  expect(app.post).toHaveBeenLastCalledWith(ROOM, { choice: { tool: 'codex' } });
  // The models of the new tool are not known yet.
  await openSheet();
  expect(texts()).toEqual([['Automatic', 'claude', '✓codex', 'agy']]);
  await press([...dialog()!.querySelectorAll('button')].find((entry) => entry.textContent === 'Close')!);
  await act(async () => done({ ...offered('codex'), model: 'model-small' }));
  expect(words()).toBe('codex · model-small · Idle');

  // The present tool saves nothing again. Automatic is sent as null.
  await openSheet();
  await pickTool('codex');
  expect(app.post).toHaveBeenCalledTimes(1);
  await openSheet();
  app.post.mockReturnValueOnce(new Promise((resolve) => { done = resolve; }));
  await pickTool('Automatic');
  expect(app.post).toHaveBeenLastCalledWith(ROOM, { choice: { tool: null } });
  expect(words()).toBe('Automatic · Idle');
  await act(async () => done(offered()));
  expect(words()).toBe('claude · Automatic (model-large) · Idle');
});

it('brings the earlier tool back with the reason when the choice is refused or lost', async () => {
  const { app, answers } = await open({ room: offered() });
  await app.open(roomView);
  await openSheet();
  const refused = offered(null, 'claude', { codex: 'signed-out' });
  answers[ROOM] = refused;
  app.post.mockRejectedValueOnce(new HttpError(409, { ...refused, reason: 'signed-out', error: 'This tool is not signed in.' }));
  await pickTool('codex');
  expect(words()).toBe('claude · Automatic · Idle');
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe('This tool is not signed in.');
  expect(texts()[0]).toEqual(['✓Automatic', 'claude', 'codex — Not signed in.', 'agy']);
  await press([...dialog()!.querySelectorAll('button')].find((entry) => entry.textContent === 'Close')!);

  await openSheet();
  app.post.mockRejectedValueOnce(new TypeError('lost'));
  await pickTool('agy');
  expect(words()).toBe('claude · Automatic · Idle');
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Could not save the choice. Try again.');
});

it('follows a tool chosen on another device', async () => {
  const { app, answers } = await open({ room: offered() });
  await app.open(roomView);
  answers[ROOM] = offered('codex');
  await changed();
  expect(words()).toBe('codex · Automatic · Idle');
  await openSheet();
  expect(texts()[0]).toEqual(['Automatic', 'claude', '✓codex', 'agy']);
});

it('shows the tools with their reasons and no models when none can run', async () => {
  const all = { claude: 'signed-out', codex: 'not-installed', agy: 'not-in-rooms' };
  const { app } = await open({ room: { ...offered(null, 'claude', all), tool: null, models: [] } });
  await app.open(roomView);
  expect(words()).toBe('Automatic · Idle');
  await openSheet();
  expect(groups()).toHaveLength(1);
  expect(dialog()!.textContent).toContain('No tool can run now.');
});

/** A hosted product, so that the room has its Live view. */
const product = {
  hosting: true, state: 'not set up', running: false, addresses: [], commands: false, commit: null, ahead: null, versions: [],
  lastBuild: null, valuesNewer: false, keepsEnding: false, publishing: null,
};

const versioned = (model: string | null, extra: object = {}) => ({
  tool: 'claude', model, models: ['opus', 'sonnet'], names: { opus: 'opus 5.6', sonnet: 'sonnet' }, ...extra,
});

it('shows a model with the version the server names, in the line, its screen reader words and the sheet', async () => {
  const { app } = await open({ room: versioned('opus') });
  await app.open(roomView);
  expect(word()).toBe('opus 5.6');
  expect(words()).toBe('claude · opus 5.6 · Idle');
  await openSheet();
  expect(dialog()!.querySelector('p')!.textContent).toBe('claude · opus 5.6 · Idle');
  expect(options().map((entry) => entry.textContent)).toEqual(['Automatic', '✓opus 5.6', 'sonnet']);
  // What is sent back is the tool's own name of the model.
  app.post.mockReturnValueOnce(new Promise(() => {}));
  await pick('sonnet');
  expect(app.post).toHaveBeenLastCalledWith(ROOM, { tool: 'claude', model: 'sonnet' });
  expect(words()).toBe('claude · sonnet · Idle');
});

it('names the last turn’s model with its version where the server gives one', async () => {
  const { app, answers } = await open({ room: versioned(null) });
  await app.open(roomView);
  await answer('claude-opus-5-6');
  // Without a name the model stands as the tool reported it: the page never builds a version.
  expect(words()).toBe('claude · Automatic (claude-opus-5-6) · Idle');
  answers[ROOM] = versioned(null, { ran: { model: 'claude-opus-5-6', name: 'opus 5.6' } });
  await changed();
  expect(words()).toBe('claude · Automatic (opus 5.6) · Idle');
  await openSheet();
  expect(dialog()!.querySelector('p')!.textContent).toBe('claude · Automatic (opus 5.6) · Idle');
});

it('is disabled on dev with the rest of the input box', async () => {
  const { app } = await open({ instance: 'dev' });
  await app.open(roomView);
  expect(line()!.matches(':disabled')).toBe(true);
  await openSheet();
  expect(dialog()).toBeNull();
});

it('keeps two models apart that have the same name', async () => {
  const { app } = await open({ room: { tool: 'claude', model: 'claude-opus-5-6', models: ['opus', 'claude-opus-5-6'],
    names: { opus: 'opus 5.6', 'claude-opus-5-6': 'opus 5.6' } } });
  await app.open(roomView);
  await openSheet();
  expect(options().map((entry) => entry.textContent)).toEqual(['Automatic', 'opus 5.6', '✓opus 5.6']);
});

it.each([['en', 'no GUSTA in this project yet'], ['ko', '이 프로젝트에 아직 GUSTA 없음']])(
  'notes a tool that the project has no GUSTA for and lets it be pressed (%s)', async (language, note) => {
    const room = offered();
    room.tools = room.tools.map((entry) => ({ ...entry, kit: entry.tool !== 'codex' }));
    const { app } = await open({ language, room });
    await app.open(roomView);
    await openSheet();
    const listed = groups()[0].slice(1);
    expect(listed.map((entry) => entry.textContent)).toEqual(['claude', `codex — ${note}`, 'agy']);
    expect(listed.every((entry) => !entry.disabled)).toBe(true);
    await press(listed[1]);
    expect(app.post).toHaveBeenLastCalledWith(ROOM, expect.objectContaining({ choice: { tool: 'codex' } }));
  });
