import { act } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { HttpError } from '../../api/transport';
import { conversationServer } from '../../api/conversations.fake';
import { mount, project } from '../../test/harness';

const ROOMS = '/api/rooms';
const KIT = '/api/rooms/sample/kit';
const older = { state: 'older', installed: '1.2.0', server: '1.3.0' };
const missing = { state: 'missing', installed: null, server: '1.3.0' };
const current = { state: 'current', installed: '1.3.0', server: '1.3.0' };
const OLDER = 'This project’s GUSTA 1.2.0 is older than the server’s 1.3.0.';
const MISSING = 'GUSTA is not installed in this project.';
const WORKING = 'A turn or a run works in this room. When it has ended, an update runs by itself and an install can be pressed.';
const change = (state: string, more: object = {}) => ({ state, action: 'update', from: '1.2.0', to: '1.3.0', ...more });
const roomWith = (kit: object, state = 'idle') => ({ ...project, state, status: '', kit });

let answers: Record<string, unknown>;
let app: Awaited<ReturnType<typeof mount>> | undefined;
beforeEach(() => { answers = { [ROOMS]: [roomWith(older)], [KIT]: { state: 'idle' } }; });
afterEach(async () => {
  await app?.unmount();
  app = undefined;
});

async function open(options: Parameters<typeof mount>[0] = {}) {
  app = await mount({ answers, ...options });
  await app.open();
  return app;
}

const card = () => app!.host.querySelector('section[aria-label="GUSTA"]');
const cardButtons = () => [...card()!.querySelectorAll('button')];
const draft = () => app!.host.querySelector<HTMLTextAreaElement>('#draft');
const yammy = () => app!.host.querySelector<HTMLButtonElement>('.yammy-button')!;
const described = (element: Element) => document.getElementById(element.getAttribute('aria-describedby') ?? '')?.textContent;
const press = (button: HTMLButtonElement) => act(async () => button.click());
/** The server changes its rooms and tells it. */
async function rooms(kit: object, state = 'idle') {
  answers[ROOMS] = [roomWith(kit, state)];
  await app!.emit({ stream: 'lobby', kind: 'rooms', data: null });
}
/** The server changes its record of the change and tells it on the system stream. */
async function report(data: object) {
  answers[KIT] = data;
  await app!.emit({ stream: 'system', kind: 'kit' as 'owner', data: { id: 'sample', ...data } });
}
it.each([['older', older, OLDER, 'Update'], ['missing', missing, MISSING, 'Install']])(
  'puts a card with one button in the place of the input box of a room whose GUSTA is %s', async (_state, kit, reason, action) => {
    answers[ROOMS] = [roomWith(kit)];
    await open();
    await app!.frame({ type: 'start', text: 'What was said before' });
    await app!.frame({ type: 'answer', text: 'An earlier answer' });
    expect(draft()).toBeNull();
    expect(card()!.textContent).toContain(reason);
    expect(cardButtons().map((button) => button.textContent)).toEqual([action]);
    expect(cardButtons()[0].disabled).toBe(false);
    expect(app!.host.textContent).toContain('An earlier answer');
    for (const view of ['Sketch', 'Status']) {
      expect(app!.button(view)!.disabled).toBe(false);
      await app!.click(view);
      expect(app!.button(view)!.getAttribute('aria-pressed')).toBe('true');
    }
  });

it('dims the Yammy button and the header’s new conversation with the same reason', async () => {
  await open();
  expect(yammy().getAttribute('aria-disabled')).toBe('true');
  expect(described(yammy())).toBe(OLDER);
  const button = app!.button('New conversation')!;
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(described(button)).toBe(OLDER);
  await press(button);
  expect(app!.post).not.toHaveBeenCalled();
});

it('dims the card’s button with the reason while the room works and leaves a working turn its Stop', async () => {
  answers[ROOMS] = [roomWith(older, 'working')];
  await open();
  await app!.frame({ type: 'start', text: 'Go on' });
  const [button] = cardButtons();
  expect(button.disabled).toBe(true);
  expect(described(button)).toBe(WORKING);
  await app!.click('Stop');
  expect(app!.frames()).toContainEqual(expect.objectContaining({ type: 'interrupt' }));

  await app!.frame({ type: 'answer', text: 'Done' });
  await rooms(older);
  expect(cardButtons()[0].disabled).toBe(false);
  expect(card()!.textContent).not.toContain(WORKING);
  expect(app!.button('Stop')).toBeUndefined();
});

