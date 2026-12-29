import { readFileSync } from 'node:fs';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Notice } from '../../api/transport';
import { NOTICE_READ_KEY } from '../../app/notice-read';
import { conversationId, conversationServer } from '../../api/conversations.fake';
import { shownKey } from '../../app/places';
import { mount, project } from '../../test/harness';
import { NoticePanel } from './NoticePanel';

const links = { room: '/rooms/sample', report: 'spec/reports/result.md', previews: [{ url: 'https://preview.example.test/', name: 'Branch' }] };
const notice = (id: number, data: Partial<Notice> = {}) => ({
  id, stream: 'lobby', kind: 'notice', at: `2026-01-05T0${id}:00:00.000Z`,
  data: { project, kind: 'done', summary: `Summary ${id}`, links, ...data },
});

let app: Awaited<ReturnType<typeof mount>> | undefined;
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await app?.unmount();
  await cleanup?.();
  app = cleanup = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The lobby with these notices, of which those above `before` are unread. */
async function lobby(notices: unknown[], before = 0, options: { language?: string; answers?: Record<string, unknown> } = {}) {
  const storage = { getItem: (key: string) => (key === NOTICE_READ_KEY ? JSON.stringify({ before, read: [] }) : null), setItem: () => {} };
  app = await mount({ storage, language: options.language, answers: { '/api/notices': notices, ...options.answers } });
  await app.open({ stream: 'lobby' });
  return app;
}

const line = () => document.querySelector<HTMLButtonElement>('.notice-line');
// A panel on its way out is inert.
const panel = () => document.querySelector<HTMLElement>('.notice-backdrop:not([inert]) [role="dialog"]');
const press = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());
const inPanel = (name: string) => [...panel()!.querySelectorAll<HTMLElement>('button, a')]
  .find((element) => !element.closest('[inert]') && (element.getAttribute('aria-label') === name || element.textContent === name));
const places = () => [...panel()!.querySelectorAll<HTMLElement>('.notice-place')];
// The cards behind the top one and those on their way out are inert.
const card = () => places().find((place) => !place.hasAttribute('inert'))?.querySelector<HTMLElement>('.notice-card') ?? null;
const summary = () => card()?.querySelector('.notice-summary')?.textContent;
const tabs = () => [...panel()!.querySelectorAll<HTMLElement>('[role="tab"]')];
const chosen = () => tabs().find((tab) => tab.getAttribute('aria-selected') === 'true')!.textContent;
const key = (target: Element, name: string) =>
  act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
/** One finger from `from` by `x` and `y`. It holds still before it lets go, unless it `flicks`. */
async function drag(target: Element, { x = 0, y = 0, from = 100, flick = false, end = 'pointerup' as 'pointerup' | 'pointercancel' | null }) {
  const at = (type: string, part: number, buttons: number) => act(async () => {
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, isPrimary: true, pointerId: 1, button: 0, buttons, clientX: from + x * part, clientY: 400 + y * part,
    }));
  });
  await at('pointerdown', 0, 1);
  if (!flick) await wait(60);
  for (const part of [0.5, 1]) {
    await at('pointermove', part, 1);
    await wait(flick ? 20 : 60);
  }
  if (!end) return;
  if (!flick) await wait(150);
  await at(end, 1, 0);
  await wait(60);
}
const unread = () => app!.store.getState().unreadNotices.map(({ id }) => id);

it('shows the unread number in the line, then the past notices, and no line without a notice', async () => {
  await lobby([notice(1), notice(2)]);
  expect(line()!.textContent).toBe('2 Room notices');
  expect(line()!.querySelector('.notice-badge')!.textContent).toBe('2');
  await act(async () => { for (const entry of app!.store.getState().notices) app!.store.readNotice(entry); });
  expect(line()!.textContent).toBe('Past notices');
  expect(line()!.dataset.unread).toBe('false');
  expect(line()!.querySelector('.notice-badge')).toBeNull();
  await app!.unmount();
  await lobby([notice(1)], 0, { language: 'ko' });
  expect(line()!.textContent).toBe('1 작업방 알림');
  await act(async () => app!.store.readNotice(app!.store.getState().notices[0]));
  expect(line()!.textContent).toBe('지난 알림 보기');
  await app!.unmount();
  await lobby([]);
  expect(line()).toBeNull();
});

