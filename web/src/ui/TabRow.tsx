// A row of tabs over one panel. The panel has the id `<id>-view` and is named by the chosen tab, `<id>-<name>`.
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { centreIn } from '../app/reveal';

export function TabRow<Name extends string>({ id, label, tabs, chosen, choose, className = '', oneLine = false }: {
  id: string; label: string; tabs: readonly { name: Name; text: string }[];
  chosen: Name; choose: (name: Name) => void; className?: string;
  /** The words never wrap. Where they do not fit, the row scrolls sideways and shows the chosen tab. */
  oneLine?: boolean;
}) {
  const row = useRef<HTMLDivElement>(null);
  const reveal = () => { if (oneLine) centreIn(row.current, row.current?.querySelector<HTMLElement>('[aria-selected="true"]')); };
  const words = tabs.map(({ text }) => text).join('/');
  useLayoutEffect(reveal, [oneLine, chosen, words]);
  // The screen was turned or the window resized.
  useEffect(() => {
    if (!oneLine || !('ResizeObserver' in window)) return;
    const observer = new ResizeObserver(reveal);
    observer.observe(row.current!);
    return () => observer.disconnect();
  }, [oneLine]);
  const onKey = (event: KeyboardEvent) => {
    const at = tabs.findIndex(({ name }) => name === chosen);
    const next = { ArrowRight: (at + 1) % tabs.length, ArrowLeft: (at + tabs.length - 1) % tabs.length,
      Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    choose(tabs[next].name);
    row.current!.querySelectorAll<HTMLElement>('[role="tab"]')[next].focus({ preventScroll: oneLine });
  };
  return (
    <div ref={row} className={`tab-row ${oneLine ? 'one-line ' : ''}${className}`} role="tablist" aria-label={label} onKeyDown={onKey}>
      {tabs.map(({ name, text }) => (
        <button key={name} type="button" role="tab" id={`${id}-${name}`} aria-selected={chosen === name}
          aria-controls={chosen === name ? `${id}-view` : undefined} tabIndex={chosen === name ? 0 : -1}
          onClick={() => choose(name)}>
          {text}
        </button>
      ))}
    </div>
  );
}
