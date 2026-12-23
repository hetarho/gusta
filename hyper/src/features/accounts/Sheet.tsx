import { useEffect, useRef, type ReactNode } from 'react';

/** A panel over the accounts view. `dismissable` also closes it on a tap outside. */
export function Sheet({ title, close, dismissable = false, children }: {
  title: string; close: () => void; dismissable?: boolean; children: ReactNode;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => { dialog.current?.focus(); }, []);
  return (
    <div className="sheet-backdrop"
      onClick={(event) => { if (dismissable && event.target === event.currentTarget) close(); }}>
      <div ref={dialog} className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        onKeyDown={(event) => { if (event.key === 'Escape') close(); }}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}