it('opens on a press only, takes the focus and returns it whichever way it closes', async () => {
  await lobby([notice(1)], 1);
  await app!.emit({ stream: 'lobby', kind: 'notice', data: { summary: 'New', project } });
  expect(panel()).toBeNull();
  const ways = [
    () => press(inPanel('Close')),
    () => press(document.querySelector('.notice-scrim')),
    () => key(document.activeElement!, 'Escape'),
  ];
  for (const close of ways) {
    await press(line());
    expect(panel()!.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(panel());
    await close();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(line());
    await vi.waitFor(() => expect(document.querySelector('.notice-backdrop')).toBeNull());
  }
});

it('keeps the focus inside while it is open, so that Escape always closes it', async () => {
  await lobby([notice(1), notice(2)]);
  await press(line());
  /** Whether the panel moved the focus itself. The browser does it for every other press, which jsdom does not. */
  const tab = async (shiftKey = false, ctrlKey = false) => {
    const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, ctrlKey, bubbles: true, cancelable: true });
    await act(async () => { document.activeElement!.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  // From the panel itself, which holds the focus when it opens.
  expect(await tab()).toBe(false);
  expect(await tab(true)).toBe(true);
  expect(document.activeElement).toBe(inPanel('Next'));
  expect(await tab(true)).toBe(false);
  expect(await tab(false, true)).toBe(false);
  expect(await tab()).toBe(true);
  expect(document.activeElement).toBe(inPanel('Close'));
  expect(await tab()).toBe(false);
  expect(await tab(true)).toBe(true);
  expect(document.activeElement).toBe(inPanel('Next'));
  // The last row of the list is the last stop there.
  await press(inPanel('All'));
  inPanel('Close')!.focus();
  expect(await tab(true)).toBe(true);
  expect(document.activeElement).toBe([...panel()!.querySelectorAll('.notice-row')].at(-1));
  await key(document.activeElement!, 'Escape');
  expect(panel()).toBeNull();
  expect(document.activeElement).toBe(line());
});

it('closes on a push upwards on the grip and stays open after a short one', async () => {
  await lobby([notice(1)]);
  await press(line());
  const push = (distance: number) => drag(panel()!.querySelector('.notice-grip')!, { y: -distance });
  await push(20);
  expect(panel()).not.toBeNull();
  await push(-120);
  expect(panel()).not.toBeNull();
  await push(120);
  expect(panel()).toBeNull();
  expect(unread()).toEqual([]);
});

it('has two tabs that follow the arrow keys and opens on all when nothing is unread', async () => {
  await lobby([notice(1), notice(2)]);
  await press(line());
  expect(tabs().map((tab) => tab.textContent)).toEqual(['Unread 2', 'All']);
  expect(chosen()).toBe('Unread 2');
  const view = () => panel()!.querySelector('[role="tabpanel"]')!;
  for (const [name, label] of [['ArrowRight', 'All'], ['ArrowRight', 'Unread 2'], ['ArrowLeft', 'All']]) {
    await key(tabs().find((tab) => tab.tabIndex === 0)!, name);
    expect(chosen()).toBe(label);
    expect(document.activeElement!.textContent).toBe(label);
    expect(view().getAttribute('aria-labelledby')).toBe(document.activeElement!.id);
    expect(document.activeElement!.getAttribute('aria-controls')).toBe(view().id);
  }
  await app!.unmount();
  await lobby([notice(1)], 1);
  await press(line());
  expect(tabs().map((tab) => tab.textContent)).toEqual(['Unread', 'All']);
  expect(chosen()).toBe('All');
});

it('shows the newest unread notice whole and moves on until everything is read', async () => {
  await lobby([notice(1), notice(2), notice(3, { kind: 'question' })]);
  await press(line());
  expect(card()!.querySelector('strong')!.textContent).toBe(project.name);
  expect(card()!.querySelector('.room-mark')!.textContent).toBe('S');
  expect(card()!.querySelector('.notice-status')!.textContent).toBe('Needs an answer');
  expect(card()!.querySelector<HTMLElement>('.notice-status')!.dataset.tone).toBe('warning');
  expect(card()!.querySelector('.notice-time')!.textContent).toMatch(/\d:\d\d/);
  expect(summary()).toBe('Summary 3');
  expect([...card()!.querySelectorAll('button, a')].map((link) => link.textContent)).toEqual(['Open room', 'Report', 'Branch']);
  expect(panel()!.textContent).toContain('2 more');
  await press(inPanel('Next'));
  expect(summary()).toBe('Summary 2');
  expect(unread()).toEqual([2, 1]);
  await press(inPanel('Next'));
  expect(panel()!.textContent).toContain('This is the last one');
  inPanel('Next')!.focus();
  await press(inPanel('Next'));
  expect(card()).toBeNull();
  expect(panel()!.textContent).toContain('Everything is read.');
  expect(chosen()).toBe('Unread');
  expect(line()!.textContent).toBe('Past notices');
  // The pressed button is gone, and the keyboard still reaches the panel.
  await key(document.activeElement!, 'Escape');
  expect(panel()).toBeNull();
});

it('marks only the notice shown in unread as read when the panel closes', async () => {
  await lobby([notice(1), notice(2), notice(3)]);
  await press(line());
  await press(inPanel('All'));
  await press(inPanel('Close'));
  expect(unread()).toEqual([3, 2, 1]);
  await press(line());
  expect(unread()).toEqual([3, 2, 1]);
  await press(inPanel('Close'));
  expect(unread()).toEqual([2, 1]);
  // The page's back takes the lobby away and the panel with it.
  await press(line());
  await act(async () => app!.store.navigate(null));
  expect(panel()).toBeNull();
  expect(unread()).toEqual([1]);
});

const readAll = () => inPanel('Mark all read');

it('marks every notice read with one press on the unread tab, and keeps them in the list', async () => {
  await lobby([notice(1), notice(2), notice(3), notice(4)]);
  await press(line());
  const sent = app!.post.mock.calls.length;
  const confirm = vi.fn();
  vi.stubGlobal('confirm', confirm);
  readAll()!.focus();
  await press(readAll());
  expect(unread()).toEqual([]);
  expect(card()).toBeNull();
  expect(panel()!.textContent).toContain('Everything is read.');
  expect(chosen()).toBe('Unread');
  expect(readAll()).toBeUndefined();
  expect(line()!.textContent).toBe('Past notices');
  expect(line()!.querySelector('.notice-badge')).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
  // Nothing goes to the server, so no model is called either.
  expect(app!.post.mock.calls.length).toBe(sent);
  await press(inPanel('All'));
  expect(panel()!.querySelectorAll('.notice-row')).toHaveLength(4);
  expect(panel()!.querySelector('.notice-dot')).toBeNull();
  // The pressed button is gone, and the keyboard still reaches the panel.
  await key(document.activeElement!, 'Escape');
  expect(panel()).toBeNull();
});

it('marks every notice read from the all tab, stays on it, and leaves a later notice unread', async () => {
  await lobby([notice(1), notice(2)]);
  await press(line());
  await press(inPanel('All'));
  await press(readAll());
  expect(chosen()).toBe('All');
  expect(panel()!.querySelectorAll('.notice-row')).toHaveLength(2);
  expect(panel()!.querySelector('.notice-dot')).toBeNull();
  expect(readAll()).toBeUndefined();
  await press(tabs()[0]);
  expect(card()).toBeNull();
  // The harness numbers events from 1, and the stored notices have the first two ids.
  for (let id = 1; id <= 2; id++) await app!.emit({ stream: 'lobby', kind: 'rooms', data: null });
  await app!.emit({ stream: 'lobby', kind: 'notice', data: { project, kind: 'done', summary: 'Newer', at: '2026-01-06T00:00:00.000Z' } });
  expect(summary()).toBe('Newer');
  expect(tabs()[0].textContent).toBe('Unread 1');
  expect(readAll()).not.toBeUndefined();
});

it.each([
  ['a paired device', false],
  ['an external session', true],
])('keeps the marks of the one press as those of a single notice on %s', async (_name, external) => {
  const setItem = vi.fn();
  const storage = { getItem: (name: string) => (name === NOTICE_READ_KEY ? JSON.stringify({ before: 0, read: [] }) : null), setItem };
  app = await mount({ storage, answers: { '/api/notices': [], ...(external
    ? { '/api/session': { plane: 'external', state: 'active', language: 'en', lobby: true, minutes: 30, projects: [] } } : {}) } });
  await app.open({ stream: 'lobby' });
  for (const summary of ['One', 'Two']) await app.emit({ stream: 'lobby', kind: 'notice', data: { project, kind: 'done', summary } });
  await press(line());
  await press(readAll());
  expect(unread()).toEqual([]);
  const saved = setItem.mock.calls.filter(([name]) => name === NOTICE_READ_KEY).map(([, value]) => value);
  expect(saved).toEqual(external ? [] : ['{"before":2,"read":[]}']);
});

it('has no button to mark all read while nothing is unread, and names it in Korean', async () => {
  await lobby([notice(1)], 1);
  await press(line());
  expect(readAll()).toBeUndefined();
  await app!.unmount();
  await lobby([notice(1)], 0, { language: 'ko' });
  await press(line());
  expect(inPanel('모두 읽음')).not.toBeUndefined();
});

it('keeps the shown notice when another one arrives and puts that one next', async () => {
  await lobby([notice(1), notice(2)]);
  await press(line());
  // The harness numbers events from 1, and the stored notices have the first two ids.
  for (let id = 1; id <= 2; id++) await app!.emit({ stream: 'lobby', kind: 'rooms', data: null });
  await app!.emit({ stream: 'lobby', kind: 'notice', data: { project, kind: 'done', summary: 'Newer', at: '2026-01-06T00:00:00.000Z' } });
  expect(app!.store.getState().notices[0].summary).toBe('Newer');
  expect(tabs()[0].textContent).toBe('Unread 3');
  expect(summary()).toBe('Summary 2');
  await press(inPanel('Next'));
  expect(summary()).toBe('Newer');
  await press(inPanel('Next'));
  expect(summary()).toBe('Summary 1');
});

it('leaves the panel open for a preview and closes it for a room, a report and the accounts', async () => {
  await lobby([notice(1), notice(2, { kind: 'sign-in', project: null, links: { accounts: true } as Notice['links'] }), notice(3), notice(4), notice(5)]);
  await press(line());
  const preview = inPanel('Branch') as HTMLAnchorElement;
  expect([preview.href, preview.target, preview.rel]).toEqual(['https://preview.example.test/', '_blank', 'noopener noreferrer']);
  preview.addEventListener('click', (event) => event.preventDefault());
  await press(preview);
  expect(unread()).toEqual([4, 3, 2, 1]);
  // It stays until the owner moves on, for its other links.
  expect(summary()).toBe('Summary 5');
  expect(panel()!.textContent).toContain('4 more');
  await press(inPanel('Next'));
  expect(summary()).toBe('Summary 4');

  await press(inPanel('Open room'));
  expect(panel()).toBeNull();
  expect(app!.store.getState().view).toMatchObject({ id: project.id });
  expect(unread()).toEqual([3, 2, 1]);
  await app!.open({ stream: 'lobby' });
  await press(line());
  await press(inPanel('Report'));
  expect(panel()).toBeNull();
  expect(app!.store.getState().view).toMatchObject({ id: project.id, report: 'result.md' });
  await app!.open({ stream: 'lobby' });
  await press(line());
  await press(inPanel('Accounts'));
  expect(panel()).toBeNull();
  expect(app!.store.getState().view).toMatchObject({ screen: 'accounts' });
  expect(unread()).toEqual([1]);
});

it('lists every notice by day and opens one in place', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  MotionGlobalConfig.skipAnimations = true;
  const at = (month: number, day: number, hour: number) => new Date(2026, month, day, hour, 5).toISOString();
  const notices: Notice[] = [
    { id: 5, at: at(2, 1, 14), project, kind: 'question', summary: 'Which one?', links },
    { id: 4, at: at(2, 1, 0), project: null, kind: 'sign-in', summary: 'Sign in again' },
    { id: 3, at: at(1, 28, 23), project, kind: 'stopped', summary: 'Out of quota' },
    { id: 2, at: at(1, 20, 9), project, kind: 'done', summary: 'Built' },
    { id: 1, at: new Date(2025, 11, 31, 9).toISOString(), project, kind: 'done', summary: 'Old' },
  ];
  const read = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
  const render = (lang: 'en' | 'ko') => act(async () => root.render(
    <NoticePanel shown notices={notices} unread={[notices[0]]} lang={lang} read={read} readAll={() => {}} open={() => {}} close={() => {}}
      opener={createRef()} now={() => new Date(2026, 2, 1, 15)} />));
  await render('en');
  await press(inPanel('All'));
  const days = () => [...panel()!.querySelectorAll('h3')].map((day) => day.textContent);
  expect(days()).toEqual(['Today', 'Yesterday', 'February 20', 'December 31, 2025']);
  const rows = [...panel()!.querySelectorAll<HTMLElement>('.notice-row')];
  expect(rows.map((row) => row.querySelector('small')!.textContent)).toEqual(notices.map((entry) => entry.summary));
  expect(rows.map((row) => row.querySelector('.notice-dot') !== null)).toEqual([true, false, false, false, false]);
  // The gold dot is for an unread result (WEB-10).
  expect(document.querySelector('.unread-dot')).toBeNull();
  expect(rows[0].textContent).toMatch(/Sample projectNeeds an answer2:05\sPMWhich one\?/);
  expect(panel()!.querySelector('.notice-links')).toBeNull();

  await press(rows[2]);
  expect(rows[2].getAttribute('aria-expanded')).toBe('true');
  expect(read).toHaveBeenLastCalledWith(notices[2]);
  await press(rows[0]);
  expect(read).toHaveBeenLastCalledWith(notices[0]);
  const entry = rows[0].closest('li')!;
  expect(entry.querySelector('.notice-summary')!.textContent).toBe('Which one?');
  expect(rows[0].querySelector('small')).toBeNull();
  expect([...entry.querySelectorAll('.notice-links > *')].map((link) => link.textContent)).toEqual(['Open room', 'Report', 'Branch']);
  await render('ko');
  expect(days()).toEqual(['오늘', '어제', '2월 20일', '2025년 12월 31일']);
});

it('starts afresh when it is opened again on its way out and stays closed when the lobby comes back', async () => {
  await lobby([notice(1), notice(2), notice(3)]);
  MotionGlobalConfig.skipAnimations = false;
  await press(line());
  await press(inPanel('Close'));
  await press(line());
  expect(document.querySelectorAll('.notice-backdrop')).toHaveLength(2);
  expect(document.querySelectorAll('.notice-backdrop[inert]')).toHaveLength(1);
  expect(summary()).toBe('Summary 2');
  await act(async () => app!.store.navigate(null));
  await app!.open({ stream: 'lobby' });
  expect(panel()).toBeNull();
  expect(unread()).toEqual([1]);
});

it('only fades, and at once, with reduced motion', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
  await lobby([notice(1)]);
  MotionGlobalConfig.skipAnimations = false;
  await press(line());
  expect(panel()!.style.transform).not.toContain('translate');
  await vi.waitFor(() => expect(panel()!.style.opacity).toBe('1'));
  await press(inPanel('Close'));
  expect(document.querySelector<HTMLElement>('.notice-panel')?.style.transform ?? '').not.toContain('translate');
  await vi.waitFor(() => expect(document.querySelector('.notice-backdrop')).toBeNull());
});

