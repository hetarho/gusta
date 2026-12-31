// The header of an omakase room and the line of its work above the input box (WEB-68).
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import fixture from '../../api/__fixtures__/omakase.json';
import { conversationServer } from '../../api/conversations.fake';
import { HttpError, lobbyStream, type Connection, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';
import { t } from '../../i18n/strings';

const ROOM = { stream: 'room:sample', id: 'sample' };
const path = (answer: string) => `/api/rooms/sample/omakase/${answer}`;
let close: (() => Promise<void>) | undefined;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-01-01T00:00:00.000Z') }); });
afterEach(async () => {
  await close?.();
  close = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Omakase = (typeof fixture.rooms)['building'] | (typeof fixture.rooms)['waiting'];
async function mount(first: Omakase, { language = 'en', external = false } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const server = conversationServer([lobbyStream, ROOM.stream]);
  const conversation = server.add(ROOM.stream, [['First', 'Done']]);
  // Each step of the work is a proposal of a Yammy run in a conversation of its own.
  const yammy = { conversation, deadline: '2030-01-01T01:00:00.000Z', step: 'sketching' };
  const room = { id: 'sample', name: 'omakase-ab12cd', state: 'working', status: '', yammy, omakase: first as Omakase | null };
  const posts: { path: string; answer: () => Promise<void>; fail: (error: unknown) => Promise<void> }[] = [];
  let connect: (state: Connection) => void = () => {};
  const get = (async (asked: string) => {
    if (asked === '/api/session') return external
      ? { plane: 'external', state: 'active', language, projects: 'all', lobby: false, minutes: 60 } : { paired: true, language };
    if (asked === '/api/rooms') return [{ ...room }];
    if (asked === '/api/notices') return [];
    const answer = server.get(asked);
    if (answer === undefined) throw new HttpError(404, null);
    return answer;
  }) as Transport['get'];
  const post = ((asked: string, body: Record<string, unknown>) => !asked.includes('/omakase/')
    ? Promise.resolve(server.post(asked, body) ?? null)
    : new Promise<unknown>((resolve, reject) => {
      posts.push({ path: asked, answer: () => act(async () => resolve({})), fail: (error) => act(async () => reject(error)) });
    })) as Transport['post'];
  const store = createStore({
    get, post, del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => { connect = onState; server.listen(onEvent, onState); return () => {}; },
  });
  const initialHistory = window.history.state;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} calls={{ get, post }} />));
  await act(async () => store.navigate(ROOM));
  close = async () => {
    await act(async () => root.unmount());
    host.remove();
    window.history.replaceState(initialHistory, '');
  };
  const line = () => host.querySelector<HTMLElement>('.chat-input .omakase-line');
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const buttons = (within: Element | null) => [...within?.querySelectorAll('button') ?? []];
  return {
    host, posts, line, dialog,
    header: () => host.querySelector<HTMLElement>('.conversation-heading')!,
    names: () => buttons(line()).map((button) => button.textContent),
    words: () => [...line()!.querySelectorAll('strong, p')].map((part) => part.textContent),
    press: (name: string) => act(async () => buttons(dialog() ?? line())
      .find((button) => (button.querySelector('.pending-button-label') ?? button).textContent === name)!.click()),
    tell: (omakase: Omakase | null) => act(async () => {
      room.omakase = omakase;
      server.tell('lobby', 'rooms', { id: 'sample' });
    }),
    connection: (state: Connection) => act(async () => connect(state)),
  };
}

it('marks the header with the word and the settled name, until the owner has taken over', async () => {
  const app = await mount(fixture.rooms.discussing);
  const heading = () => [app.header().dataset.mark, app.header().querySelector('h1')!.textContent, app.header().querySelector('.tab-word')?.textContent];
  expect(heading()).toEqual(['omakase', 'Choosing a name', 'Omakase']);
  await app.tell(fixture.rooms.building);
  expect(heading()).toEqual(['omakase', 'omakase-ab12cd', 'Omakase']);
  await app.tell(null);
  expect(heading()).toEqual([undefined, 'omakase-ab12cd', undefined]);
  expect(app.line()).toBeNull();
  expect(app.host.querySelector('.run-band')).not.toBeNull();
});

it('stands alone in place of Yammy now and of the band of a run, with the step and the time left', async () => {
  const app = await mount(fixture.rooms.building);
  expect(app.words()).toEqual(['Building', '3d left']);
  expect(app.names()).toEqual(['Stop', 'Take over']);
  expect(app.host.querySelectorAll('.run-band')).toHaveLength(1);
  expect(app.host.querySelector('.yammy-button')).toBeNull();
  await app.tell({ ...fixture.rooms.building, deadline: '2030-01-03T04:30:00.000Z' });
  expect(app.words()).toEqual(['Building', '2d 4h left']);
  await app.tell({ ...fixture.rooms.building, deadline: '2030-01-01T23:30:00.000Z' });
  expect(app.words()).toEqual(['Building', '23h 30m left']);
  await app.tell(fixture.rooms.resting);
  expect(app.names()).toEqual(['Go on', 'Take over']);
  await app.tell(fixture.rooms.asking);
  expect(app.words()).toEqual(['Waiting for your answer']);
  expect(app.names()).toEqual([]);
});

it('says until when it waits for a limit', async () => {
  const app = await mount(fixture.rooms.waiting, { language: 'ko' });
  const [step, detail] = app.words();
  expect(step).toBe(t('ko', 'omakaseWaiting'));
  expect(detail).toMatch(/\d+:00까지 · 3일 남음$/);
});

it('sends one Stop for one press and shows why it was refused', async () => {
  const app = await mount(fixture.rooms.building);
  await app.press('Stop');
  await app.press('Take over');
  expect(app.dialog()).toBeNull();
  expect(app.posts.map((post) => post.path)).toEqual([path('stop')]);
  expect(app.words()[0]).toBe('Stopping');
  await app.posts[0]!.fail(new HttpError(409, { error: 'It has ended already.' }));
  expect(app.line()!.querySelector('[role="alert"]')!.textContent).toBe('It has ended already.');
  await app.tell(fixture.rooms.resting);
  await app.press('Go on');
  expect(app.posts[1]!.path).toBe(path('go-on'));
  // A press whose answer is lost holds nothing once the connection is back.
  await app.connection('lost');
  await app.connection('online');
  await app.press('Go on');
  expect(app.posts).toHaveLength(3);
});

it('takes over only after a yes, also in an external session, and keeps the colour until the server has confirmed', async () => {
  const app = await mount(fixture.rooms.building, { external: true });
  expect(app.header().querySelector('p')!.textContent).toBe('Building · 1/3 features');
  await app.press('Take over');
  expect(app.dialog()!.textContent).toContain('What has not landed stays on its branches.');
  expect(app.posts).toEqual([]);
  await app.press('Cancel');
  await app.press('Take over');
  await app.press('Take over');
  expect(app.posts.map((post) => post.path)).toEqual([path('take')]);
  expect(app.header().dataset.mark).toBe('omakase');
  await app.posts[0]!.answer();
  expect(app.dialog()).toBeNull();
  await app.tell(null);
  expect(app.header().dataset.mark).toBeUndefined();
});
