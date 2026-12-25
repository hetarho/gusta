import { useLayoutEffect, useRef, type PointerEvent, type ReactNode } from 'react';
import { useIsPresent } from 'motion/react';
import { prefersReducedMotion, REDUCED_FADE, SURFACE_ENTER, SURFACE_LEAVE, surfaceTiming } from '../../app/motion';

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

/** The mark at the top of a sheet that can be pushed down. The close button and Escape do the same without a drag. */
function Grip({ close }: { close: () => void }) {
  const from = useRef<{ y: number; at: number } | null>(null);
  const pushed = ({ clientY }: PointerEvent) => Math.max(0, clientY - (from.current?.y ?? clientY));
  function release(event: PointerEvent<HTMLDivElement>) {
    const { current } = from;
    const panel = event.currentTarget.parentElement!;
    const way = pushed(event);
    from.current = null;
    if (!current || !way) return;
    const back = () => { panel.style.transform = ''; };
    if (event.type === 'pointerup' && (way > PUSH || (way > PUSH / 4 && way / Math.max(1, event.timeStamp - current.at) > FLICK))) {
      // It leaves from where the finger let it go. One that stays goes back to its place.
      close();
      setTimeout(back, SURFACE_LEAVE * 1000);
      return;
    }
    back();
    if (canAnimate() && !prefersReducedMotion()) {
      panel.animate([{ transform: `translateY(${way}px)` }, { transform: 'none' }], { ...surfaceTiming(SURFACE_LEAVE), fill: 'backwards' });
    }
  }
  return (
    <div className="sheet-grip" aria-hidden="true"
      onPointerDown={(event) => {
        if (!event.isPrimary) return;
        from.current = { y: event.clientY, at: event.timeStamp };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (from.current) event.currentTarget.parentElement!.style.transform = `translateY(${pushed(event)}px)`;
      }}
      onPointerUp={release} onPointerCancel={release} />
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

  return (
    <div ref={root} className="sheet-backdrop"
      onClick={(event) => { if (dismissable && event.target === event.currentTarget) close(); }}>
      <div className="sheet-scrim" />
      <div ref={dialog} className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        onKeyDown={(event) => { if (event.key === 'Escape') close(); }}>
        {dismissable && <Grip close={close} />}
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

/**
 * A panel over the client that rises from the bottom. `dismissable` also closes it on a tap outside or a push down.
 * It closes at once with the view it belongs to and does not wait for that view's own way out.
 */
export function Sheet(props: SheetProps) {
  return useIsPresent() ? <OpenSheet {...props} /> : null;
}