it('drops a notice from the stack once its row was opened', async () => {
  await lobby([notice(1), notice(2)]);
  await press(line());
  await press(inPanel('All'));
  await press(panel()!.querySelector('.notice-row'));
  expect(unread()).toEqual([1]);
  expect(panel()!.querySelectorAll('.notice-dot')).toHaveLength(1);
  await press(tabs()[0]);
  expect(chosen()).toBe('Unread 1');
  expect(summary()).toBe('Summary 1');
});

it('scrolls a long notice and a long list inside a panel that stays on the screen', () => {
  const theme = readFileSync('src/theme.css', 'utf8');
  const rule = (selector: string) => theme.split(`\n  ${selector} {`)[1]?.split('}')[0] ?? '';
  expect(rule('.notice-panel')).toMatch(/overflow-y-auto[^]*max-height: min\(90dvh, 100%\)[^]*env\(safe-area-inset-top\)/);
  expect(rule('.notice-view')).toContain('min-h-44');
  for (const scroller of ['.notice-scroll', '.notice-days']) expect(rule(scroller)).toMatch(/min-h-0 overflow-y-auto/);
  for (const between of ['.notice-stack', '.notice-place', '.notice-card']) expect(rule(between)).toMatch(/flex min-h-0 grow flex-col/);
  // Sideways is the swipe's, also where the card scrolls.
  for (const swiped of ['.notice-card', '.notice-scroll']) expect(rule(swiped)).toContain('touch-action: pan-y');
  expect(rule('.notice-card')).toContain('select-none');
  for (const fixed of ['.notice-bar', '.tab-row', '.notice-next', '.notice-grip']) expect(rule(fixed)).toContain('shrink-0');
});

