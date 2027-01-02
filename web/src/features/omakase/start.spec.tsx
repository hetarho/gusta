// The lobby's button of Yammy Omakase and its sheet (WEB-68).
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { conversationServer } from '../../api/conversations.fake';
import { omakasePath, type OmakaseRefusal } from '../../api/omakase';
import { HttpError, lobbyStream, type Connection, type Transport } from '../../api/transport';
import { createStore } from '../../app/store';
import { t, type Key } from '../../i18n/strings';
import { START_WAIT_MS } from './OmakaseStart';

const NEW_ROOM = 'room:made';
const SHEET = {
  agents: [{ tool: 'claude', ready: true, reason: null }, { tool: 'codex', ready: true, reason: null }, { tool: 'agy', ready: false, reason: 'signed-out' }],
  refusal: null as OmakaseRefusal | null, hours: [24, 72, 168], atWork: 0,
};
let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount({ external = false, sheet = SHEET }: { external?: boolean; sheet?: typeof SHEET } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const server = conversationServer([lobbyStream, NEW_ROOM]);
  server.add(lobbyStream, [['First', 'Done']]);
  const first = server.add(NEW_ROOM);
  const now = { sheet, reads: 0 };
  const starts: { body: unknown; answer: (data: unknown) => Promise<void>; fail: (error: unknown) => Promise<void> }[] = [];
  let connect: (state: Connection) => void = () => {};
  const get = (async (path: string) => {
    if (path === '/api/session') return external
      ? { plane: 'external', state: 'active', language: 'en', projects: 'all', lobby: true, minutes: 60 } : { paired: true, language: 'en' };
    if (path === '/api/rooms' || path === '/api/notices') return [];
    if (path === omakasePath) {
      now.reads++;
      return now.sheet;
    }
    const answer = server.get(path);
    if (answer === undefined) throw new HttpError(404, null);
    return answer;
  }) as Transport['get'];
  const post = ((path: string, body: unknown) => path !== omakasePath
    ? Promise.resolve(server.post(path, body as Record<string, unknown>) ?? null)
    : new Promise<unknown>((resolve, reject) => {
      starts.push({ body, answer: (data) => act(async () => resolve(data)), fail: (error) => act(async () => reject(error)) });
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
  await act(async () => store.navigate({ stream: lobbyStream }));
  close = async () => {
    await act(async () => root.unmount());
    host.remove();
    window.history.replaceState(initialHistory, '');
  };
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const find = (name: string) => [...(dialog() ?? host).querySelectorAll('button')]
    .find((element) => (element.querySelector('.pending-button-label') ?? element).textContent === name);
  return {
    host, store, now, starts, first, dialog, find,
    press: (name: string) => act(async () => find(name)!.click()),
    submit: () => dialog()!.querySelector<HTMLButtonElement>('.primary')!,
    connection: (state: Connection) => act(async () => connect(state)),
    direction: () => dialog()!.querySelector('textarea')!,
    type: (text: string) => act(async () => {
      const field = dialog()!.querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }),
  };
}

it('stands above the input box, says everything before the press, and sends one request for one press', async () => {
  const app = await mount();
  const button = app.host.querySelector('.omakase-button')!;
  expect(button.textContent).toBe('Yammy Omakase');
  expect(button.closest('.chat-input')).not.toBeNull();
  expect(button.compareDocumentPosition(app.host.querySelector('.composer')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await app.press('Yammy Omakase');
  const words = app.dialog()!.textContent;
  expect([...app.dialog()!.querySelectorAll('.omakase-agents li')].map((item) => item.textContent)).toEqual(['Claude', 'Codex', 'Antigravity · not now']);
  expect(words).toContain('Tools that can run now: 2');
  expect(words).toMatch(/small trial.*proposal.*Nothing else is built until you approve.*period starts at approval/);
  expect([...app.dialog()!.querySelectorAll('[aria-pressed]')].map((item) => [item.textContent, item.getAttribute('aria-pressed')]))
    .toEqual([['1 day', 'false'], ['3 days', 'true'], ['7 days', 'false']]);
  await app.press('7 days');
  await app.press('3 days');
  await app.type('  A map of sounds ');
  expect(app.starts).toEqual([]);

  await act(async () => { app.submit().click(); app.submit().click(); });
  await act(async () => app.submit().click());
  expect(app.starts.map(({ body }) => body)).toEqual([{ hours: 72, direction: 'A map of sounds', language: 'en', press: expect.any(String) }]);
});

it.each([
  ['en', 'Hours', 'Days', ['3 hours', '6 hours', '12 hours'], ['1 day', '3 days', '7 days']],
  ['ko', '시간', '일', ['3시간', '6시간', '12시간'], ['1일', '3일', '7일']],
] as const)('shows and selects across period rows in %s', async (lang, hoursLabel, daysLabel, hours, days) => {
  const app = await mount({ sheet: { ...SHEET, hours: [3, 6, 12, 24, 72, 168] } });
  await act(async () => app.store.setLanguage(lang));
  await app.press(t(lang, 'omakase'));
  const groups = [...app.dialog()!.querySelectorAll('[role="group"]')];
  expect(groups.map(group => group.getAttribute('aria-label'))).toEqual([hoursLabel, daysLabel]);
  expect(groups.map(group => [...group.querySelectorAll('button')].map(button => button.textContent))).toEqual([hours, days]);
  expect(app.dialog()!.querySelector('[aria-pressed="true"]')!.textContent).toBe(days[1]);
  await app.press(hours[2]);
  expect([...app.dialog()!.querySelectorAll('[aria-pressed="true"]')].map(button => button.textContent)).toEqual([hours[2]]);
  await act(async () => app.submit().click());
  expect(app.starts[0]!.body).toMatchObject({ hours: 12 });
});

it('keeps the labelled days row when the server offers only days', async () => {
  const app = await mount();
  await app.press('Yammy Omakase');
  expect([...app.dialog()!.querySelectorAll('[role="group"]')].map(group => group.getAttribute('aria-label'))).toEqual(['Days']);
});

it('sends the Korean chosen in this browser alone, with the period and the direction', async () => {
  const app = await mount();
  await act(async () => app.store.setLanguage('ko'));
  await app.press(t('ko', 'omakase'));
  expect(app.dialog()!.textContent).toMatch(/작게 시험.*제안을 드립니다.*승인 전에는 시험 외에 아무것도 만들지.*기간은 승인할 때/);
  await app.type('소리 지도');
  await act(async () => app.submit().click());
  expect(app.starts.map(({ body }) => body)).toEqual([{ hours: 72, direction: '소리 지도', language: 'ko', press: expect.any(String) }]);
});

it('opens the new room once the server has answered', async () => {
  const app = await mount();
  await app.press('Yammy Omakase');
  await act(async () => app.submit().click());
  expect(app.starts[0]!.body).toEqual({ hours: 72, language: 'en', press: expect.any(String) });
  expect(app.store.getState().view?.stream).toBe(lobbyStream);
  await app.starts[0]!.answer({ room: 'made', conversation: app.first });
  expect(app.dialog()).toBeNull();
  expect(app.store.getState().view).toMatchObject({ stream: NEW_ROOM, id: 'made' });
  expect(app.store.getState().places[NEW_ROOM]!.shown).toBe(app.first);
  expect(app.host.querySelector('h1')!.textContent).toBe('Choosing a name');
});

it.each<[OmakaseRefusal, Key]>([
  ['agents', 'omakaseRefusedAgents'],
  ['domain', 'omakaseRefusedDomain'], ['trusted', 'omakaseRefusedTrusted'],
])('dims the start for %s with the reason, and looks again when asked', async (refusal, text) => {
  const app = await mount({ sheet: { ...SHEET, refusal } });
  await app.press('Yammy Omakase');
  expect(app.dialog()!.querySelector('[role="alert"]')!.textContent).toBe(t('en', text));
  expect(app.submit().disabled).toBe(true);
  app.now.sheet = SHEET;
  await app.press('Check again');
  expect(app.dialog()!.querySelector('[role="alert"]')).toBeNull();
  expect(app.submit().disabled).toBe(false);
});

it.each<[OmakaseRefusal, number, string, boolean]>([
  ['agents', 409, 'Fewer than two', true], ['domain', 409, 'Settings', true],
  ['trusted', 403, 'paired device', true], ['value', 400, 'Change them', false], ['failed', 424, 'Start again', false],
])('shows a start refused for %s and keeps the direction, also in a sheet opened again', async (reason, status, words, dimmed) => {
  const app = await mount();
  await app.press('Yammy Omakase');
  await app.type('A map of sounds');
  await act(async () => app.submit().click());
  await app.starts[0]!.fail(new HttpError(status, { reason }));
  expect(app.dialog()!.querySelector('[role="alert"]')!.textContent).toContain(words);
  expect(app.submit().disabled).toBe(dimmed);
  expect(app.direction().value).toBe('A map of sounds');
  await app.press('Cancel');
  expect(app.dialog()).toBeNull();
  await app.press('Yammy Omakase');
  expect(app.direction().value).toBe('A map of sounds');
  expect(app.starts).toHaveLength(1);
});

it('says that it may have started when no answer comes, and reads again before another press', async () => {
  const app = await mount();
  await app.press('Yammy Omakase');
  await act(async () => app.submit().click());
  app.now.sheet = { ...SHEET, refusal: 'agents' };
  await app.starts[0]!.fail(new TypeError('Failed to fetch'));
  expect(app.now.reads).toBe(2);
  expect([...app.dialog()!.querySelectorAll('[role="alert"]')].map((item) => item.textContent))
    .toEqual([t('en', 'omakaseNoAnswer'), t('en', 'omakaseRefusedAgents')]);
  expect(app.submit().disabled).toBe(true);
});

it('waits no longer for a press once the connection is lost or its time is over', async () => {
  const app = await mount();
  await app.press('Yammy Omakase');
  await act(async () => app.submit().click());
  await app.connection('lost');
  expect(app.dialog()!.textContent).toContain(t('en', 'omakaseNoAnswer'));
  expect(app.submit().disabled).toBe(true);
  await app.connection('online');
  expect(app.submit().disabled).toBe(false);

  vi.useFakeTimers();
  await act(async () => app.submit().click());
  const { reads } = app.now;
  await act(async () => vi.advanceTimersByTimeAsync(START_WAIT_MS));
  expect(app.now.reads).toBe(reads + 1);
  expect(app.dialog()!.textContent).toContain(t('en', 'omakaseNoAnswer'));
  // The first press was followed by another one: its late answer opens nothing.
  await app.starts[0]!.answer({ room: 'made', conversation: app.first });
  expect(app.dialog()).not.toBeNull();
  expect((app.starts[1]!.body as { press: string }).press).toBe((app.starts[0]!.body as { press: string }).press);
  await app.starts[1]!.answer({ room: 'made', conversation: app.first });
  expect(app.store.getState().view?.stream).toBe(NEW_ROOM);
});

it('has no button in an external session', async () => {
  const app = await mount({ external: true });
  expect(app.store.getState().view?.stream).toBe(lobbyStream);
  expect(app.host.textContent).toContain('First');
  expect(app.host.querySelector('.omakase-button')).toBeNull();
});


it('shows the other work count without blocking start', async () => {
  const app = await mount({ sheet: { ...SHEET, atWork: 2 } });
  await app.press('Yammy Omakase');
  expect(app.dialog()!.textContent).toContain('Omakase projects at work now: 2.');
  expect(app.submit().disabled).toBe(false);
});

it('reuses a lost press across reopening and replaces it when values change', async () => {
  const app = await mount();
  await app.press('Yammy Omakase');
  await app.type('retry direction');
  await act(async () => app.submit().click());
  await app.starts[0]!.fail(new TypeError('offline'));
  await app.press('Cancel');
  await app.press('Yammy Omakase');
  await act(async () => app.submit().click());
  const id = (app.starts[0]!.body as { press: string }).press;
  expect((app.starts[1]!.body as { press: string }).press).toBe(id);
  await app.starts[1]!.fail(new TypeError('offline'));
  await app.press('1 day');
  await act(async () => app.submit().click());
  expect((app.starts[2]!.body as { press: string }).press).not.toBe(id);
});
