/** Of what the keyboard covers, in CSS px: less than this is the browser's own bars. */
const LEAST = 120;

/**
 * iOS lays the keyboard over the page and moves the page up under it, so the tabs would leave the screen. While the owner types in the client
 * it takes the part that is left instead (`data-keyboard` in theme.css). Where the keyboard shrinks the page nothing is covered and nothing
 * happens here. A sheet has its own place over the client.
 */
export function fitAboveKeyboard({ visualViewport: seen, document }: Pick<Window, 'visualViewport' | 'document'>) {
  if (!seen) return;
  const root = document.documentElement;
  function release() {
    root.removeAttribute('data-keyboard');
    for (const name of ['--view-top', '--view-height']) root.style.removeProperty(name);
  }
  function fit() {
    // The page is as high as before, and one that the owner zoomed keeps its size.
    const covers = root.clientHeight - seen!.height > LEAST && seen!.scale < 1.01;
    if (!covers || !document.activeElement?.closest('.shell')) return release();
    root.style.setProperty('--view-top', `${seen!.offsetTop}px`);
    root.style.setProperty('--view-height', `${seen!.height}px`);
    root.setAttribute('data-keyboard', '');
  }
  for (const change of ['resize', 'scroll']) seen.addEventListener(change, fit);
  return () => {
    for (const change of ['resize', 'scroll']) seen.removeEventListener(change, fit);
    release();
  };
}