const depths = () => places().filter((place) => place.hasAttribute('inert')).map((place) => place.dataset.depth);
/** The movement itself, in a browser that measures a card as 400 CSS px wide. */
function animated() {
  MotionGlobalConfig.skipAnimations = false;
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400);
}
const shift = (element: HTMLElement) => Number(/translateX\((-?[\d.]+)px\)/.exec(element.style.transform)?.[1] ?? 0);
const turn = (element: HTMLElement) => Number(/rotate\((-?[\d.]+)deg\)/.exec(element.style.transform)?.[1] ?? 0);
const leaving = () => places().filter((place) => place.hasAttribute('inert') && place.dataset.depth === '0');

it('shows the edges of up to two cards behind the top one, each lower, narrower and dimmer', async () => {
  await lobby([notice(1), notice(2), notice(3), notice(4)]);
  await press(line());
  for (const behind of [['1', '2'], ['1', '2'], ['1'], []]) {
    await vi.waitFor(() => expect(depths()).toEqual(behind));
    if (behind.length) await press(inPanel('Next'));
  }
  expect(summary()).toBe('Summary 1');
  await app!.unmount();
  await lobby([notice(1), notice(2), notice(3)]);
  await press(line());
  const styles = places().map(({ style }) => ({
    y: Number(/translateY\(([\d.]+)px\)/.exec(style.transform)?.[1] ?? 0),
    scale: Number(/scale\(([\d.]+)\)/.exec(style.transform)?.[1] ?? 1), opacity: Number(style.opacity), z: Number(style.zIndex),
  }));
  expect(styles).toHaveLength(3);
  for (const [at, next] of styles.slice(1).entries()) {
    expect(next.y).toBeGreaterThan(styles[at].y);
    for (const name of ['scale', 'opacity', 'z'] as const) expect(next[name]).toBeLessThan(styles[at][name]);
  }
});

