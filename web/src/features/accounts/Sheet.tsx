import { useEffect, useLayoutEffect, useRef, type PointerEvent, type ReactNode } from 'react';
import { useIsPresent } from 'motion/react';
import { prefersReducedMotion, REDUCED_FADE, SURFACE_ENTER, SURFACE_LEAVE, surfaceTiming } from '../../app/motion';
import { useLayer } from '../../app/phoneBack';

type SheetProps = { title: string; close: () => void; dismissable?: boolean; children: ReactNode };

// Beyond its own height, so that its shadow leaves the screen too.
const BELOW = 'translateY(110%)';

// The control pressed last. Safari does not focus a button on a press, so the focus alone does not name the opener.
let pressed: HTMLElement | null = null;
document.addEventListener('click', ({ target }) => {
  pressed = target instanceof Element ? target.closest<HTMLElement>('button, a[href], summary') : null;
}, true);

const parts = (backdrop: HTMLElement) => Array.from(backdrop.children) as [scrim: HTMLElement, panel: HTMLElement];

// jsdom has no Element.animate.
const canAnimate = () => typeof Element.prototype.animate === 'function';

function enter(backdrop: HTMLElement) {
  if (!canAnimate()) return [];
  const [scrim, panel] = parts(backdrop);
  const reduced = prefersReducedMotion();
  // Without a last frame each part goes to its own resting look, and no transform stays on the panel.
  const timing: KeyframeAnimationOptions = { ...surfaceTiming(reduced ? REDUCED_FADE : SURFACE_ENTER), fill: 'backwards' };
  return [
    scrim.animate([{ opacity: 0 }, { opacity: 1 }], timing),
    panel.animate(reduced ? [{ opacity: 0 }, { opacity: 1 }] : [{ transform: BELOW }, { transform: 'none' }], timing),
  ];
}

// A secret lives no longer than the sheet it was typed into.
function forgetSecrets(sheet: HTMLElement) {
  sheet.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach((input) => {
    input.value = '';
    input.removeAttribute('value');
  });
}

/**
 * React removes a closed sheet at once, so a copy of it leaves the screen instead and no caller has to wait for it.
 * The copy is taken while the sheet is still in the page. The returned function shows it.
 */
function leavingCopy(backdrop: HTMLElement) {
  const copy = backdrop.cloneNode(true) as HTMLElement;
  copy.setAttribute('inert', '');
  copy.setAttribute('aria-hidden', 'true');
  copy.style.pointerEvents = 'none';
  const twins = copy.querySelectorAll<HTMLElement>('*');
  const scrolled: [HTMLElement, number][] = [];
  backdrop.querySelectorAll('*').forEach((node, at) => {
    const twin = twins[at];
    if (node.scrollTop) scrolled.push([twin, node.scrollTop]);
    if (twin instanceof HTMLSelectElement) twin.value = (node as HTMLSelectElement).value;
  });
  forgetSecrets(copy);
  // A sheet closed while it still rises leaves from where it is.
  const [scrim, panel] = parts(backdrop).map((part) => {
    const { opacity, transform } = getComputedStyle(part);
    return { opacity: opacity || '1', transform: transform || 'none' };
  });

  return () => {
    document.body.append(copy);
    for (const [twin, top] of scrolled) twin.scrollTop = top;
    const reduced = prefersReducedMotion();
    const timing = surfaceTiming(reduced ? REDUCED_FADE : SURFACE_LEAVE);
    const [copyScrim, copyPanel] = parts(copy);
    const remove = () => copy.remove();
    // `finished` rejects when an animation is cancelled.
    Promise.all([
      copyScrim.animate([{ opacity: scrim.opacity }, { opacity: 0 }], timing).finished,
      copyPanel.animate(reduced ? [{ opacity: panel.opacity }, { opacity: 0 }]
        : [{ transform: panel.transform }, { transform: BELOW }], timing).finished,
    ]).then(remove, remove);
  };
}

/** A push of this many CSS px, or one this fast (px per ms), closes the sheet. */
const PUSH = 96;
const FLICK = 0.6;