it('leaves the button to the owner while a Yammy run waits for the update', async () => {
  // The server tells such a room as idle, with the run that waits.
  answers[ROOMS] = [{ ...roomWith(older), yammy: { conversation: 'waits', deadline: '2030-01-01T00:00:00.000Z', step: 'planning' } }];
  answers[KIT] = change('failed', { error: 'Nothing was changed.' });
  await open();
  expect(cardButtons().map(({ textContent, disabled }) => [textContent, disabled])).toEqual([['Update', false]]);
  expect(card()!.textContent).not.toContain(WORKING);
});

it('shows that the update runs, then what changed, and gives the input box back', async () => {
  await open();
  let answer!: () => void;
  app!.post.mockImplementationOnce(() => new Promise((resolve) => {
    answer = () => {
      answers[ROOMS] = [roomWith(current)];
      answers[KIT] = change('done', { commit: '0123456789abcdef', publish: 'published' });
      resolve(answers[KIT]);
    };
  }));
  const [button] = cardButtons();
  await press(button);
  expect(button.disabled).toBe(true);
  expect(button.textContent).toContain('In progress');
  expect(card()!.querySelector('[role="progressbar"]')!.getAttribute('aria-label')).toBe('Updating GUSTA');
  await press(button);
  await report(change('running'));
  await act(async () => answer());
  expect(app!.post.mock.calls).toEqual([[KIT, {}]]);
  expect(draft()).not.toBeNull();
  expect(card()!.textContent).toContain('Updated GUSTA from 1.2.0 to 1.3.0.');
  expect(card()!.textContent).toContain('Commit 01234567 holds GUSTA’s own files.');
  expect(card()!.textContent).toContain('The commit was published.');
  expect(yammy().getAttribute('aria-disabled')).toBeNull();
  await app!.click('Close');
  expect(card()).toBeNull();
});

it('shows why the update failed and keeps the button', async () => {
  await open();
  app!.post.mockImplementationOnce(async () => {
    answers[KIT] = change('failed', { error: 'Nothing was changed. A step failed: no space' });
    throw new HttpError(424, { error: 'Nothing was changed. A step failed: no space', reason: 'failed', files: [] });
  });
  await press(cardButtons()[0]);
  expect(card()!.querySelector('[role="alert"]')!.textContent).toBe('Nothing was changed. A step failed: no space');
  expect(cardButtons().map((button) => button.textContent)).toEqual(['Update']);
  expect(cardButtons()[0].disabled).toBe(false);
  expect(draft()).toBeNull();

  // A refusal before anything started leaves the server's record, and its own reason is shown.
  app!.post.mockImplementationOnce(async () => { throw new HttpError(409, { error: 'A turn or a run works in this room.' }); });
  await press(cardButtons()[0]);
  expect(card()!.querySelector('[role="alert"]')!.textContent).toBe('A turn or a run works in this room.');
});

it('shows an update that the server runs by itself, and gives the input box back at its end', async () => {
  answers[ROOMS] = [roomWith(older, 'working')];
  await open();
  await rooms(older);
  await report(change('running'));
  expect(card()!.querySelector('[role="progressbar"]')!.getAttribute('aria-label')).toBe('Updating GUSTA');
  expect(cardButtons()[0].disabled).toBe(true);
  expect(draft()).toBeNull();
  await report(change('done', { publish: 'published' }));
  await rooms(current);
  expect(draft()).not.toBeNull();
  expect(card()!.textContent).toContain('Updated GUSTA from 1.2.0 to 1.3.0.');
  expect(app!.post).not.toHaveBeenCalled();
});

it('shows why an update that the server ran by itself failed, with the button', async () => {
  await open();
  await report(change('running'));
  await report(change('failed', { error: 'Nothing was changed. Commit AGENTS.md first.' }));
  expect(card()!.querySelector('[role="alert"]')!.textContent).toBe('Nothing was changed. Commit AGENTS.md first.');
  expect(cardButtons().map((button) => button.textContent)).toEqual(['Update']);
  expect(cardButtons()[0].disabled).toBe(false);
  expect(app!.post).not.toHaveBeenCalled();
});