it.each([-1, 1])('moves the top card away beyond the distance and springs back short of it (%i)', async (way) => {
  await lobby([notice(1), notice(2)]);
  await press(line());
  animated();
  await drag(card()!, { x: way * 40, end: null });
  expect(shift(card()!)).toBe(way * 40);
  expect(turn(card()!) * way).toBeGreaterThan(0);
  await act(async () => { window.dispatchEvent(new PointerEvent('pointerup', { isPrimary: true, pointerId: 1, clientX: 100 + way * 40, clientY: 400 })); });
  await vi.waitFor(() => expect(shift(card()!)).toBe(0));
  expect(unread()).toEqual([2, 1]);
  await drag(card()!, { x: way * 120 });
  // Read when released, while the card is still on its way in the same direction.
  expect(unread()).toEqual([1]);
  expect(summary()).toBe('Summary 1');
  expect(leaving()).toHaveLength(1);
  await vi.waitFor(() => expect(shift(leaving()[0]) * way).toBeGreaterThan(0));
  expect(shift(leaving()[0].querySelector('.notice-card')!) * way).toBeGreaterThan(80);
  await vi.waitFor(() => expect(leaving()).toEqual([]));
  expect(places()).toHaveLength(1);
});

it('moves the top card away on a short fast flick', async () => {
  await lobby([notice(1), notice(2)]);
  await press(line());
  await drag(card()!, { x: -50, flick: true });
  expect(unread()).toEqual([1]);
});

