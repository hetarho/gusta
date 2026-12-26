// The room notices in a panel that comes down from the top edge (HYPER-29).
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useDragControls, useIsPresent } from 'motion/react';
import type { Notice } from '../../api/transport';
import { prefersReducedMotion, REDUCED_FADE, SURFACE_EASE, SURFACE_ENTER, SURFACE_LEAVE } from '../../app/motion';
import type { View } from '../../app/store';
import { t, type Language } from '../../i18n/strings';
import { noticeKey, type FollowLink } from './NoticeBody';
import type { Way } from './NoticeCard';
import { NoticeList } from './NoticeList';
import { UnreadNotices } from './UnreadNotices';

// A push on the grip closes the panel beyond this distance in CSS px or this speed in CSS px a second.
const PUSH_DISTANCE = 48;
const PUSH_SPEED = 400;
// Beyond its own height, so that its shadow leaves the screen too.
const ABOVE = '-110%';

const tabs = ['unread', 'all'] as const;
type Tab = typeof tabs[number];

type PanelProps = {
  notices: Notice[]; unread: Notice[]; lang: Language;
  read: (notice: Notice) => void; readAll: () => void; open: (view: View) => void; close: () => void;
  /** The control that opened the panel. */
  opener: RefObject<HTMLElement | null>;
  now?: () => Date;
};

