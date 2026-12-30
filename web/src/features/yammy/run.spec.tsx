// The conversation of a run that Yammy now starts, on a server that keeps several conversations (WEB-28, WEB-64).
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { conversationServer } from '../../api/conversations.fake';
import { HttpError, lobbyStream, type Transport, type YammyNow } from '../../api/transport';
import { createStore } from '../../app/store';
import { clockLabel } from '../../i18n/strings';

const ROOM = { stream: 'room:sample', id: 'sample' };
let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
  vi.unstubAllGlobals();
});

async function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const server = conversationServer([lobbyStream, ROOM.stream]);
  const talk = server.add(ROOM.stream, [['First', 'Done']]);
  const room = {
    id: 'sample', name: 'Sample project', state: 'idle', status: '',
    yammy: null as YammyNow | null, yammyRuns: undefined as YammyNow[] | undefined,
  };
  const tellRoom = (yammy: YammyNow | null) => {
    room.yammy = yammy;
    server.tell('lobby', 'rooms', { id: 'sample' });
  };
  const tellRuns = (runs: YammyNow[]) => {
    room.yammyRuns = runs;
    tellRoom(runs.at(-1) ?? null);
  };
  const add = () => {
    const id = server.add(ROOM.stream);
    server.change(ROOM.stream, id, { mark: 'yammy' });
    return id;
  };
  let run = '';
  const start = () => {
    run = add();
    tellRoom({ conversation: run, deadline: '2030-01-01T00:00:00.000Z', step: 'sketching' });
    return run;
  };
  // Holds the answer of the start route while it is set.
  const hold: { answer?: () => void; on: boolean } = { on: false };
  const posts: [string, Record<string, unknown>][] = [];
  const store = createStore({
    get: (async (path: string) => {
      if (path === '/api/session') return { paired: true, language: 'en' };
      if (path === '/api/rooms') return [{ ...room }];
      if (path === '/api/notices') return [];
      const answer = server.get(path);
      if (answer === undefined) throw new HttpError(404, null);
      return answer;
    }) as Transport['get'],
    post: (async (path: string, body: Record<string, unknown>) => {
      posts.push([path, body]);
      if (path === '/api/rooms/sample/yammy') {
        if (hold.on) await new Promise<void>((resolve) => { hold.answer = resolve; });
        return server.get(`/api/rooms/sample/conversations/${start()}`);
      }
      if (body.type === 'setup') {
        server.say(ROOM.stream, body.conversation as string, { type: 'setup', request: body.request as number,
          result: { levels: ['ux'], yammyLevel: 'ux', yammyHours: '2' } } as Parameters<typeof server.say>[2]);
      }
      if (body.type === 'send' && body.text === '/gusta-yammy speed') {
        start();
        return { state: 'idle', status: '', yammy: room.yammy };
      }
      return server.post(path, body) ?? null;
    }) as Transport['post'],
    del: async () => { throw new HttpError(404, null); },
    events: (_streams, _after, onEvent, onState) => { server.listen(onEvent, onState); return () => {}; },
  });
  const initialHistory = window.history.state;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<App store={store} />));
  await act(async () => store.navigate(ROOM));
  close = async () => {
    await act(async () => root.unmount());
    host.remove();
    window.history.replaceState(initialHistory, '');
  };
  const press = (name: string) => act(async () => [...document.querySelectorAll('button')]
    .find((element) => element.textContent === name)!.click());
  return {
    host, store, posts, add: () => act(async () => {
      run = add();
      // Adding and marking tell nothing by themselves.
      server.tell(ROOM.stream, 'conversations', server.record(ROOM.stream, run));
    }), tellRuns: (runs: YammyNow[]) => act(async () => tellRuns(runs)), say: (data: Parameters<typeof server.say>[2]) => act(async () => server.say(ROOM.stream, talk, data)), hold, talk, press, tellRoom, start: () => act(async () => { start(); }),
    run: () => run,
    shown: () => store.getState().places[ROOM.stream]!.shown,
    show: (id: string) => act(async () => store.showConversation(ROOM.stream, id)),
    dialog: () => document.querySelector('[role="dialog"]'),
    button: () => host.querySelector<HTMLButtonElement>('.yammy-button'),
    band: () => host.querySelector('.run-band'),
  };
}