const REFUSED = 'The land branch was not reached.';
const HELD = 'The land branch has the update.';
it.each([
  ['en', 'committed', undefined, HELD],
  ['ko', 'committed', undefined, '반영 브랜치에도 업데이트가 들어갔습니다.'],
  ['en', 'refused', 'Commit <b>README.md</b> first.', REFUSED],
  ['ko', 'refused', 'Commit <b>README.md</b> first.', '반영 브랜치에는 전달하지 못했습니다.'],
  ['en', 'same', undefined, undefined],
  ['en', null, undefined, undefined],
] as const)('says in %s what the land branch got: %s', async (language, land, landDetail, line) => {
  await open({ language });
  answers[ROOMS] = [roomWith(current)];
  await report(change('running'));
  await report(change('done', { publish: 'off', land, landDetail }));
  await rooms(current);
  const text = card()!.textContent!;
  if (line) expect(text).toContain(line);
  else expect(text).not.toMatch(/land branch/i);
  if (landDetail) expect(text).toContain(landDetail);
  expect(card()!.querySelector('b')).toBeNull();
  expect(draft()).not.toBeNull();
});

/** The lines of the card after an update that ended with `data`. */
async function changed(data: object, language: 'en' | 'ko' = 'en') {
  answers[ROOMS] = [roomWith(current)];
  await open({ language });
  await report(change('running'));
  await report(change('done', data));
  return [...card()!.querySelectorAll('[role="status"] p')].slice(1).map((line) => line.textContent);
}
const GIT = 'remote rejected <b>main</b> (hook declined)';

it.each([
  ['en', 'published', ['The commit was published.'], ['The land branch has the update, and it was published.']],
  ['en', 'off', ['The commit is not on the remote. This project has no remote.'],
    ['The land branch has the update, but it is not on the remote. This project has no remote.']],
  ['en', 'absent', ['The commit is not on the remote. Its branch is not on the remote.'],
    ['The land branch has the update, but it is not on the remote. Its branch is not on the remote.']],
  ['en', 'apart', ['The commit is not on the remote. Its branch and the remote differ in other commits too.'],
    ['The land branch has the update, but it is not on the remote. Its branch and the remote differ in other commits too.']],
  ['en', 'failed', ['The commit is not on the remote. The remote refused it or could not be reached.', GIT],
    ['The land branch has the update, but it is not on the remote. The remote refused it or could not be reached.', GIT]],
  ['ko', 'published', ['커밋을 원격에 올렸습니다.'], ['반영 브랜치에도 업데이트가 들어갔고 원격에 올렸습니다.']],
  ['ko', 'off', ['커밋이 원격에는 없습니다. 이 프로젝트에는 원격 저장소가 없습니다.'],
    ['반영 브랜치에도 업데이트가 들어갔지만 원격에는 없습니다. 이 프로젝트에는 원격 저장소가 없습니다.']],
  ['ko', 'absent', ['커밋이 원격에는 없습니다. 이 커밋의 브랜치가 원격에 없습니다.'],
    ['반영 브랜치에도 업데이트가 들어갔지만 원격에는 없습니다. 이 커밋의 브랜치가 원격에 없습니다.']],
  ['ko', 'apart', ['커밋이 원격에는 없습니다. 원격과 다른 커밋이 더 있어 올리지 않았습니다.'],
    ['반영 브랜치에도 업데이트가 들어갔지만 원격에는 없습니다. 원격과 다른 커밋이 더 있어 올리지 않았습니다.']],
  ['ko', 'failed', ['커밋이 원격에는 없습니다. 원격이 거절했거나 연결되지 않았습니다.', GIT],
    ['반영 브랜치에도 업데이트가 들어갔지만 원격에는 없습니다. 원격이 거절했거나 연결되지 않았습니다.', GIT]],
  // A value of a newer server says nothing of publishing.
  ['en', 'later', [], ['The land branch has the update.']],
] as const)('says in %s for each commit whether it was published: %s', async (language, value, folder, land) => {
  const detail = value === 'failed' ? GIT : undefined;
  // Each commit has its own answer: the other one was published.
  const published = { publish: 'published', land: 'committed', landPublish: 'published' };
  const [folderPublished, landPublished] = await changed(published, language);
  await app!.unmount();
  expect(await changed({ ...published, publish: value, publishDetail: detail }, language)).toEqual([...folder, landPublished]);
  await app!.unmount();
  expect(await changed({ ...published, landPublish: value, landPublishDetail: detail }, language)).toEqual([folderPublished, ...land]);
  expect(card()!.querySelector('b')).toBeNull();
  await app!.unmount();
  // A folder on the land branch has one commit and one line on it.
  expect(await changed({ publish: value, publishDetail: detail, land: null }, language)).toEqual(folder);
});