function Surface({ notices, unread, lang, read, readAll, open, close, opener, now = () => new Date() }: PanelProps) {
  const present = useIsPresent();
  const dialog = useRef<HTMLDivElement>(null);
  const tabRow = useRef<HTMLDivElement>(null);
  const grip = useDragControls();
  const id = useId();
  const [tab, setTab] = useState<Tab>(unread.length ? 'unread' : 'all');
  // The notice on top keeps its place while newer ones arrive, and after a preview of it was opened.
  const [held, setHeld] = useState<string | null>(null);
  const top = notices.find((notice) => noticeKey(notice) === held) ?? unread[0];
  if (top && noticeKey(top) !== held) setHeld(noticeKey(top));
  const following = unread.filter((notice) => notice !== top);

  const ways = useRef(new Map<string, Way>());
  const moveAway = (way: Way) => {
    // Once only: a card on its way out can still be released by the finger that held it.
    if (!top || ways.current.has(noticeKey(top))) return;
    ways.current.set(noticeKey(top), way);
    // The keys must keep working when the card leaves with the focused link.
    if (document.activeElement?.closest('.notice-card')) dialog.current!.focus({ preventScroll: true });
    setHeld(following[0] ? noticeKey(following[0]) : null);
    read(top);
  };
  const moveAll = () => {
    // The button leaves with the last unread one.
    dialog.current!.focus({ preventScroll: true });
    // Also the one that is held although it was read, so the stack is empty.
    setHeld(null);
    readAll();
  };
  const follow: FollowLink = (notice, view) => {
    read(notice);
    if (!view) return;
    close();
    open(view);
  };
  const choose = (next: Tab) => {
    // One that was read in the list has left the stack.
    if (top && !unread.includes(top)) setHeld(null);
    setTab(next);
  };
  const onTabKey = (event: KeyboardEvent) => {
    const at = tabs.indexOf(tab);
    const next = { ArrowRight: (at + 1) % tabs.length, ArrowLeft: (at + tabs.length - 1) % tabs.length,
      Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    choose(tabs[next]);
    tabRow.current!.querySelectorAll<HTMLElement>('[role="tab"]')[next].focus();
  };

  // What lies behind the panel is covered, and Escape would not reach the panel from there.
  const keepFocus = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const stops = [...dialog.current!.querySelectorAll<HTMLElement>('button, a[href]')]
      .filter((stop) => stop.tabIndex >= 0 && !stop.closest('[inert]'));
    const first = stops[0];
    const last = stops[stops.length - 1];
    const { activeElement } = document;
    const leaves = event.shiftKey ? activeElement === first || activeElement === dialog.current : activeElement === last;
    if (!leaves) return;
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') close();
    if (event.key === 'Tab') keepFocus(event);
    // The tabs use the same keys. A key held down must not empty the stack, and with a modifier it is the browser's.
    if (tab !== 'unread' || event.defaultPrevented || event.repeat
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowLeft') moveAway(-1);
    else if (event.key === 'ArrowRight') moveAway(1);
  };

  useLayoutEffect(() => {
    if (present) {
      dialog.current!.focus({ preventScroll: true });
      return;
    }
    // Every way out ends here, also one that takes the lobby away with the panel.
    if (tab === 'unread' && top) read(top);
    // A lobby that comes back before it was gone must not open the panel again.
    close();
    const { activeElement } = document;
    if (!activeElement || activeElement === document.body || dialog.current!.contains(activeElement)) {
      opener.current?.focus({ preventScroll: true });
    }
  }, [present]);

  // The button that moves the last notice away leaves with it. Escape has to reach the panel afterwards.
  useLayoutEffect(() => {
    if (present && document.activeElement === document.body) dialog.current!.focus({ preventScroll: true });
  });

  const reduced = prefersReducedMotion();
  const enter = { duration: reduced ? REDUCED_FADE : SURFACE_ENTER, ease: SURFACE_EASE };
  const leave = { duration: reduced ? REDUCED_FADE : SURFACE_LEAVE, ease: SURFACE_EASE };
  const away = reduced ? { opacity: 0 } : { y: ABOVE };

  return (
    // A leaving panel takes no press, so what lies behind it can be used at once.
    <div className="notice-backdrop" inert={!present}>
      <motion.div className="notice-scrim" onClick={close}
        initial={{ opacity: 0 }} animate={{ opacity: 1, transition: enter }} exit={{ opacity: 0, transition: leave }} />
      <motion.div ref={dialog} className="notice-panel" role="dialog" aria-modal="true" aria-label={t(lang, 'notices')}
        tabIndex={-1} onKeyDown={onKey}
        initial={away} animate={{ ...(reduced ? { opacity: 1 } : { y: 0 }), transition: enter }}
        exit={{ ...away, transition: leave }}
        drag="y" dragListener={false} dragControls={grip} dragSnapToOrigin
        dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 1, bottom: 0 }}
        onDragEnd={(_event, { offset, velocity }) => {
          if (offset.y <= -PUSH_DISTANCE || (offset.y < 0 && velocity.y <= -PUSH_SPEED)) close();
        }}>
        <div className="notice-bar">
          <h2>{t(lang, 'notices')}</h2>
          <button type="button" className="tool" aria-label={t(lang, 'close')} onClick={close}>
            <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        {unread.length > 0 && (
          // A line of its own: at a large text size it takes no room from the tabs or the close button.
          <div className="chat-actions mb-2 shrink-0 justify-end">
            <button type="button" onClick={moveAll}>{t(lang, 'noticesReadAll')}</button>
          </div>
        )}
        <div ref={tabRow} className="notice-tabs" role="tablist" aria-label={t(lang, 'notices')} onKeyDown={onTabKey}>
          {tabs.map((name) => (
            <button key={name} type="button" role="tab" id={`${id}-${name}`} aria-selected={tab === name}
              aria-controls={tab === name ? `${id}-view` : undefined} tabIndex={tab === name ? 0 : -1}
              onClick={() => choose(name)}>
              {name === 'all' ? t(lang, 'noticesAll') : `${t(lang, 'noticesUnread')}${unread.length ? ` ${unread.length}` : ''}`}
            </button>
          ))}
        </div>
        <div className="notice-view" role="tabpanel" id={`${id}-view`} aria-labelledby={`${id}-${tab}`}>
          {tab === 'unread'
            ? <UnreadNotices notices={top ? [top, ...following] : []} lang={lang} now={now}
                ways={ways.current} moveAway={moveAway} open={follow} />
            : <NoticeList notices={notices} unread={unread} lang={lang} now={now} read={read} open={follow} />}
        </div>
        <div className="notice-grip" aria-hidden="true" onPointerDown={(event) => grip.start(event)} />
      </motion.div>
    </div>
  );
}

/** `shown` belongs to the caller: the panel never opens by itself. */
export function NoticePanel({ shown, ...panel }: PanelProps & { shown: boolean }) {
  // The panel leaves together with the view it belongs to. AnimatePresence drops portal children, so it lies inside.
  const visible = useIsPresent() && shown;
  // Every opening starts afresh, also while the last one is still on its way out.
  const [opening, setOpening] = useState({ visible, count: 0 });
  if (opening.visible !== visible) setOpening({ visible, count: opening.count + (visible ? 1 : 0) });
  return createPortal(<AnimatePresence>{visible && <Surface key={opening.count} {...panel} />}</AnimatePresence>, document.body);
}