it('shows the conversation of the run with its band, and leads to it from every other one', async () => {
  const app = await mount();
  await app.press('Yammy now');
  await app.press('Start');
  expect(app.dialog()).toBeNull();
  expect(app.shown()).toBe(app.run());
  expect(app.posts.filter(([, { type }]) => type === 'send')).toEqual([]);
  expect(app.button()).toBeNull();
  expect(app.band()!.textContent).toMatch(/^Yammy working.*Until .* · Sketching.*Stop$/);
  expect(app.band()!.textContent).not.toMatch(/Saved|Held/);

  await app.show(app.talk);
  expect(app.band()).toBeNull();
  expect(app.button()!.getAttribute('aria-disabled')).toBeNull();
  expect(app.button()!.textContent).toBe('Yammy: 1 working');
  await app.press('Yammy: 1 working');
  await act(async () => app.dialog()!.querySelector<HTMLButtonElement>('.yammy-runs button')!.click());
  expect(app.dialog()).toBeNull();
  expect(app.shown()).toBe(app.run());

  // Stop is of that conversation, and the end of the run answers it.
  await app.press('Stop');
  expect(app.posts.at(-1)).toEqual(['/api/rooms/sample/frame', { type: 'stopRun', conversation: app.run() }]);
  expect(app.band()!.textContent).toContain('Stopping');
  await act(async () => app.tellRoom(null));
  expect(app.band()).toBeNull();
  expect(app.button()!.textContent).toBe('Yammy now');
  expect(app.store.getState().pressed[`${ROOM.stream}/${app.run()}`] ?? []).toEqual([]);
});

it('gives each of two working runs its own band and Stop, and the end of one answers its Stop alone', async () => {
  const app = await mount();
  await app.add();
  const first = app.run();
  await app.add();
  const second = app.run();
  const runs = [
    { conversation: first, deadline: '2030-01-01T10:00:00.000Z', step: 'looking', focus: 'speed' },
    { conversation: second, deadline: '2030-01-01T12:00:00.000Z', step: 'sketching', focus: null },
  ];
  const until = ({ deadline }: YammyNow) => `Until ${clockLabel('en', new Date(deadline))}`;
  const stop = (conversation: string) => ['/api/rooms/sample/frame', { type: 'stopRun', conversation }];
  const pressed = (conversation: string) => app.store.getState().pressed[`${ROOM.stream}/${conversation}`] ?? [];
  await app.tellRuns(runs);

  await app.show(first);
  expect(app.band()!.textContent).toContain(`${until(runs[0]!)} · Looking for a proposal`);
  await app.press('Stop');
  expect(app.posts.at(-1)).toEqual(stop(first));
  await app.show(second);
  expect(app.band()!.textContent).toContain(`${until(runs[1]!)} · Sketching`);
  expect(app.band()!.textContent).not.toContain('Stopping');
  await app.press('Stop');
  expect(app.posts.at(-1)).toEqual(stop(second));

  await app.tellRuns([runs[1]!]);
  expect(pressed(first)).toEqual([]);
  expect(pressed(second)).toEqual(['stopRun']);
  expect(app.band()!.textContent).toContain('Stopping');
  await app.show(first);
  expect(app.band()).toBeNull();
});

it.each([
  ['at another view of the room', (app: Awaited<ReturnType<typeof mount>>) => app.press('Showcase')],
  ['at the rooms', (app: Awaited<ReturnType<typeof mount>>) => act(async () => app.store.navigate(null))],
])('opens the tab of the run and does not move the screen of an owner who is %s', async (_where, leave) => {
  const app = await mount();
  app.hold.on = true;
  await app.press('Yammy now');
  await app.press('Start');
  await app.press('Cancel');
  await leave(app);
  await act(async () => app.hold.answer!());
  expect(app.shown()).toBe(app.talk);
  expect(app.store.getState().places[ROOM.stream]!.order).toContain(app.run());
  expect(app.store.getState().yammy).toEqual({});
});

it('shows the run that a typed /gusta-yammy started and leaves no message behind', async () => {
  const app = await mount();
  await act(async () => app.store.editDraft(ROOM.stream, '/gusta-yammy speed'));
  await act(async () => { await app.store.send(ROOM); });
  expect(app.shown()).toBe(app.run());
  expect(app.store.getState().outbox[`${ROOM.stream}/${app.talk}`] ?? []).toEqual([]);
});

it('starts a run by /gusta-yammy while a turn works here, and keeps a request about a candidate in the box', async () => {
  const app = await mount();
  await app.say({ type: 'ready', waiting: true });
  await app.say({ type: 'start', text: 'Work', speaker: 'claude' });
  const type = async (text: string) => {
    await act(async () => app.store.editDraft(`${ROOM.stream}/${app.talk}`, text));
    await act(async () => { await app.store.send({ ...ROOM, stream: `${ROOM.stream}/${app.talk}` }); });
  };
  await type('/gusta-yammy show the candidates');
  expect(app.posts.filter(([, { type }]) => type === 'send')).toEqual([]);
  expect(app.store.getState().drafts[`${ROOM.stream}/${app.talk}`]).toBe('/gusta-yammy show the candidates');
  await type('/gusta-yammy speed');
  expect(app.posts.filter(([, { type }]) => type === 'send').map(([, { text }]) => text)).toEqual(['/gusta-yammy speed']);
  expect(app.shown()).toBe(app.run());
});

it('does not move the screen when a run starts by itself', async () => {
  const app = await mount();
  await app.start();
  expect(app.shown()).toBe(app.talk);
  expect(app.button()!.textContent).toBe('Yammy: 1 working');
});