it('follows an install that another device started, and takes no old one for news', async () => {
  answers[ROOMS] = [roomWith(current)];
  await open();
  // The journal replays what ended long ago.
  await report(change('done'));
  expect(card()).toBeNull();

  await rooms(missing);
  await report(change('running', { action: 'install', from: null }));
  expect(cardButtons()[0].disabled).toBe(true);
  expect(card()!.querySelector('[role="progressbar"]')!.getAttribute('aria-label')).toBe('Installing GUSTA');
  await report(change('done', { action: 'install', from: null, publish: 'off' }));
  await rooms(current);
  expect(card()!.textContent).toContain('Installed GUSTA 1.3.0.');
  expect(card()!.textContent).toContain('The commit is not on the remote. This project has no remote.');
  expect(draft()).not.toBeNull();
});

it('says that the server is behind a newer GUSTA and holds nothing', async () => {
  answers[ROOMS] = [roomWith({ state: 'newer', installed: '1.4.0', server: '1.3.0' })];
  await open();
  expect(app!.host.textContent).toContain('The server is behind: it runs GUSTA 1.3.0, this project has 1.4.0.');
  expect(card()).toBeNull();
  expect(draft()).not.toBeNull();
  expect(yammy().getAttribute('aria-disabled')).toBeNull();
  expect(app!.button('New conversation')!.getAttribute('aria-disabled')).toBeNull();
});

it('marks a held room on home beside its other state', async () => {
  answers[ROOMS] = [
    roomWith(older, 'working'),
    { id: 'bare', name: 'Bare project', state: 'idle', status: '', kit: missing },
    { id: 'fine', name: 'Fine project', state: 'idle', status: '', kit: current },
  ];
  app = await mount({ answers });
  const row = (name: string) => [...app!.host.querySelectorAll('.room-row')]
    .find((element) => element.querySelector('strong')!.textContent === name)!;
  expect(row('Sample project').querySelector('.kit-mark')!.textContent).toBe('Update');
  expect(row('Sample project').querySelector('small')!.textContent).toBe('Working');
  expect(row('Bare project').querySelector('.kit-mark')!.textContent).toBe('Install');
  expect(row('Fine project').querySelector('.kit-mark')).toBeNull();
});

it('shows an external session the card without its button and nothing to send with', async () => {
  answers['/api/session'] = { plane: 'external', state: 'active', projects: [project], lobby: false, minutes: 30, language: 'en' };
  await open();
  expect(card()!.textContent).toContain(OLDER);
  expect(card()!.textContent).toContain('A trusted device can install or update it.');
  expect(cardButtons()).toEqual([]);
  expect(draft()).toBeNull();
  await report(change('running'));
  expect(app!.get.mock.calls.map(([path]) => path)).not.toContain(KIT);
});