/** The finger of an unfinished `drag` goes on to this place, or lets go there. */
const finger = (type: 'pointermove' | 'pointerup', clientX: number, clientY: number) => act(async () => {
  window.dispatchEvent(new PointerEvent(type, { isPrimary: true, pointerId: 1, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY }));
});

it.each([-1, 1])('follows a slanted swipe that is mostly sideways (%i)', async (way) => {
  await lobby([notice(1), notice(2)]);
  await press(line());
  animated();
  // The first movement seen is 30 px sideways and already 12 px down.
  await drag(card()!, { x: way * 60, y: 24, end: null });
  expect(shift(card()!)).toBe(way * 60);
  await finger('pointermove', 100 + way * 120, 440);
  await wait(150);
  expect(shift(card()!)).toBe(way * 120);
  await finger('pointerup', 100 + way * 120, 440);
  await vi.waitFor(() => expect(unread()).toEqual([1]));
});

it('stays with scrolling once a movement began mostly downwards', async () => {
  await lobby([notice(1), notice(2)]);
  await press(line());
  animated();
  await drag(card()!, { x: 24, y: 60, end: null });
  await finger('pointermove', 300, 460);
  await wait(60);
  expect(shift(card()!)).toBe(0);
  await finger('pointerup', 300, 460);
  await wait(60);
  expect(unread()).toEqual([2, 1]);
});

it('moves cards with the button and the arrow keys, one for each press, without waiting', async () => {
  await lobby([1, 2, 3, 4, 5, 6].map((id) => notice(id)));
  await press(line());
  animated();
  // The keyboard goes on after a card has left with the focused link.
  (inPanel('Open room') as HTMLElement).focus();
  await key(document.activeElement!, 'ArrowRight');
  expect(document.activeElement).toBe(panel());
  await key(document.activeElement!, 'ArrowLeft');
  await press(inPanel('Next'));
  expect(unread()).toEqual([3, 2, 1]);
  expect(summary()).toBe('Summary 3');
  expect(leaving()).toHaveLength(3);
  await vi.waitFor(() => expect(leaving().map((place) => Math.sign(shift(place)))).toEqual([1, -1, -1]));
  // On the tabs the same keys change the tab, and with a modifier or held down they move no card.
  const more = (init: KeyboardEventInit) => act(async () => panel()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, ...init })));
  await more({ altKey: true });
  await more({ repeat: true });
  await key(tabs()[0], 'ArrowRight');
  expect(chosen()).toBe('All');
  await more({});
  expect(unread()).toEqual([3, 2, 1]);
});

it('loses no card when a key moves the one that a finger still holds', async () => {
  await lobby([notice(1), notice(2), notice(3)]);
  await press(line());
  animated();
  await drag(card()!, { x: 120, end: null });
  await key(panel()!, 'ArrowLeft');
  await act(async () => { window.dispatchEvent(new PointerEvent('pointerup', { isPrimary: true, pointerId: 1, clientX: 220, clientY: 400 })); });
  await vi.waitFor(() => expect(leaving()).toEqual([]));
  expect(unread()).toEqual([2, 1]);
  expect(summary()).toBe('Summary 2');
});

