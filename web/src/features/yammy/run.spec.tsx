// The conversation of a run that Yammy now starts, on a server that keeps several conversations (WEB-28, WEB-64).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { conversationServer } from '../../api/conversations.fake';
import { HttpError, lobbyStream, type Transport, type YammyNow } from '../../api/transport';
import { createStore } from '../../app/store';

const ROOM = { stream: 'room:sample', id: 'sample' };
const STOP_ALL = '/api/rooms/sample/yammy/stop';
let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount({ language = 'en', dev = false, held = false }: { language?: 'en' | 'ko'; dev?: boolean; held?: boolean } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const server = conversationServer([lobbyStream, ROOM.stream]);
  const talk = server.add(ROOM.stream, [['First', 'Done']]);
  const room = {
    id: 'sample', name: 'Sample project', state: 'idle', status: '',
    ...(held ? { kit: { state: 'missing', installed: null, server: '1.0.0' } } : {}),
    yammy: null as YammyNow | null,
  };
  const tellRoom = (yammy: YammyNow | null) => {
    room.yammy = yammy;
    server.tell('lobby', 'rooms', { id: 'sample' });
  };
  const add = () => {
    const id = server.add(ROOM.stream);
    server.change(ROOM.stream, id, { mark: 'yammy' });
    return id;
  };
  let run = '';
  const start = () => {
    run = add();
    server.tell(ROOM.stream, 'conversations', server.record(ROOM.stream, run));
    tellRoom({ conversation: run, deadline: '2030-01-01T00:48:30.000Z', step: 'sketching' });
    return run;
  };
  // Holds the answer of the start route while it is set.
  const hold: { answer?: () => void; on: boolean } = { on: false };
  const nextPost: Array<() => Promise<unknown>> = [];
  const posts: [string, Record<string, unknown>][] = [];
  const store = createStore({
    get: (async (path: string) => {
      if (path === '/api/session') return { paired: true, language, ...(dev ? { instance: 'dev' } : {}) };
      if (path === '/api/rooms') return [{ ...room }];
      if (path === '/api/notices') return [];
      const answer = server.get(path);
      if (answer === undefined) throw new HttpError(404, null);
      return answer;
    }) as Transport['get'],
    post: (async (path: string, body: Record<string, unknown>) => {
      posts.push([path, body]);
      if (nextPost.length) return nextPost.shift()!();
      if (path === '/api/rooms/sample/yammy') {
        if (hold.on) await new Promise<void>((resolve) => { hold.answer = resolve; });
        return server.get(`/api/rooms/sample/conversations/${start()}`);
      }
      if (path === STOP_ALL) return {};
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
    host, store, posts, nextPost, add: () => act(async () => {
      run = add();
      // Adding and marking tell nothing by themselves.
      server.tell(ROOM.stream, 'conversations', server.record(ROOM.stream, run));
    }), say: (data: Parameters<typeof server.say>[2]) => act(async () => server.say(ROOM.stream, talk, data)), hold, talk, press, tellRoom, start: () => act(async () => { start(); }),
    run: () => run,
    shown: () => store.getState().places[ROOM.stream]!.shown,
    show: (id: string) => act(async () => store.showConversation(ROOM.stream, id)),
    dialog: () => document.querySelector<HTMLElement>('[role="dialog"]'),
    button: () => host.querySelector<HTMLButtonElement>('.yammy-button'),
    band: () => host.querySelector<HTMLElement>('.run-band'),
  };
}

it('shows the conversation of the run with its band, and leads to it from every other one', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
  const app = await mount();
  await app.press('Yammy now');
  await app.press('Start');
  expect(app.dialog()).toBeNull();
  expect(app.shown()).toBe(app.run());
  expect(app.posts.filter(([, { type }]) => type === 'send')).toEqual([]);
  expect(app.button()).toBeNull();
  expect(app.band()!.querySelector('.run-band-open strong')!.textContent).toBe('Yammy: proposal 1');
  expect(app.band()!.querySelector('.run-band-open .chevron')?.getAttribute('data-direction')).toBe('right');
  expect(app.band()!.querySelector('.run-band-detail')!.textContent).toBe('Sketching · 48m left');
  expect(app.band()!.textContent).not.toMatch(/Saved|Held/);
  const actionButtons = [...app.band()!.querySelectorAll<HTMLButtonElement>('.chat-actions button')];
  expect(actionButtons.map((button) => [button.textContent, Boolean(button.querySelector('.icon'))])).toEqual([
    ['Stop this proposal', true],
    ['Stop all', false],
  ]);

  // Pressing the rest of the band opens the sheet, and one timer refreshes both.
  await act(async () => app.band()!.querySelector<HTMLButtonElement>('.run-band-open')!.click());
  expect(app.dialog()).not.toBeNull();
  expect(app.dialog()!.querySelector('p')!.textContent).toBe('48m left · proposals one after another');
  await act(async () => { vi.advanceTimersByTime(60_000); });
  expect(app.band()!.querySelector('.run-band-detail')!.textContent).toBe('Sketching · 47m left');
  expect(app.dialog()!.querySelector('p')!.textContent).toBe('47m left · proposals one after another');
  await app.press('Close');
  expect(app.dialog()).toBeNull();

  await app.show(app.talk);
  expect(app.band()).toBeNull();
  expect(app.button()!.getAttribute('aria-disabled')).toBeNull();
  expect(app.button()!.textContent).toBe('Yammy working');
  await app.press('Yammy working');
  await act(async () => app.dialog()!.querySelector<HTMLButtonElement>('.yammy-runs button')!.click());
  expect(app.dialog()).toBeNull();
  expect(app.shown()).toBe(app.run());

  // Stop this proposal is of that conversation, and Stop all can follow while it is on its way.
  await app.press('Stop this proposal');
  expect(app.posts.at(-1)).toEqual(['/api/rooms/sample/frame', { type: 'stopRun', conversation: app.run() }]);
  expect(app.band()!.textContent).toContain('Stopping');
  const [stopOne, stopAll] = [...app.band()!.querySelectorAll<HTMLButtonElement>('.chat-actions button')];
  expect([stopOne!.disabled, stopAll!.disabled]).toEqual([true, false]);
  await app.press('Stop all');
  expect(app.posts.at(-1)).toEqual([STOP_ALL, {}]);
  expect(stopAll!.disabled).toBe(true);

  await act(async () => app.tellRoom(null));
  expect(app.band()).toBeNull();
  expect(app.button()!.textContent).toBe('Yammy now');
  expect(app.store.getState().pressed[`${ROOM.stream}/${app.run()}`] ?? []).toEqual([]);
});

it('shows the proposal number in Korean and places Stop all errors only where it was pressed', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
  const app = await mount({ language: 'ko' });
  await app.add();
  const p1 = app.run();
  await app.add();
  const p2 = app.run();
  await app.add();
  const p3 = app.run();
  await act(async () => app.tellRoom({
    conversation: p3, deadline: '2030-01-01T00:48:30.000Z', step: 'showcase',
    proposals: [
      { conversation: p1, number: 1, title: '첫 제안', state: 'waiting' },
      { conversation: p2, number: 2, title: '둘째 제안', state: 'stopped' },
      { conversation: p3, number: 3, title: '셋째 제안', state: 'working' },
    ],
  }));
  await app.show(p3);
  expect(app.band()!.querySelector('.run-band-open strong')!.textContent).toBe('Yammy 3번째 제안');
  expect(app.band()!.querySelector('.run-band-detail')!.textContent).toBe('쇼케이스를 만드는 중 · 48분 남음');
  expect([...app.band()!.querySelectorAll('.chat-actions button')].map((button) => button.textContent))
    .toEqual(['이 제안 멈춤', '전체 멈춤']);

  // Refused Stop all from the band stands in the band, not in the sheet.
  app.nextPost.push(() => Promise.reject(new HttpError(409, { error: '지금은 멈출 수 없습니다.' })));
  await app.press('전체 멈춤');
  expect(app.band()!.querySelector('[role="alert"]')?.textContent).toBe('지금은 멈출 수 없습니다.');
  await act(async () => app.band()!.querySelector<HTMLButtonElement>('.run-band-open')!.click());
  expect(app.dialog()!.querySelector('[role="alert"]')).toBeNull();

  // Refused Stop all from the sheet stands in the sheet, not in the band.
  app.nextPost.push(() => Promise.reject(new HttpError(409, { error: '시트 오류.' })));
  await act(async () => [...app.dialog()!.querySelectorAll('button')].find((b) => b.textContent === '전체 멈춤')!.click());
  expect(app.dialog()!.querySelector('[role="alert"]')?.textContent).toBe('시트 오류.');
  expect(app.band()!.querySelector('[role="alert"]')).toBeNull();
});

it('keeps the band open button enabled on dev with stops disabled, and keeps both stops working in a held room', async () => {
  const devApp = await mount({ dev: true });
  await devApp.start();
  await devApp.show(devApp.run());
  const openBtn = devApp.band()!.querySelector<HTMLButtonElement>('.run-band-open')!;
  expect(openBtn.closest('fieldset[disabled]')).toBeNull();
  expect([...devApp.band()!.querySelectorAll<HTMLButtonElement>('.chat-actions button')].map((b) => b.disabled)).toEqual([true, true]);
  await act(async () => openBtn.click());
  expect(devApp.dialog()).not.toBeNull();
  expect(devApp.dialog()!.textContent).toContain('Dev:');
  expect([...devApp.dialog()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Stop all')!.disabled).toBe(true);
  await close!();
  close = undefined;

  const heldApp = await mount({ held: true });
  await heldApp.start();
  await heldApp.show(heldApp.run());
  expect([...heldApp.band()!.querySelectorAll<HTMLButtonElement>('.chat-actions button')].map((b) => b.disabled)).toEqual([false, false]);
  await heldApp.press('Stop this proposal');
  expect(heldApp.posts.at(-1)).toEqual(['/api/rooms/sample/frame', { type: 'stopRun', conversation: heldApp.run() }]);
  await heldApp.press('Stop all');
  expect(heldApp.posts.at(-1)).toEqual([STOP_ALL, {}]);
});

it('moves the band to the next proposal of the run, and the end of one answers its Stop', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
  const app = await mount();
  await app.add();
  const first = app.run();
  await app.add();
  const second = app.run();
  const deadline = '2030-01-01T01:00:00.000Z';
  const tell = (conversation: string, state: 'working' | 'stopped') => act(async () => app.tellRoom({
    conversation, deadline, step: 'looking',
    proposals: [{ conversation: first, number: 1, title: null, state }, ...(conversation === second
      ? [{ conversation: second, number: 2, title: null, state: 'working' as const }] : [])],
  }));
  const stop = (conversation: string) => ['/api/rooms/sample/frame', { type: 'stopRun', conversation }];
  const pressed = (conversation: string) => app.store.getState().pressed[`${ROOM.stream}/${conversation}`] ?? [];
  await tell(first, 'working');

  await app.show(first);
  expect(app.band()!.querySelector('.run-band-detail')!.textContent).toBe('Looking for a proposal · 1h left');
  await app.press('Stop this proposal');
  expect(app.posts.at(-1)).toEqual(stop(first));

  await tell(second, 'stopped');
  expect(pressed(first)).toEqual([]);
  expect(app.band()).toBeNull();
  await app.show(second);
  expect(app.band()!.textContent).not.toContain('Stopping');
  expect(app.band()!.querySelector('.run-band-open strong')!.textContent).toBe('Yammy: proposal 2');
  await app.press('Stop this proposal');
  expect(app.posts.at(-1)).toEqual(stop(second));
});

it('wraps the band buttons onto a second line at 360 px without cutting their words', () => {
  const theme = readFileSync(resolve(process.cwd(), 'src/theme.css'), 'utf8');
  const rule = (selector: string) => theme.split(`\n  ${selector} {`).slice(1).map((after) => after.split('}')[0]).join('\n');
  expect(rule('.run-band')).toContain('flex-wrap');
  const basis = Number(/flex:\s*1\s+1\s+([\d.]+)rem/.exec(rule('.run-band-open'))?.[1]);
  // At 360 px (22.5 rem, 21 rem inside padding), the text basis + two stop buttons (~12.5 rem) exceed one line so the actions wrap.
  expect(basis).toBeGreaterThanOrEqual(10);
  expect(basis + 12.5).toBeGreaterThan(21);
  expect(rule('.run-band .chat-actions button')).toContain('whitespace-nowrap');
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
  expect(app.button()!.textContent).toBe('Yammy working');
});