// A conversation whose tool the project has no GUSTA for: the card above the input box.
const NO_KIT = 'This project has no GUSTA for codex.';
const INSTALL = 'Install for codex';
const installed = { state: 'done', action: 'install', from: '1.3.0', to: '1.3.0', tool: 'codex' };
const sends = () => app!.frames().filter((body) => (body as { type?: string } | null)?.type === 'send');
const sendButton = () => app!.host.querySelector<HTMLButtonElement>('.composer .tool-send')!;
/** The server refuses the next message for the tool, and answers the install as told. */
function lackTool(kitAnswer: () => Promise<unknown> = async () => installed, refusals = 1) {
  app!.post.mockImplementation(async (path, body) => {
    if ((body as { type?: string } | null)?.type === 'send' && refusals-- > 0) {
      throw new HttpError(409, { error: 'The project has no GUSTA for codex.', reason: 'tool-kit', tool: 'codex', state: 'idle', status: '' });
    }
    return path === KIT ? kitAnswer() : {};
  });
}
async function refusedMessage(text = 'Build the page', options: Parameters<typeof mount>[0] = {}, kitAnswer?: () => Promise<unknown>) {
  answers[ROOMS] = options.answers?.[ROOMS] ?? [roomWith(current)];
  await open(options);
  lackTool(kitAnswer);
  await app!.type('#draft', text);
  await press(sendButton());
}