/** The sheet follows a push, on its mark or on its content, by the way from the first contact. */
const follow = (panel: HTMLElement, way: number) => { panel.style.transform = `translateY(${way}px)`; };

/** The end of a push. One that was `cancelled`, or too short and slow, springs back. */
function release(panel: HTMLElement, push: { way: number; ms: number; cancelled: boolean }, close: () => void) {
  const { way, ms, cancelled } = push;
  const back = () => { panel.style.transform = ''; };
  if (!cancelled && (way > PUSH || (way > PUSH / 4 && way / Math.max(1, ms) > FLICK))) {
    // It leaves from where the finger let it go. One that stays goes back to its place.
    close();
    setTimeout(back, SURFACE_LEAVE * 1000);
    return;
  }
  back();
  if (way && canAnimate() && !prefersReducedMotion()) {
    panel.animate([{ transform: `translateY(${way}px)` }, { transform: 'none' }], { ...surfaceTiming(SURFACE_LEAVE), fill: 'backwards' });
  }
}

// A drag on these has a meaning of its own: the mark follows its own pointer, a field moves its caret, a slider its value.
const PRESSED_INPUTS = ['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'color'];
const KEEPS_DRAG = `.sheet-grip, textarea, select, [contenteditable], input${PRESSED_INPUTS.map((type) => `:not([type="${type}"])`).join('')}`;

// Safari gives a negative scrollTop while it bounces.
function atTop(from: Element, panel: HTMLElement) {
  for (let part: Element | null = from; part; part = part === panel ? null : part.parentElement) {
    if (part.scrollTop > 0) return false;
  }
  return true;
}

function selectionIn(panel: HTMLElement) {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !panel.contains(selection.anchorNode)) return null;
  return [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset];
}

/**
 * Lets one finger push the sheet down from its title and its content. Touch events, because pointer events are cancelled
 * once the browser scrolls. A mouse drag there selects text. Returns the function that stops it.
 */
function pushByContent(panel: HTMLElement, close: () => void) {
  let drop = () => {};

  function start({ target, touches, timeStamp: at }: TouchEvent) {
    if (touches.length !== 1 || !(target instanceof Element)) return;
    // A sheet drawn inside this one has a push of its own, and a drag beside it is not one on this sheet.
    if (target.closest('.sheet, .sheet-backdrop') !== panel || target.closest(KEEPS_DRAG) || !atTop(target, panel)) return;
    drop();
    const { identifier, clientX, clientY } = touches[0];
    const selected = selectionIn(panel);
    const own = (list: TouchList) => Array.from(list).find((touch) => touch.identifier === identifier);
    // `given-up`: a push that a second finger ended. The first finger moves nothing until it is lifted.
    let state: 'undecided' | 'push' | 'given-up' = 'undecided';
    let way = 0;

    function move(event: TouchEvent) {
      const touch = own(event.touches);
      if (!touch) return;
      const down = touch.clientY - clientY;
      const aside = Math.abs(touch.clientX - clientX);
      if (state === 'undecided') {
        if (!down && !aside) return;
        const selects = selectionIn(panel)?.some((part, index) => part !== selected?.[index]);
        // A move that cannot be cancelled: the browser scrolls already.
        if (down <= aside || !event.cancelable || selects) { drop(); return; }
        state = 'push';
      }
      if (event.cancelable) event.preventDefault();
      if (state !== 'push') return;
      way = Math.max(0, down);
      follow(panel, way);
    }
    function end(event: TouchEvent) {
      if (!own(event.changedTouches)) return;
      drop();
      if (state === 'push') release(panel, { way, ms: event.timeStamp - at, cancelled: event.type !== 'touchend' }, close);
    }
    function secondFinger() {
      if (state === 'undecided') drop();
      if (state !== 'push') return;
      state = 'given-up';
      release(panel, { way, ms: 0, cancelled: true }, close);
    }

    // On the touched element: one that is removed during the push still gets its events, but they reach the panel no more.
    target.addEventListener('touchmove', move as EventListener, { passive: false });
    target.addEventListener('touchend', end as EventListener);
    target.addEventListener('touchcancel', end as EventListener);
    document.addEventListener('touchstart', secondFinger, { capture: true, passive: true });
    drop = () => {
      target.removeEventListener('touchmove', move as EventListener);
      target.removeEventListener('touchend', end as EventListener);
      target.removeEventListener('touchcancel', end as EventListener);
      document.removeEventListener('touchstart', secondFinger, { capture: true });
      drop = () => {};
    };
  }

  // Safari settles at the first contact whether a move can be cancelled, so a listener that may do so is there before it.
  const mayCancel = () => {};
  panel.addEventListener('touchstart', start, { passive: true });
  panel.addEventListener('touchmove', mayCancel, { passive: false });
  return () => {
    drop();
    panel.removeEventListener('touchstart', start);
    panel.removeEventListener('touchmove', mayCancel);
  };
}

