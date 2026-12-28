import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { choiceLayout } from './Messages';
import { REST_MS, Toast, TOAST_MS, ToastPlace } from './Toast';

let host: HTMLElement;
let root: Root;
let places: Record<'top' | 'again' | 'coins', HTMLElement>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = true;
  host = document.createElement('div');
  places = { top: document.createElement('div'), again: document.createElement('div'), coins: document.createElement('div') };
  document.body.append(host, ...Object.values(places));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const show = (toasts: ReactNode) => act(async () => root.render(<ToastPlace.Provider value={places}>{toasts}</ToastPlace.Provider>));
const pass = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
// The frames in which a leaving one is taken away.
const settle = () => pass(100);
const lines = (place: keyof typeof places) => [...places[place].querySelectorAll('.toast p')].map(({ textContent }) => textContent);
const press = (place: keyof typeof places, label: string) => act(async () => places[place].querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());

it('stands toasts in their place, lets a passing one leave and closes a closable one for good', async () => {
  await show(<><Toast lang="en" passing>Passing</Toast><Toast lang="en" tone="caution" closable>Staying</Toast></>);
  expect([host.textContent, lines('top')]).toEqual(['', ['Passing', 'Staying']]);
  expect(places.top.querySelectorAll('[role="status"]')).toHaveLength(2);
  await pass(TOAST_MS);
  await settle();
  expect(lines('top')).toEqual(['Staying']);
  await press('top', 'Dismiss notice');
  await settle();
  expect(lines('top')).toEqual([]);
  await pass(REST_MS);
  expect(places.coins.querySelector('button')).toBeNull();
});

it('lets a warning rest as a coin that tells it again, and keeps one that cannot be closed', async () => {
  await show(<Toast lang="en" tone="caution">Behind</Toast>);
  await pass(REST_MS);
  await settle();
  expect([lines('top'), lines('again')]).toEqual([[], []]);
  await press('coins', 'Show the warning');
  expect(lines('again')).toEqual(['Behind']);
  expect(places.coins.querySelector('button')!.getAttribute('aria-expanded')).toBe('true');
  await press('again', 'Dismiss notice');
  await settle();
  expect(lines('again')).toEqual([]);
  expect(places.coins.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
});

it('starts a warning that is not urgent as its coin, and says it to a screen reader at once', async () => {
  await show(<Toast lang="en" tone="caution" closable resting>Server behind</Toast>);
  expect(lines('top')).toEqual([]);
  expect(host.querySelector('[role="status"]')!.textContent).toBe('Server behind');
  await press('coins', 'Show the warning');
  expect(lines('again')).toEqual(['Server behind']);
  await press('again', 'Dismiss notice');
  await settle();
  expect([host.textContent, places.coins.childElementCount]).toEqual(['', 0]);
});

it('says nothing about what is over before its time', async () => {
  await show(<Toast lang="en" tone="caution" told after={1000}>Connection lost</Toast>);
  await pass(900);
  expect(lines('top')).toEqual([]);
  await pass(200);
  expect(lines('top')).toEqual(['Connection lost']);
  expect(places.top.querySelector('[role="status"]')).toBeNull();
});

it.each([
  [['Yes', 'The working status'], 'grid'],
  [['Yes'], 'list'],
  [['Yes', 'Keep the draft and start over'], 'list'],
  [['네', '작업 상태를 먼저 보여 주기'], 'list'],
])('lays %j out as a %s', (options, layout) => {
  expect(choiceLayout(options)).toBe(layout);
});