it('leaves scrolling, a press on a link and the page behind alone', async () => {
  await lobby([notice(1), notice(2)]);
  await press(line());
  animated();
  await drag(card()!, { x: 90, y: 200, end: null });
  expect(shift(card()!)).toBe(0);
  await act(async () => { window.dispatchEvent(new PointerEvent('pointerup', { isPrimary: true, pointerId: 1, clientX: 190, clientY: 600 })); });
  await wait(60);
  // The browser took the gesture over.
  await drag(card()!, { x: 120, end: 'pointercancel' });
  expect(unread()).toEqual([2, 1]);
  await vi.waitFor(() => expect(shift(card()!)).toBe(0));

  // A mouse that swipes from a link and comes back short of the distance does not press it.
  const link = inPanel('Open room')!;
  await drag(link, { x: 40, end: null });
  await act(async () => {
    link.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, isPrimary: true, pointerId: 1, clientX: 140, clientY: 400 }));
    link.click();
  });
  await wait(60);
  expect(panel()).not.toBeNull();
  // A press that trembles does.
  await drag(link, { x: 5 });
  expect(unread()).toEqual([2, 1]);
  await press(link);
  expect(panel()).toBeNull();
  expect(app!.store.getState().view).toMatchObject({ id: project.id });
});

it('does not press the link where a swipe began when it moves and lets go within one frame', async () => {
  await lobby([notice(1), notice(2)]);
  await press(line());
  animated();
  const link = inPanel('Open room')!;
  const at = (type: string, clientX: number, buttons: number) => link.dispatchEvent(new PointerEvent(type, {
    bubbles: true, isPrimary: true, pointerId: 1, button: 0, buttons, clientX, clientY: 400,
  }));
  await act(async () => {
    at('pointerdown', 100, 1);
    at('pointermove', 220, 1);
    at('pointerup', 220, 0);
    link.click();
  });
  expect(panel()).not.toBeNull();
  expect(app!.store.getState().view).toMatchObject({ stream: 'lobby' });
  // It is still a swipe, and the next press on a link is a press.
  await vi.waitFor(() => expect(unread()).toEqual([1]));
  await press(inPanel('Open room'));
  expect(panel()).toBeNull();
  expect(app!.store.getState().view).toMatchObject({ id: project.id });
});

it('does not go back a page on a swipe from the left edge', async () => {
  await lobby([notice(1), notice(2)]);
  await press(line());
  await drag(card()!, { x: 200, from: 5 });
  expect(unread()).toEqual([1]);
  expect(app!.store.getState().view).toMatchObject({ stream: 'lobby' });
});

it('says with a check mark that everything is read once the last card has left', async () => {
  await lobby([notice(1)]);
  await press(line());
  await drag(card()!, { x: 120 });
  expect(card()).toBeNull();
  const empty = panel()!.querySelector('.notice-empty')!;
  expect(empty.textContent).toBe('Everything is read.');
  expect(empty.querySelector('svg')).not.toBeNull();
  expect(tabs()[0].textContent).toBe('Unread');
  expect(line()!.querySelector('.notice-badge')).toBeNull();
});

it('fades a card without sliding or tilting with reduced motion', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
  await lobby([notice(1), notice(2), notice(3)]);
  await press(line());
  animated();
  await drag(card()!, { x: 120, end: null });
  expect([shift(card()!), turn(card()!)]).toEqual([0, 0]);
  await act(async () => { window.dispatchEvent(new PointerEvent('pointerup', { isPrimary: true, pointerId: 1, clientX: 220, clientY: 400 })); });
  await vi.waitFor(() => expect(unread()).toEqual([2, 1]));
  await key(panel()!, 'ArrowLeft');
  expect(unread()).toEqual([1]);
  for (const place of leaving()) expect([shift(place), turn(place)]).toEqual([0, 0]);
  await vi.waitFor(() => expect(leaving()).toEqual([]));
});

/** The lobby of a server with a tab and a closed conversation in the room, and these notices. */
async function linked(notices: (server: { tab: string; closed: string }) => unknown[]) {
  const stream = `room:${project.id}`;
  const server = conversationServer(['lobby', stream]);
  const tab = server.add(stream, [['Tab', 'Done']]);
  const closed = server.add(stream, [['Closed', 'Done']], false);
  const lobbyTabs = '/api/lobby/conversations?open=1';
  await lobby(notices({ tab, closed }), 0, { answers: { [lobbyTabs]: server.get(lobbyTabs) } });
  const base = app!.get.getMockImplementation()!;
  app!.get.mockImplementation(async (path) => server.get(path) ?? base(path));
  app!.post.mockImplementation(async (path, body) => server.post(path, body as Record<string, unknown>) ?? {});
  const shown = () => shownKey(app!.store.getState(), stream);
  const tabs = () => [...app!.host.querySelectorAll('.tab-title')].map((title) => title.textContent);
  return { tab, closed, stream, shown, tabs };
}

