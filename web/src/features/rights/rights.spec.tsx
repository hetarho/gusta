import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { conversationServer } from '../../api/conversations.fake';
import { HttpError, type Connection, type ServerEvent, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';
import type { ChatFrame } from '../../chat/reduce';

const project = 'sample';
const list = `/api/rooms/${project}/rights`;
const request = {
  id: 'r1', project, kind: 'system-package', reason: 'Needs <b>ffmpeg</b>\nsee https://example.test/',
  at: '2026-01-01T00:00:00.000Z', state: 'waiting', answer: null, words: null, result: null,
};

let server: { requests: object[]; always?: string[]; external?: boolean; commanded?: string[]; holding?: object[] };
let app: Awaited<ReturnType<typeof open>>;

// The harness answers no DELETE, so this spec mounts the client itself.
const externalSession = {
  plane: 'external', state: 'active', language: 'en', lobby: false, minutes: 30,
};

async function open({ failing = false, session = { paired: true, language: 'en' } as object,
  talks = undefined as ReturnType<typeof conversationServer> | undefined } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  let connection!: (state: Connection) => void;
  let deliver!: (event: ServerEvent) => void;
  const get = vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/api/session') return session;
    if (path === '/api/rooms') return [{ id: project, name: 'Sample', state: 'question', status: '' }];
    if (path === list && failing) {
      failing = false;
      throw new HttpError(500, null);
    }
    if (path === list) return server;
    const found = talks?.get(path);
    if (found !== undefined) return found;
    throw new HttpError(404, null);
  });
  const post = vi.fn(async (path: string, body: unknown): Promise<unknown> => talks?.post(path, body as Record<string, unknown>) ?? {});
  const del = vi.fn(async (_path: string): Promise<unknown> => ({}));
  const store = createStore({
    get: get as Transport['get'], post: post as Transport['post'], del: del as Transport['del'],
    events: (_streams, _after, onEvent, onState) => { deliver = onEvent; connection = onState; onState('online'); return () => {}; },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} />));
  await act(async () => store.navigate({ id: project, stream: `room:${project}` }));
  const button = (name: string) => [...host.querySelectorAll('button')]
    .find((element) => element.getAttribute('aria-label') === name || element.querySelector('.pending-button-label')?.textContent === name || element.textContent === name)!;
  let id = 0;
  return {
    host, store, post, del, button,
    click: (name: string) => act(async () => button(name).click()),
    connect: (state: Connection) => act(async () => connection(state)),
    emit: (data: object) => act(async () => deliver({ id: ++id, stream: `room:${project}`, kind: 'rights', data })),
    frame: (data: ChatFrame) => act(async () => deliver({ id: ++id, stream: `room:${project}`, kind: 'frame', data })),
    shown: () => [...host.querySelectorAll('.message-list > *')]
      .map((line) => line.matches('.rights-card') ? `card: ${line.querySelector('.approval-preview')!.textContent}` : line.textContent),
    cards: () => [...host.querySelectorAll('.rights-card')],
    async type(value: string) {
      const field = host.querySelector<HTMLTextAreaElement>('.rights-card textarea')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    },
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

beforeEach(() => { server = { requests: [request], always: [] }; });
afterEach(async () => {
  await app.unmount();
  vi.unstubAllGlobals();
});

const actions = ['Allow once', 'Always allow this kind for this project', 'Refuse'];
const endOf = (id: string, state = 'done') => `Rights request ${id} (system-package): ${state} — Told in the room.`;
const tell = (...texts: string[]) => app.frame({ type: 'history', messages: texts.map((text) => ({ who: 'user', text })) });
const answered = (state: string, extra: object = {}) => ({ ...request, state, answer: 'once', ...extra });

it('shows a waiting request with its kind and reason as text, above the composer', async () => {
  app = await open();
  const [card] = app.cards();
  expect(card.querySelector('.code-chip')!.textContent).toBe('System package');
  expect(card.querySelector('.approval-preview')!.textContent).toBe(request.reason);
  expect(card.querySelector('b, a')).toBeNull();
  expect([...card.querySelectorAll('button')].map((button) => button.textContent)).toEqual(actions);
  expect(card.closest('.chat-scroll')).not.toBeNull();
  expect(app.host.querySelector('.always-allowed')).toBeNull();
});

it.each([
  ['Allow once', { answer: 'once' }],
  ['Always allow this kind for this project', { answer: 'always' }],
  ['Refuse', { answer: 'refuse', words: 'Use the packaged build.' }],
])('sends the answer of %s once and disables the card', async (name, body) => {
  app = await open();
  await app.type(' Use the packaged build. ');
  let finish!: (value: unknown) => void;
  app.post.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await app.click(name);
  expect(actions.map((label) => app.button(label).disabled)).toEqual([true, true, true]);
  expect(app.button(name).getAttribute('aria-busy')).toBe('true');
  expect(app.button(name).querySelector('[role=status]')?.textContent).toContain('In progress');
  await app.click(name);
  expect(app.post).toHaveBeenCalledExactlyOnceWith(`${list}/r1`, body);

  // Still closed until the request's new state arrives.
  await act(async () => finish({}));
  expect(app.button(name).disabled).toBe(true);
  server = { requests: [answered('allowed')], always: [] };
  await app.emit(server.requests[0]);
  expect(app.cards()[0].querySelector('button, textarea')).toBeNull();
  expect(app.cards()[0].querySelector('[role="status"]')!.textContent).toBe('Allowed. The administrator is working on it.');
});

it.each(actions)('draws the other answers faint and %s in full while it is on its way', async (name) => {
  const selector = (tone: string) => readFileSync('src/theme.css', 'utf8')
    .match(new RegExp(`^ *(\\.chat-actions button\\S.*) \\{ @apply ${tone}; \\}$`, 'm'))![1];
  app = await open();
  const drawn = (tone: string) => actions.filter((label) => app.button(label).matches(selector(tone)));
  expect(drawn('opacity-45')).toEqual([]);
  app.post.mockImplementationOnce(() => new Promise(() => {}));
  await app.click(name);
  expect(drawn('opacity-45')).toEqual(actions.filter((label) => label !== name));
  // Without it the disabled style of a primary button would make the pressed one faint too.
  expect(drawn('opacity-100')).toEqual([name]);
});

it('shows the refusal of the server and lets the owner answer again', async () => {
  app = await open();
  app.post.mockRejectedValueOnce(new HttpError(409, { error: 'The request is already answered.' }));
  await app.click('Refuse');
  expect(app.post).toHaveBeenCalledExactlyOnceWith(`${list}/r1`, { answer: 'refuse' });
  expect(app.cards()[0].querySelector('[role="alert"]')!.textContent).toBe('The request is already answered.');
  expect(app.button('Allow once').disabled).toBe(false);
});

it('keeps unfinished requests at the end and shows every finished one where its end is told', async () => {
  server.requests = Array.from({ length: 6 }, (_, at) => ({
    ...request, id: `r${at}`, at: `2026-01-0${at + 1}T00:00:00.000Z`, reason: `reason ${at}`,
    state: at === 0 ? 'waiting' : 'done', answer: at === 0 ? null : 'once', result: at === 0 ? null : 'Ready.',
  })).reverse();
  app = await open();
  const reasons = () => app.cards().map((card) => card.querySelector('.approval-preview')!.textContent);
  expect(reasons()).toEqual(['reason 0']);
  await tell(...[1, 2, 3, 4, 5].map((at) => endOf(`r${at}`)));
  expect(reasons()).toEqual(['reason 1', 'reason 2', 'reason 3', 'reason 4', 'reason 5', 'reason 0']);
});

it.each(['waiting', 'allowed'])('keeps the card of a %s request after the last message', async (state) => {
  server.requests = [{ ...request, state, answer: state === 'waiting' ? null : 'once' }];
  app = await open();
  // Even a message in the form of an end leaves a request that has not ended where it is.
  await tell(endOf('r1'), 'Later message');
  expect(app.cards()).toHaveLength(1);
  const list = app.host.querySelector('.message-list')!;
  expect(list.contains(app.cards()[0])).toBe(false);
  expect(list.compareDocumentPosition(app.cards()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it.each(['refused', 'done', 'failed', 'interrupted'])('shows the card of a %s request in place of the message that tells its end', async (state) => {
  server.requests = [answered(state)];
  app = await open();
  // A retry after a failed turn tells the same end again.
  await tell('Before', endOf('r1', state), 'After', endOf('r1', state));
  expect(app.shown()).toEqual(['Before', `card: ${request.reason}`, 'After', endOf('r1', state)]);
  expect(app.cards()).toHaveLength(1);
  expect(app.cards()[0].getAttribute('aria-label')).toBe('Rights request · System package');
  expect(app.cards()[0].querySelector('[role="status"]')).not.toBeNull();
});

it('moves the card up once its request ends', async () => {
  app = await open();
  await tell('Before');
  server = { requests: [answered('done')], always: [] };
  await app.emit(server.requests[0]);
  await app.frame({ type: 'start', text: endOf('r1') });
  await app.frame({ type: 'answer', text: 'Continuing.' });
  expect(app.shown()).toEqual(['Before', `card: ${request.reason}`, 'Continuing.']);
  expect(app.cards()).toHaveLength(1);
});

it('shows no card for a finished request whose end the conversation does not tell', async () => {
  server.requests = [answered('done')];
  app = await open();
  await tell('Before', 'After');
  expect(app.cards()).toEqual([]);
});

it.each([
  ['names a request the server does not keep', endOf('gone')],
  ['names the request elsewhere than at the start', `See ${endOf('r1')}`],
])('shows as plain text a message that %s', async (_case, text) => {
  server.requests = [answered('done')];
  app = await open();
  await tell(text);
  expect(app.shown()).toEqual([text]);
  expect(app.cards()).toEqual([]);
});

it('shows an end that the coordinator quotes as plain text', async () => {
  server.requests = [answered('done')];
  app = await open();
  await app.frame({ type: 'history', messages: [{ who: 'assistant', text: endOf('r1') }] });
  expect(app.shown()).toEqual([endOf('r1')]);
  expect(app.cards()).toEqual([]);
});

it('shows no card for a request the server allowed by itself', async () => {
  server = { requests: [answered('done', { answer: null, result: 'Ready.' })], always: ['system-package'] };
  app = await open();
  await tell(endOf('r1'));
  expect(app.cards()).toEqual([]);
  expect(app.shown()).toEqual([endOf('r1')]);
  const later = answered('allowed', { id: 'r2', answer: null });
  server = { requests: [...server.requests, later], always: ['system-package'] };
  await app.emit(later);
  expect(app.cards()).toEqual([]);
});

it('shows the outcome of a request the owner always allowed on another device', async () => {
  server = { requests: [answered('done', { answer: 'always', result: 'Ready.' })], always: ['system-package'] };
  app = await open();
  await tell(endOf('r1'));
  expect(app.cards()[0].textContent).toContain('Ready.');
});

it.each([
  ['en', 'interrupted', 'Interrupted by a server restart. The outcome is not known.'],
  ['ko', 'interrupted', '서버가 다시 시작되어 중단됐습니다. 결과를 알 수 없습니다.'],
  ['en', 'failed', 'The administrator could not do it.'],
])('shows in %s the status line of a request that ended as %s, then its result', async (language, state, line) => {
  server = { requests: [answered(state, { result: 'What the server knows.' })], always: [] };
  app = await open({ session: { paired: true, language } });
  await tell(endOf('r1', state));
  const status = app.cards()[0].querySelector('[role="status"]')!;
  expect(status.textContent).toBe(line);
  expect(status.nextElementSibling!.textContent).toBe('What the server knows.');
});

it('withdraws an always-allowed kind once the server confirms', async () => {
  server = { requests: [], always: ['containers', 'network-port'] };
  app = await open();
  const line = app.host.querySelector<HTMLDetailsElement>('.always-allowed')!;
  expect(line.open).toBe(false);
  expect(line.querySelector('summary')!.textContent).toBe('Always allowed (2)');

  app.del.mockRejectedValueOnce(new HttpError(500, { error: 'The server could not finish the request.' }));
  await app.click('Withdraw Containers');
  expect(line.querySelector('[role="alert"]')!.textContent).toBe('The server could not finish the request.');
  expect(line.querySelectorAll('li')).toHaveLength(2);

  let finish!: (value: unknown) => void;
  app.del.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await app.click('Withdraw Containers');
  expect(app.del).toHaveBeenLastCalledWith(`${list}/always/containers`);
  expect(line.querySelectorAll('li')).toHaveLength(2);
  expect(app.button('Withdraw Containers').getAttribute('aria-busy')).toBe('true');
  server = { requests: [], always: ['network-port'] };
  await act(async () => finish({}));
  expect([...line.querySelectorAll('li p')].map((kind) => kind.textContent)).toEqual(['Network port']);

  server = { requests: [], always: [] };
  await app.click('Withdraw Network port');
  expect(app.host.querySelector('.always-allowed')).toBeNull();
});

it('disables every action while the connection is lost', async () => {
  server.always = ['containers'];
  app = await open();
  const all = () => [...actions, 'Withdraw Containers'].map((name) => app.button(name).disabled);
  await app.connect('lost');
  expect(all()).toEqual([true, true, true, true]);
  await app.connect('online');
  expect(all()).toEqual([false, false, false, false]);
});

it('says when the requests cannot be read and reads them again on request', async () => {
  app = await open({ failing: true });
  expect(app.cards()).toEqual([]);
  expect(app.host.querySelector('.chat-scroll [aria-live]')!.textContent).toBe('Could not load the rights requests.');
  await app.click('Try again');
  expect(app.cards()).toHaveLength(1);
  expect(app.host.textContent).not.toContain('Could not load the rights requests.');
});

const markLine = 'Always allow is paused because an external session commanded this room. To end that, close the marked conversations (those the external session used) and start a new one with “New conversation” here.';
const mark = () => app.host.querySelector('.external-mark')?.textContent;

it('says only that a request waits for a trusted device in an external session', async () => {
  // Even a list the server should not send is not shown.
  server = { requests: [request], always: ['containers'], external: true };
  app = await open({ session: externalSession });
  const [card] = app.cards();
  expect(card.querySelector('.code-chip')!.textContent).toBe('System package');
  expect(card.querySelector('.approval-preview')!.textContent).toBe(request.reason);
  expect(card.querySelector('[role="status"]')!.textContent).toBe('Waiting for an answer on a trusted device.');
  expect(card.querySelector('button, textarea')).toBeNull();
  expect(app.host.querySelector('.always-allowed')).toBeNull();
  expect(mark()).toBeUndefined();
});

it('shows a finished card without answer buttons in an external session', async () => {
  server.requests = [answered('refused', { words: 'Not now.' })];
  app = await open({ session: externalSession });
  await tell(endOf('r1', 'refused'));
  expect(app.cards()[0].textContent).toContain('Not now.');
  expect(app.cards()[0].querySelector('button, textarea')).toBeNull();
});

it('shows the mark of a room an external session commanded and keeps the three answers', async () => {
  server.external = true;
  server.always = ['containers'];
  app = await open();
  expect(mark()).toBe(markLine);
  expect([...app.cards()[0].querySelectorAll('button')].map((button) => button.textContent)).toEqual(actions);
});

it('shows neither warning nor sign while nothing is always allowed, and both once something is', async () => {
  const stream = `room:${project}`;
  const talks = conversationServer(['lobby', stream]);
  const first = talks.add(stream, [['First', 'Done']]);
  server = { requests: [], always: [], external: true, commanded: [first], holding: [{ id: first, title: 'First', state: 'idle' }] };
  app = await open({ talks });
  expect(mark()).toBeUndefined();
  expect(app.host.querySelector('.tab-globe')).toBeNull();
  server = { ...server, always: ['containers'] };
  await app.emit({ project, external: true });
  expect(mark()).toBeDefined();
  expect(app.host.querySelectorAll('.tab-globe')).toHaveLength(1);
  expect(app.host.querySelector('.conversation-tab')!.getAttribute('data-external')).toBe('true');
});

const holders = (talks: ReturnType<typeof conversationServer>, stream: string, states: string[]) => {
  const ids = states.map((_state, at) => talks.add(stream, [[`Talk ${at}`, 'Done']]));
  server = { requests: [], always: ['containers'], external: true, commanded: ids,
    holding: ids.map((id, at) => ({ id, title: `Talk ${at}`, state: states[at] })) };
  return ids;
};
const rowTexts = () => [...app.host.querySelectorAll('.toast-holders li')].map((row) => row.textContent);

it('names the holding conversations in the warning and closes them with one press', async () => {
  const stream = `room:${project}`;
  const talks = conversationServer(['lobby', stream]);
  holders(talks, stream, ['idle', 'stopped']);
  app = await open({ talks });
  // The capsule is shown at a press on the coin.
  await act(async () => (app.host.querySelector('.toast-coin') as HTMLElement | null)?.click());
  expect(rowTexts()).toEqual(['Talk 0Resting', 'Talk 1Resting']);
  const end = app.host.querySelector<HTMLButtonElement>('.toast-end')!;
  expect(end.textContent).toBe('Close 2 and start a new one');
  expect(end.disabled).toBe(false);
  await act(async () => { end.click(); await new Promise((done) => setTimeout(done, 20)); });
  const paths = app.post.mock.calls.map(([path, body]) => `${path} ${JSON.stringify(body)}`);
  const opened = paths.filter((entry) => entry.includes('"open":false'));
  expect(opened).toHaveLength(2);
  expect(paths.findIndex((entry) => entry.endsWith('/conversation {}'))).toBeGreaterThan(paths.indexOf(opened[1]));
  server = { ...server, external: false, commanded: [], holding: [] };
  await app.emit({ project, external: false });
  expect(mark()).toBeUndefined();
  expect(app.host.querySelector('.tab-globe')).toBeNull();
});

it('starts no conversation when a close fails and tells it in the warning', async () => {
  const stream = `room:${project}`;
  const talks = conversationServer(['lobby', stream]);
  holders(talks, stream, ['idle', 'idle']);
  app = await open({ talks });
  await act(async () => (app.host.querySelector('.toast-coin') as HTMLElement | null)?.click());
  app.post.mockRejectedValueOnce(new HttpError(500, null));
  await act(async () => { app.host.querySelector<HTMLButtonElement>('.toast-end')!.click(); await new Promise((done) => setTimeout(done, 20)); });
  expect(app.post.mock.calls.some(([path]) => String(path).endsWith('/conversation'))).toBe(false);
  expect(app.host.querySelector('.toast-fail')!.textContent).toBe('Could not finish, so no new conversation was started. Press again.');
  expect(app.host.querySelector('.toast-end')).not.toBeNull();
});

it('dims the button and says what has to happen first while one works or asks', async () => {
  const stream = `room:${project}`;
  const talks = conversationServer(['lobby', stream]);
  holders(talks, stream, ['idle', 'working']);
  app = await open({ talks });
  await act(async () => (app.host.querySelector('.toast-coin') as HTMLElement | null)?.click());
  const end = () => app.host.querySelector<HTMLButtonElement>('.toast-end')!;
  expect(end().disabled).toBe(true);
  expect(end().textContent).toBe('You can close them when the work ends');
  expect(rowTexts()[1]).toBe('Talk 1Working');
  server = { ...server, holding: [{ id: 'x', title: 'Talk 1', state: 'question' }] };
  await app.emit({ project, external: true });
  expect(end().textContent).toBe('You can close them once you answer');
  expect(rowTexts()).toEqual(['Talk 1Needs an answer']);
});

it('keeps the earlier line without list or button when the server sends no holding', async () => {
  server = { requests: [], always: ['containers'], external: true };
  app = await open();
  expect(mark()).toBe(markLine);
  expect(app.host.querySelector('.toast-holders, .toast-end')).toBeNull();
});

it('shows an external session none of it', async () => {
  server = { requests: [], always: ['containers'], external: true, commanded: ['a'], holding: [{ id: 'a', title: 'A', state: 'idle' }] };
  app = await open({ session: externalSession });
  expect(mark()).toBeUndefined();
  expect(app.host.querySelector('.tab-globe, .toast-end')).toBeNull();
});

it('shows no line in a room without the mark', async () => {
  server.external = false;
  app = await open();
  expect(mark()).toBeUndefined();
});

it('follows the rights events of the mark without a reload', async () => {
  server = { requests: [], always: ['containers'], external: false };
  app = await open();
  server = { ...server, external: true };
  await app.emit({ project, external: true });
  expect(mark()).toBe(markLine);
  server = { ...server, external: false };
  await app.emit({ project, external: false });
  expect(mark()).toBeUndefined();
});

it('keeps a card in the conversation it names and the allowed list in the room', async () => {
  const stream = `room:${project}`;
  const talks = conversationServer(['lobby', stream]);
  const first = talks.add(stream, [['First', 'Done']]);
  const second = talks.add(stream, [['Second', 'Done']]);
  server = { always: ['containers'], requests: [
    { ...request, conversation: first },
    { ...request, id: 'r2', reason: 'Second', conversation: second, state: 'done', answer: 'once' },
  ] };
  app = await open({ talks });
  const reasons = () => app.cards().map((card) => card.querySelector('.approval-preview')!.textContent);
  const show = (id: string) => act(async () => app.store.showConversation(stream, id));
  for (const [id, expected] of [[first, [request.reason]], [second, []], [first, [request.reason]]] as const) {
    await show(id);
    expect(reasons()).toEqual(expected);
    expect(app.host.querySelector('.always-allowed summary')!.textContent).toContain('1');
  }
});
