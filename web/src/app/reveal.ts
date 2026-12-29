/** What ends the hold: the owner moves the screen themselves. */
const ownMoves = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Puts `section` at the top of `scroller` and keeps it there while the content of the scroller still changes its
 * height: a list above that loads later would push the section off the screen. Only the scroller moves:
 * `scrollIntoView` would also move the view that slides in around it. Returns what ends the hold.
 */
export function holdAtTop(scroller: HTMLElement, section: HTMLElement, scope: object = window): () => void {
  const place = () => { scroller.scrollTop += section.getBoundingClientRect().top - scroller.getBoundingClientRect().top; };
  place();
  if (!('ResizeObserver' in scope)) return () => {};
  const observer = new ResizeObserver(place);
  for (const child of scroller.children) observer.observe(child);
  const end = () => {
    observer.disconnect();
    for (const name of ownMoves) scroller.removeEventListener(name, end);
  };
  for (const name of ownMoves) scroller.addEventListener(name, end, { passive: true });
  return end;
}

/** Scrolls `row` sideways until `item`, placed by it, is in its middle. Only the row moves, as above. */
export function centreIn(row: HTMLElement | null, item?: HTMLElement | null) {
  if (row && item) row.scrollLeft = Math.max(0, item.offsetLeft - (row.clientWidth - item.offsetWidth) / 2);
}
