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

type Finger = [y: number, x?: number, identifier?: number];

// jsdom has no TouchEvent constructor to rely on. `fingers` are those the event names: the ones on the screen, or the lifted one.
async function touch(target: Element, type: string, fingers: Finger[], timeStamp: number, cancelable = true) {
  const event = new Event(type, { bubbles: true, cancelable });
  const list = fingers.map(([clientY, clientX = 50, identifier = 0]) => ({ clientY, clientX, identifier }));
  const lifted = type === 'touchend' || type === 'touchcancel';
  Object.defineProperties(event, {
    touches: { value: lifted ? [] : list }, changedTouches: { value: list }, timeStamp: { value: timeStamp },
  });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}

const inSheet = (selector: string) => dialog()!.querySelector<HTMLElement>(selector)!;
const moved = () => dialog()!.style.transform;

it.each([
  ['title', 'h2', 'far', 97, 5000, true],
  ['content', 'p', 'far', 97, 5000, true],
  ['content', 'p', 'fast', 30, 40, true],
  ['content', 'button', 'far', 97, 5000, true],
  ['content', 'input[type="checkbox"]', 'far', 97, 5000, true],
  ['title', 'h2', 'a little', 96, 5000, false],
  ['content', 'p', 'a little', 30, 5000, false],
  ['content', 'p', 'fast but hardly', 24, 10, false],
])('follows a finger down on its %s (%s) and closes when it goes %s', async (_part, selector, _name, way, ms, closes) => {
  stubAnimate();
  const close = vi.fn();
  await render(<Sheet title="A sheet" close={close} dismissable><p>Words</p><button>Row</button><input type="checkbox" /></Sheet>);
  played = [];
  const part = inSheet(selector);
  await touch(part, 'touchstart', [[100]], 10);
  expect((await touch(part, 'touchmove', [[110]], 12)).defaultPrevented).toBe(true);
  expect(moved()).toBe('translateY(10px)');
  // Once it is a push it stays one, also sideways.
  expect((await touch(part, 'touchmove', [[100 + way, 300]], 15)).defaultPrevented).toBe(true);
  expect(moved()).toBe(`translateY(${way}px)`);
  await touch(part, 'touchend', [[100 + way, 300]], 10 + ms);
  expect(close).toHaveBeenCalledTimes(closes ? 1 : 0);
  if (closes) return;
  expect(moved()).toBe('');
  expect(played.map(({ frames }) => frames)).toEqual([[{ transform: `translateY(${way}px)` }, { transform: 'none' }]]);
});

const select = (selector: string) => getSelection()!.selectAllChildren(inSheet(selector));

type Left = { on?: string; to?: Finger; before?: () => void; during?: () => void; cancelable?: boolean };
it.each<[string, Left]>([
  ['the sheet is scrolled', { before: () => { dialog()!.scrollTop = 5; } }],
  ['a list under the finger is scrolled', { on: 'li', before: () => { inSheet('ul').scrollTop = 5; } }],
  ['a list reaches its top on the way', { on: 'li', before: () => { inSheet('ul').scrollTop = 5; }, during: () => { inSheet('ul').scrollTop = 0; } }],
  ['it goes up', { to: [90] }],
  ['it goes more sideways than down', { to: [110, 61] }],
  ['it goes as far sideways as down', { to: [110, 40] }],
  ['the browser scrolls already', { cancelable: false }],
  ['it starts on a text field', { on: 'input:not([type])' }],
  ['it starts on a password field', { on: 'input[type="password"]' }],
  ['it starts on a slider', { on: 'input[type="range"]' }],
  ['it starts on a text area', { on: 'textarea' }],
  ['it starts on a selection box', { on: 'select' }],
  ['it starts in editable text', { on: '[contenteditable] b' }],
  ['it selects text', { during: () => select('p') }],
])('leaves a drag on its content to the browser when %s', async (_name, { on = 'p', to = [110], before, during, cancelable }) => {
  const close = vi.fn();
  await render(
    <Sheet title="A sheet" close={close} dismissable>
      <p>Words</p><ul><li>Row</li></ul><input /><input type="password" /><input type="range" /><textarea /><select />
      <div contentEditable suppressContentEditableWarning><b>Text</b></div>
    </Sheet>,
  );
  before?.();
  const part = inSheet(on);
  await touch(part, 'touchstart', [[100]], 10);
  during?.();
  expect((await touch(part, 'touchmove', [to], 20, cancelable)).defaultPrevented).toBe(false);
  expect(moved()).toBe('');
  // It stays the browser's to its end.
  expect((await touch(part, 'touchmove', [[400]], 30)).defaultPrevented).toBe(false);
  expect(moved()).toBe('');
  await touch(part, 'touchend', [[400]], 40);
  expect(close).not.toHaveBeenCalled();
  getSelection()!.removeAllRanges();
});

it('is pushed while text that was selected before stays selected, and while Safari bounces', async () => {
  await render(<Sheet title="A sheet" close={() => {}} dismissable><p>Words</p></Sheet>);
  select('p');
  Object.defineProperty(dialog()!, 'scrollTop', { value: -3 });
  await touch(inSheet('p'), 'touchstart', [[100]], 10);
  await touch(inSheet('p'), 'touchmove', [[120]], 20);
  expect(moved()).toBe('translateY(20px)');
  getSelection()!.removeAllRanges();
});

