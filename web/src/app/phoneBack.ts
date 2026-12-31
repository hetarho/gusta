// The phone's Back key on Android Chrome (WEB-66): each press closes the top sheet or panel, or else leaves the screen.
import { useLayoutEffect, useRef, type RefObject } from 'react';

/** What is used of a `CloseWatcher`. It hears one close and is spent. */
export type Watcher = { onclose: ((event: Event) => void) | null; destroy: () => void };
export type WatcherFactory = () => Watcher;

/**
 * Android only: elsewhere a close watcher hears Escape, which would leave a screen that has no layer open. Without one
 * the history alone answers Back.
 */
export function browserWatcher(): WatcherFactory | undefined {
  const Native = (window as { CloseWatcher?: new () => Watcher }).CloseWatcher;
  return Native && /Android/i.test(navigator.userAgent) ? () => new Native() : undefined;
}

type Layer = { node: Element; close: () => void };

const layers = new Set<Layer>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

// The one that lies over the others is drawn later in the page.
const topLayer = () => [...layers].reduce<Layer | undefined>((top, layer) =>
  !top || top.node.compareDocumentPosition(layer.node) & Node.DOCUMENT_POSITION_FOLLOWING ? layer : top, undefined);

/** Makes `ref` a layer that Back closes by `close`, while it is `open`. A sheet or panel on its way out is not one. */
export function useLayer(ref: RefObject<Element | null>, close: () => void, open = true) {
  const latest = useRef(close);
  useLayoutEffect(() => { latest.current = close; });
  useLayoutEffect(() => {
    if (!open) return;
    const layer: Layer = { node: ref.current!, close: () => latest.current() };
    layers.add(layer);
    changed();
    return () => {
      layers.delete(layer);
      changed();
    };
  }, [open]);
}

/**
 * Keeps one watcher while there is something for Back to do: a layer, or a screen to leave. `sync` is called when the
 * screen may have changed, the layers tell by themselves.
 */
export function watchBack(create: WatcherFactory, screen: { shown: () => boolean; leave: () => void }) {
  let watcher: Watcher | null = null;
  function drop() {
    watcher?.destroy();
    watcher = null;
  }
  function sync() {
    if (!layers.size && !screen.shown()) return drop();
    if (watcher) return;
    watcher = create();
    // Only `close`: a request that cannot be cancelled must work too.
    watcher.onclose = () => {
      watcher = null;
      const top = topLayer();
      if (top) top.close();
      else if (screen.shown()) screen.leave();
      // A layer that refused to close, and what lies under it, waits for the next press.
      sync();
    };
  }
  listeners.add(sync);
  sync();
  return {
    sync,
    stop: () => {
      listeners.delete(sync);
      drop();
    },
  };
}