it('names the conversation on the card and opens it from its link, a closed one as a tab', async () => {
  const room = await linked(({ closed }) => [notice(1, { conversation: { id: closed, title: 'Sort the list' } } as never)]);
  await press(line());
  expect(card()!.querySelector('.notice-conversation')!.textContent).toBe('Sort the list');
  await press(inPanel('All'));
  await press(panel()!.querySelector('.notice-row'));
  expect(panel()!.querySelector('.notice-whole .notice-conversation')!.textContent).toBe('Sort the list');
  await press(inPanel('Open room'));
  expect(panel()).toBeNull();
  expect(app!.store.getState().view?.stream).toBe(room.stream);
  expect(room.shown()).toBe(`${room.stream}/${room.closed}`);
  expect(app!.post).toHaveBeenCalledWith(`/api/rooms/sample/conversations/${room.closed}`, { open: true });
  expect(room.tabs()).toEqual(['Tab', 'Closed']);
});

it('opens the conversation from the report link too', async () => {
  const room = await linked(({ closed }) => [notice(1, { conversation: { id: closed, title: '' } } as never)]);
  await press(line());
  expect(card()!.querySelector('.notice-conversation')).toBeNull();
  await press(inPanel('Report'));
  expect(app!.store.getState().view?.report).toBe('result.md');
  expect(room.shown()).toBe(`${room.stream}/${room.closed}`);
});

it.each([
  ['a notice without a conversation', {}],
  ['a conversation that is not there', { conversation: { id: conversationId(99), title: 'Gone' } }],
])('opens the room as it was for %s', async (_name, data) => {
  const room = await linked(() => [notice(1, data as never)]);
  await press(line());
  await press(inPanel('Open room'));
  expect(panel()).toBeNull();
  expect(app!.store.getState().view?.stream).toBe(room.stream);
  expect(room.shown()).toBe(`${room.stream}/${room.tab}`);
  expect(room.tabs()).toEqual(['Tab']);
  expect(app!.store.getState().tabErrors).toEqual({});
});

it('reads a notice about an agent tool in both languages and links it to the settings', async () => {
  const behind = notice(1, {
    kind: 'tool-behind', project: null, summary: 'English only', links: { settings: true } as Notice['links'],
    tool: { name: 'codex', service: '1.0.0', project: '1.5.0', newest: '2.0.0', reason: 'service: the update command ended with exit code 1' },
  } as Partial<Notice>);
  const broken = notice(2, {
    kind: 'tool-not-working', project: null, summary: 'English only', links: { settings: true } as Notice['links'],
    tool: { name: 'codex', newest: '2.0.0', notWorking: [{ copy: 'project', what: 'copy' }, { copy: 'service', what: 'account' }] },
  } as Partial<Notice>);
  await lobby([behind, broken], 0, { language: 'ko' });
  await press(line());
  expect(card()!.textContent).toContain('도구 작동 안 함');
  expect(summary()).toBe('codex이(가) 2.0.0 업데이트 뒤 작동하지 않습니다: 작업방의 사본이 시작되지 않음, 서버의 계정이 로그아웃됨.');
  await press(inPanel('넘기기'));
  expect(card()!.textContent).toContain('도구 뒤처짐');
  expect(summary()).toBe('codex이(가) 아직 1.0.0 / 1.5.0입니다. 최신 버전은 2.0.0입니다. 마지막 업데이트 실패: service: the update command ended with exit code 1');
  await app!.unmount();

  await lobby([behind, broken]);
  await press(line());
  expect(card()!.textContent).toContain('Tool not working');
  expect(summary()).toBe('codex does not work after its update to 2.0.0: the copy of the rooms does not start, an account of the server is signed out.');
  await press(inPanel('Next'));
  expect(card()!.textContent).toContain('Tool behind');
  expect(summary()).toBe('codex is still at 1.0.0 / 1.5.0. The newest version is 2.0.0. The last update failed: service: the update command ended with exit code 1');
  await press(inPanel('Settings'));
  expect(panel()).toBeNull();
  expect(app!.store.getState().view).toMatchObject({ screen: 'settings' });
  // The agent tools are on this tab.
  expect(app!.host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toBe('GUSTA');
});