/** The mark at the top of a sheet that can be pushed down. The close button and Escape do the same without a drag. */
function Grip({ close }: { close: () => void }) {
  const from = useRef<{ y: number; at: number } | null>(null);
  const pushed = ({ clientY }: PointerEvent) => Math.max(0, clientY - (from.current?.y ?? clientY));
  function letGo(event: PointerEvent<HTMLDivElement>) {
    const { current } = from;
    const way = pushed(event);
    from.current = null;
    if (!current) return;
    release(event.currentTarget.parentElement!, { way, ms: event.timeStamp - current.at, cancelled: event.type !== 'pointerup' }, close);
  }
  return (
    <div className="sheet-grip" aria-hidden="true"
      onPointerDown={(event) => {
        if (!event.isPrimary) return;
        from.current = { y: event.clientY, at: event.timeStamp };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (from.current) follow(event.currentTarget.parentElement!, pushed(event));
      }}
      onPointerUp={letGo} onPointerCancel={letGo} />
  );
}

function OpenSheet({ title, close, dismissable = false, children }: SheetProps) {
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);

  // Layout effects: the first frame is drawn below the screen, and a sheet that replaces another one takes the focus
  // after the other one has returned it.
  useLayoutEffect(() => {
    const backdrop = root.current!;
    const { activeElement } = document;
    const opener = activeElement instanceof HTMLElement && activeElement !== document.body ? activeElement : pressed;
    // Scrolling to a panel that is still below the screen would move the page.
    dialog.current!.focus({ preventScroll: true });
    const entrance = enter(backdrop);
    return () => {
      const show = canAnimate() ? leavingCopy(backdrop) : null;
      entrance.forEach((animation) => animation.cancel());
      const focused = document.activeElement;
      if (opener?.isConnected && (!focused || focused === document.body || backdrop.contains(focused))) {
        opener.focus({ preventScroll: true });
      }
      // StrictMode runs this once for a sheet that stays.
      queueMicrotask(() => {
        if (backdrop.isConnected) return;
        forgetSecrets(backdrop);
        // The button that closed the sheet is still attached to it and would keep all of it in memory.
        if (!pressed?.isConnected) pressed = null;
        show?.();
      });
    };
  }, []);

  const latestClose = useRef(close);
  useLayoutEffect(() => { latestClose.current = close; });
  useEffect(() => dismissable ? pushByContent(dialog.current!, () => latestClose.current()) : undefined, [dismissable]);
  useLayer(dialog, close);

  return (
    <div ref={root} className="sheet-backdrop"
      onClick={(event) => { if (dismissable && event.target === event.currentTarget) close(); }}>
      <div className="sheet-scrim" />
      <div ref={dialog} className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          // This layer alone: no other one hears it, and the browser makes no close request of it.
          event.preventDefault();
          event.stopPropagation();
          close();
        }}>
        {dismissable && <Grip close={close} />}
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

/**
 * A panel over the client that rises from the bottom. `dismissable` also closes it on a tap outside or a push down
 * by its mark, its title or its content.
 * It closes at once with the view it belongs to and does not wait for that view's own way out.
 */
export function Sheet(props: SheetProps) {
  return useIsPresent() ? <OpenSheet {...props} /> : null;
}