it('is not pushed when a press outside does not close it', async () => {
  const close = vi.fn();
  await render(<Sheet title="A sheet" close={close}><p>Words</p></Sheet>);
  await touch(inSheet('p'), 'touchstart', [[100]], 10);
  expect((await touch(inSheet('p'), 'touchmove', [[300]], 20)).defaultPrevented).toBe(false);
  expect(moved()).toBe('');
  await touch(inSheet('p'), 'touchend', [[300]], 30);
  expect(close).not.toHaveBeenCalled();
});

it.each([['a second finger'], ['a touchcancel']])('springs back without closing on %s', async (name) => {
  const close = vi.fn();
  await render(<><button>Beside</button><Sheet title="A sheet" close={close} dismissable><p>Words</p></Sheet></>);
  const part = inSheet('p');
  await touch(part, 'touchstart', [[100]], 10);
  await touch(part, 'touchmove', [[300]], 20);
  expect(moved()).toBe('translateY(200px)');
  if (name === 'a touchcancel') await touch(part, 'touchcancel', [[300]], 30);
  else await touch(named('Beside'), 'touchstart', [[300], [10, 10, 1]], 30);
  expect(moved()).toBe('');
  await touch(part, 'touchmove', [[350]], 40);
  expect(moved()).toBe('');
  await touch(part, 'touchend', [[350]], 50);
  expect(close).not.toHaveBeenCalled();

  // The next touch pushes again.
  await touch(part, 'touchstart', [[100]], 60);
  await touch(part, 'touchmove', [[300]], 70);
  await touch(part, 'touchend', [[300]], 80);
  expect(close).toHaveBeenCalledOnce();
});

it('gives a touch up when a second finger comes before the first one moves', async () => {
  await render(<Sheet title="A sheet" close={() => {}} dismissable><p>Words</p></Sheet>);
  await touch(inSheet('p'), 'touchstart', [[100]], 10);
  await touch(inSheet('h2'), 'touchstart', [[100], [10, 10, 1]], 20);
  expect((await touch(inSheet('p'), 'touchmove', [[300]], 30)).defaultPrevented).toBe(false);
  expect(moved()).toBe('');
});

it('is pushed on when what the finger touched is removed, and closes with the latest close', async () => {
  const [first, latest] = [vi.fn(), vi.fn()];
  await render(<Sheet title="A sheet" close={first} dismissable><p>Words</p></Sheet>);
  const part = inSheet('p');
  await touch(part, 'touchstart', [[100]], 10);
  await touch(part, 'touchmove', [[150]], 20);
  await render(<Sheet title="A sheet" close={latest} dismissable>Other</Sheet>);
  expect(part.isConnected).toBe(false);
  await touch(part, 'touchmove', [[300]], 30);
  expect(moved()).toBe('translateY(200px)');
  await touch(part, 'touchend', [[300]], 40);
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledOnce();
});

it('leaves a drag on its mark to the mark, and one on a sheet inside it to that sheet', async () => {
  await render(<Sheet title="Outer" close={() => {}} dismissable><Sheet title="Inner" close={() => {}} dismissable><p>Words</p></Sheet></Sheet>);
  const [outer, inner] = document.querySelectorAll<HTMLElement>('.sheet');
  const drag = async (part: Element) => {
    await touch(part, 'touchstart', [[100]], 10);
    await touch(part, 'touchmove', [[120]], 20);
    const at = [outer.style.transform, inner.style.transform];
    await touch(part, 'touchend', [[120]], 5000);
    return at;
  };
  expect(await drag(outer.querySelector('.sheet-grip')!)).toEqual(['', '']);
  expect(await drag(inner.querySelector('p')!)).toEqual(['', 'translateY(20px)']);
  expect(await drag(outer.querySelector('.sheet-backdrop')!)).toEqual(['', '']);
});

it('follows the finger with reduced motion and returns without a slide', async () => {
  reduceMotion();
  stubAnimate();
  await render(<Sheet title="A sheet" close={() => {}} dismissable><p>Words</p></Sheet>);
  played = [];
  await touch(inSheet('p'), 'touchstart', [[100]], 10);
  await touch(inSheet('p'), 'touchmove', [[130]], 20);
  expect(moved()).toBe('translateY(30px)');
  await touch(inSheet('p'), 'touchend', [[130]], 5000);
  expect(moved()).toBe('');
  expect(played).toEqual([]);
});

it('closes on Escape alone: no sheet around it and no close request of the browser gets the key', async () => {
  const closed: string[] = [];
  await render(
    <Sheet title="Outer" close={() => closed.push('outer')}>
      {createPortal(<Sheet title="Inner" close={() => closed.push('inner')}><p>Words</p></Sheet>, document.body)}
    </Sheet>,
  );
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  await act(async () => { document.querySelector('[aria-label="Inner"]')!.dispatchEvent(event); });
  expect(closed).toEqual(['inner']);
  expect(event.defaultPrevented).toBe(true);
});
