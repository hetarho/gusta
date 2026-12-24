import { readFileSync } from 'node:fs';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Notice } from '../../api/transport';
import { NOTICE_READ_KEY } from '../../app/notice-read';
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
  .find((element) => element.getAttribute('aria-label') === name || element.textContent === name);
const card = () => panel()!.querySelector('.notice-card');
const summary = () => card()?.querySelector('.notice-summary')?.textContent;
const tabs = () => [...panel()!.querySelectorAll<HTMLElement>('[role="tab"]')];
const chosen = () => tabs().find((tab) => tab.getAttribute('aria-selected') === 'true')!.textContent;
const key = (target: Element, name: string) =>
  act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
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

it('closes on a push upwards on the grip and stays open after a short one', async () => {
  await lobby([notice(1)]);
  await press(line());
  const frame = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  const push = async (distance: number) => {
    const at = (type: string, y: number, buttons: number) => new PointerEvent(type, {
      bubbles: true, isPrimary: true, pointerId: 1, button: 0, buttons, clientX: 100, clientY: y,
    });
    const grip = panel()!.querySelector('.notice-grip')!;
    await act(async () => { grip.dispatchEvent(at('pointerdown', 400, 1)); });
    await frame();
    for (const part of [0.5, 1]) {
      await act(async () => { grip.dispatchEvent(at('pointermove', 400 - distance * part, 1)); });
      await frame();
    }
    // Held still, so that only the distance counts.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
    await act(async () => { grip.dispatchEvent(at('pointerup', 400 - distance, 0)); });
    await frame();
  };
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
    <NoticePanel shown notices={notices} unread={[notices[0]]} lang={lang} read={read} open={() => {}} close={() => {}}
      opener={createRef()} now={() => new Date(2026, 2, 1, 15)} />));
  await render('en');
  await press(inPanel('All'));
  const days = () => [...panel()!.querySelectorAll('h3')].map((day) => day.textContent);
  expect(days()).toEqual(['Today', 'Yesterday', 'February 20', 'December 31, 2025']);
  const rows = [...panel()!.querySelectorAll<HTMLElement>('.notice-row')];
  expect(rows.map((row) => row.querySelector('small')!.textContent)).toEqual(notices.map((entry) => entry.summary));
  expect(rows.map((row) => row.querySelector('.unread-dot') !== null)).toEqual([true, false, false, false, false]);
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
  expect(panel()!.querySelectorAll('.unread-dot')).toHaveLength(1);
  await press(tabs()[0]);
  expect(chosen()).toBe('Unread 1');
  expect(summary()).toBe('Summary 1');
});

it('scrolls a long notice and a long list inside a panel that stays on the screen', () => {
  const theme = readFileSync('src/theme.css', 'utf8');
  const rule = (selector: string) => theme.split(`\n  ${selector} {`)[1]?.split('}')[0] ?? '';
  expect(rule('.notice-panel')).toMatch(/overflow-y-auto[^]*max-height: min\(90dvh, 100%\)[^]*env\(safe-area-inset-top\)/);
  expect(rule('.notice-view')).toContain('min-h-36');
  for (const scroller of ['.notice-card', '.notice-days']) expect(rule(scroller)).toMatch(/min-h-0 overflow-y-auto/);
  for (const fixed of ['.notice-bar', '.notice-tabs', '.notice-next', '.notice-grip']) expect(rule(fixed)).toContain('shrink-0');
});