it.each([['en', NO_KIT, INSTALL], ['ko', '이 프로젝트에는 codex용 GUSTA가 없습니다.', 'codex용 설치']] as const)(
  'puts a card with one button above the input box when a message is refused for a tool without GUSTA (%s)', async (language, reason, action) => {
    await refusedMessage('Build the page', { language });
    expect(card()!.textContent).toContain(reason);
    expect(cardButtons().map((button) => button.textContent)).toEqual([action]);
    expect(cardButtons()[0].disabled).toBe(false);
    expect(draft()!.value).toBe('Build the page');
    expect(app!.host.querySelector<HTMLButtonElement>('.composer .model-control')!.disabled).toBe(false);
    expect(card()!.compareDocumentPosition(draft()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sends()).toHaveLength(1);
  });

it('shows at once that the install runs, then sends what stands in the input box by itself', async () => {
  let done!: (value: unknown) => void;
  await refusedMessage('Build the page', {}, () => new Promise((resolve) => { done = resolve; }));
  await app!.type('#draft', 'Build the page, with a footer');
  await press(cardButtons()[0]);
  expect(app!.post).toHaveBeenCalledWith(KIT, { tool: 'codex' });
  expect(card()!.querySelector('[role="status"]')!.textContent).toContain('Installing GUSTA for codex');
  expect(cardButtons()[0].disabled).toBe(true);
  expect(sends()).toHaveLength(1);

  await act(async () => done(installed));
  expect(card()).toBeNull();
  expect(sends()).toEqual([expect.anything(), { type: 'send', text: 'Build the page, with a footer' }]);
  expect(draft()!.value).toBe('');
});

it('sends nothing after the install when the input box is empty', async () => {
  await refusedMessage();
  await app!.type('#draft', '');
  await press(cardButtons()[0]);
  expect(card()).toBeNull();
  expect(sends()).toHaveLength(1);
});

it('says why the install for the tool failed, keeps the message and takes another press', async () => {
  const reason = 'Nothing was changed. These files have changes that are not committed: AGENTS.md. Commit or undo them first.';
  let fails = true;
  await refusedMessage('Build the page', {}, async () => {
    if (fails) throw new HttpError(409, { error: reason, reason: 'uncommitted', files: ['AGENTS.md'] });
    return installed;
  });
  await press(cardButtons()[0]);
  expect(card()!.querySelector('[role="alert"]')!.textContent).toBe(reason);
  expect(draft()!.value).toBe('Build the page');
  expect(sends()).toHaveLength(1);
  expect(cardButtons().map((button) => button.textContent)).toEqual([INSTALL]);
  expect(cardButtons()[0].disabled).toBe(false);

  fails = false;
  await press(cardButtons()[0]);
  expect(card()).toBeNull();
  expect(sends()).toHaveLength(2);
});

it('keeps the message and says why when the install did not reach the land branch', async () => {
  const landDetail = 'The land branch develop has changes that are not committed: AGENTS.md.';
  await refusedMessage('Build the page', {}, async () => ({ ...installed, land: 'refused', landDetail }));
  await press(cardButtons()[0]);
  expect(card()!.querySelector('[role="alert"]')!.textContent).toBe(`The land branch was not reached.\n${landDetail}`);
  expect(draft()!.value).toBe('Build the page');
  expect(sends()).toHaveLength(1);
  expect(cardButtons().map((button) => button.textContent)).toEqual([INSTALL]);
});

const sendAlerts = () => [...app!.host.querySelectorAll('[role="alert"]')]
  .filter((element) => !card()?.contains(element)).map((element) => element.textContent);

it('does not bring the tool refusal back when the card leaves', async () => {
  await refusedMessage();
  expect(sendAlerts()).toEqual([]);
  await app!.type('#draft', '');
  await press(cardButtons()[0]);
  expect(card()).toBeNull();
  expect(sendAlerts()).toEqual([]);
});

it('shows another send error beside the card', async () => {
  await refusedMessage();
  app!.post.mockImplementation(async (path, body) => {
    if ((body as { type?: string } | null)?.type === 'send') throw new HttpError(409, { error: 'Busy' });
    return path === KIT ? installed : {};
  });
  await press(sendButton());
  expect(card()).not.toBeNull();
  expect(sendAlerts()).toEqual(['Busy']);
});

it('dims the install for the tool with the reason while the room works', async () => {
  await refusedMessage();
  await rooms(current, 'working');
  const [button] = cardButtons();
  expect(button.disabled).toBe(true);
  expect(described(button)).toBe(WORKING);
  await rooms(current);
  expect(cardButtons()[0].disabled).toBe(false);
  expect(cardButtons()[0].getAttribute('aria-describedby')).toBeNull();
});

it('has no button for the tool where the server is behind the project’s GUSTA', async () => {
  const newer = { state: 'newer', installed: '1.4.0', server: '1.3.0' };
  await refusedMessage('Build the page', { answers: { ...answers, [ROOMS]: [roomWith(newer)] } });
  expect(card()!.textContent).toContain(NO_KIT);
  expect(card()!.textContent).toContain('The server is behind: it runs GUSTA 1.3.0, this project has 1.4.0.');
  expect(cardButtons()).toEqual([]);
  expect(draft()!.value).toBe('Build the page');
});

it('takes the card away when the owner chooses another tool for the conversation', async () => {
  await refusedMessage();
  // A model of the same tool leaves it.
  await act(async () => app!.store.chooseModel('room:sample', 'codex', 'model-small'));
  expect(card()).not.toBeNull();
  await act(async () => app!.store.chooseModel('room:sample', 'claude'));
  expect(card()).toBeNull();
  expect(draft()!.value).toBe('Build the page');
});

it('shows an external session no card for the tool', async () => {
  answers['/api/session'] = { plane: 'external', state: 'active', projects: [project], lobby: false, minutes: 30, language: 'en' };
  await refusedMessage();
  expect(card()).toBeNull();
  expect(draft()!.value).toBe('Build the page');
});

it('keeps the card to the conversation whose message was refused', async () => {
  const server = conversationServer(['lobby', 'room:sample']);
  const first = server.add('room:sample', [['First', 'Done']]);
  const second = server.add('room:sample', [['Second', 'Done']]);
  answers[ROOMS] = [roomWith(current)];
  for (const path of ['/api/lobby/conversations?open=1', '/api/rooms/sample/conversations?open=1',
    `/api/rooms/sample/conversations/${first}`, `/api/rooms/sample/conversations/${second}`]) answers[path] = server.get(path);
  await open();
  const show = (id: string) => act(async () => app!.store.showConversation('room:sample', id));
  await show(first);
  lackTool();
  await app!.type('#draft', 'Build the page');
  await press(sendButton());
  expect(card()!.textContent).toContain(NO_KIT);

  await show(second);
  expect(card()).toBeNull();
  await app!.type('#draft', 'Another task');
  await press(sendButton());
  expect(card()).toBeNull();
  expect(sends().at(-1)).toEqual(expect.objectContaining({ type: 'send', text: 'Another task' }));
  await show(first);
  expect(card()!.textContent).toContain(NO_KIT);
  expect(draft()!.value).toBe('Build the page');
});

it('shows no card of what changed for an install for a tool that another device ran', async () => {
  answers[ROOMS] = [roomWith(current)];
  await open();
  await report({ ...installed, state: 'running' });
  await report(installed);
  expect(card()).toBeNull();
  expect(draft()).not.toBeNull();
});
