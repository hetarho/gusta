import { act, StrictMode, useState, type ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { AnimatePresence, motion } from 'motion/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConnectSheet } from '../domain/ConnectSheet';
import { SettingSheet } from '../setup/SettingSheet';
import type { Sheet as SheetState } from '../setup/sheet';
import { Sheet } from './Sheet';

type Played = {
  target: Element; frames: Keyframe[]; timing: KeyframeAnimationOptions; finish: () => void; cancel: () => void;
};

let played: Played[];
let host: HTMLElement;
let root: Root;

// jsdom draws nothing: this records what would be played.
function stubAnimate() {
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value(this: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    let finish!: () => void;
    let cancel!: () => void;
    const finished = new Promise<void>((resolve, reject) => { finish = resolve; cancel = () => reject(new Error('cancelled')); });
    finished.catch(() => {});
    played.push({ target: this, frames, timing, finish, cancel });
    return { finished, cancel };
  } });
}

const reduceMotion = () => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }));
const dialog = () => document.querySelector<HTMLElement>('.sheet-backdrop:not([inert]) [role="dialog"]');
const copies = () => [...document.querySelectorAll<HTMLElement>('.sheet-backdrop[inert]')];
const named = (name: string) => [...document.querySelectorAll('button')].find((button) => button.textContent === name)!;
const press = (name: string) => act(async () => { named(name).focus(); named(name).click(); });
const escape = () => act(async () => { dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
const render = (node: ReactNode) => act(async () => root.render(<StrictMode>{node}</StrictMode>));

function Caller({ portal = false, children = <p>Words</p> }: { portal?: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const sheet = <Sheet title="A sheet" close={() => setOpen(false)}>{children}</Sheet>;
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      {open && (portal ? createPortal(sheet, document.body) : sheet)}
    </>
  );
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  played = [];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  Reflect.deleteProperty(Element.prototype, 'animate');
  vi.unstubAllGlobals();
});

it.each([[false], [true]])('rises while its scrim fades in and leaves downwards while it fades out (portal %s)', async (portal) => {
  stubAnimate();
  await render(<Caller portal={portal} />);
  await press('Open');
  expect(copies()).toEqual([]);
  const [scrim, panel] = played.slice(-2);
  expect(scrim.target.className).toBe('sheet-scrim');
  expect(scrim.frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
  expect(panel.target).toBe(dialog());
  expect(panel.frames).toEqual([{ transform: 'translateY(110%)' }, { transform: 'none' }]);

  played = [];
  await escape();
  expect(dialog()).toBeNull();
  const [copy] = copies();
  expect(copies()).toHaveLength(1);
  expect(copy.parentElement).toBe(document.body);
  expect(copy.textContent).toBe('A sheetWords');
  expect(played.map(({ target }) => target.className)).toEqual(['sheet-scrim', 'sheet']);
  expect(played[0].frames.at(-1)).toEqual({ opacity: 0 });
  expect(played[1].frames.at(-1)).toEqual({ transform: 'translateY(110%)' });
  for (const { timing } of [scrim, panel, ...played]) {
    expect(timing.duration).toBeGreaterThanOrEqual(200);
    expect(timing.duration).toBeLessThanOrEqual(350);
  }
  await act(async () => played.forEach(({ finish }) => finish()));
  expect(copies()).toEqual([]);
});

it('takes no press and no focus while it leaves and is hidden from assistive technology', async () => {
  stubAnimate();
  await render(<Caller />);
  await press('Open');
  await escape();
  const [copy] = copies();
  expect(copy.hasAttribute('inert')).toBe(true);
  expect(copy.getAttribute('aria-hidden')).toBe('true');
  expect(copy.style.pointerEvents).toBe('none');
  // What lies behind works at once.
  await press('Open');
  expect(dialog()).not.toBeNull();
});

it('removes the leaving copy when its animation is cancelled', async () => {
  stubAnimate();
  await render(<Caller />);
  await press('Open');
  played = [];
  await escape();
  await act(async () => played[1].cancel());
  expect(copies()).toEqual([]);
});

it('leaves nothing behind without Element.animate', async () => {
  await render(<Caller portal />);
  await press('Open');
  await escape();
  expect(document.querySelector('.sheet-backdrop')).toBeNull();
});

it('keeps the look of the fields in the leaving copy but no secret', async () => {
  stubAnimate();
  await render(
    <Caller>
      <select defaultValue="b"><option>a</option><option>b</option></select>
      <input type="password" defaultValue="a-secret" />
    </Caller>,
  );
  await press('Open');
  await escape();
  const [copy] = copies();
  expect(copy.querySelector('select')!.value).toBe('b');
  expect(copy.querySelector('input')!.value).toBe('');
  expect(copy.outerHTML).not.toContain('a-secret');
});

it.each([[false], [true]])('forgets a typed token and the pressed button once the sheet is cancelled (animated %s)', async (animated) => {
  if (animated) stubAnimate();
  const view = (open: boolean) => open && (
    <ConnectSheet lang="en" title="Connect" field="base" label="Base" hint="" online connect={vi.fn()} close={() => void render(view(false))} />
  );
  await render(view(true));
  const token = dialog()!.querySelector<HTMLInputElement>('input[name="token"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(token, 'a-secret');
    token.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(token.value).toBe('a-secret');
  const cancel = named('Cancel');
  await press('Cancel');
  expect(token.isConnected).toBe(false);
  expect(token.value).toBe('');
  expect(token.outerHTML).not.toContain('a-secret');

  // A button that is still remembered would take the focus back as the opener of the next sheet.
  document.body.append(cancel);
  await render(<Sheet title="Next" close={() => {}}>Words</Sheet>);
  await render(null);
  expect(document.activeElement).toBe(document.body);
});

it('takes the focus and returns it to the control that opened it', async () => {
  await render(<Caller />);
  await press('Open');
  expect(document.activeElement).toBe(dialog());
  await escape();
  expect(document.activeElement).toBe(named('Open'));

  // Safari leaves the focus on the page when a button is pressed.
  await act(async () => { named('Open').blur(); named('Open').click(); });
  await escape();
  expect(document.activeElement).toBe(named('Open'));
});

it('returns the focus to the first opener when one sheet replaces another', async () => {
  const pair = (key: string | null) => (
    <>
      <button>Open</button>
      {key && <Sheet key={key} title={key} close={() => {}}><button>{`In ${key}`}</button></Sheet>}
    </>
  );
  await render(pair(null));
  named('Open').focus();
  await render(pair('one'));
  named('In one').focus();
  await render(pair('two'));
  expect(document.activeElement).toBe(dialog());
  expect(dialog()!.getAttribute('aria-label')).toBe('two');
  await render(pair(null));
  expect(document.activeElement).toBe(named('Open'));
});

it('leaves the focus alone when the opener is gone', async () => {
  const view = (open: boolean) => open ? <Sheet title="A sheet" close={() => {}}>Words</Sheet> : null;
  await render(<button>Open</button>);
  named('Open').focus();
  await render(view(true));
  await render(view(false));
  expect(document.activeElement).toBe(document.body);
});

it('closes at once with a view that slides away', async () => {
  const view = (shown: boolean) => (
    <AnimatePresence>
      {shown && <motion.div key="view" exit={{ x: 100 }}>View<Sheet title="A sheet" close={() => {}}>Words</Sheet></motion.div>}
    </AnimatePresence>
  );
  await render(view(true));
  expect(dialog()).not.toBeNull();
  await render(view(false));
  expect(host.textContent).toBe('View');
  expect(dialog()).toBeNull();
});

it('only fades, within 0.1 seconds, when motion is reduced', async () => {
  reduceMotion();
  stubAnimate();
  await render(<Caller />);
  await press('Open');
  await escape();
  expect(copies()).toHaveLength(1);
  expect(played.length).toBeGreaterThanOrEqual(4);
  for (const { frames, timing } of played) {
    expect(timing.duration).toBeLessThanOrEqual(100);
    expect(frames.every((frame) => !('transform' in frame) && 'opacity' in frame)).toBe(true);
  }
});

it('draws the settings sheet with the same component', async () => {
  stubAnimate();
  const close = vi.fn();
  const sheet = { suggestion: { key: 'agents', request: 'A request' }, phase: 'loading', policy: '', models: {} } as unknown as SheetState;
  await render(<SettingSheet lang="en" sheet={sheet} edit={() => {}} save={() => {}} close={close} />);
  expect(played.at(-1)!.target).toBe(dialog());
  await act(async () => document.querySelector<HTMLElement>('.sheet-backdrop')!.click());
  expect(close).toHaveBeenCalledOnce();
  await render(null);
  expect(copies()).toHaveLength(1);
});

it('answers a press by tone, and by scale only without reduced motion, never on a disabled button', () => {
  const theme = readFileSync('src/theme.css', 'utf8');
  const enabled = 'button:not(:disabled, [aria-disabled="true"]):active';
  const active = theme.split('\n').filter((line) => line.includes(':active'));
  expect(active).toHaveLength(2);
  for (const line of active) expect(line.trimStart().startsWith(`${enabled} {`)).toBe(true);
  expect(active[0]).toContain('opacity');
  const moving = theme.match(/@media \(prefers-reduced-motion: no-preference\) \{\n {4}button \{[\s\S]*?\n {2}\}/)![0];
  expect(moving).toContain(active[1]);
  expect(theme.replace(moving, '')).not.toMatch(/\bscale:/);
});

it.each([['far', 200, true], ['a little', 30, false]])('follows a push down on its mark and closes when it goes %s', async (_name, way, closes) => {
  const close = vi.fn();
  await render(<Sheet title="A sheet" close={close} dismissable><p>Words</p></Sheet>);
  const grip = dialog()!.querySelector('.sheet-grip')!;
  const point = (type: string, y: number, timeStamp: number) => act(async () => {
    const event = new MouseEvent(type, { bubbles: true, clientY: y });
    Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 1 }, timeStamp: { value: timeStamp } });
    grip.dispatchEvent(event);
  });
  await point('pointerdown', 100, 10);
  await point('pointermove', 100 + way, 500);
  expect(dialog()!.style.transform).toBe(`translateY(${way}px)`);
  await point('pointerup', 100 + way, 1000);
  expect(close).toHaveBeenCalledTimes(closes ? 1 : 0);
  if (!closes) expect(dialog()!.style.transform).toBe('');
});
