// The open conversations of the lobby or of a room as the tabs of a browser, and the panel of the shown one (WEB-39).
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref, type UIEvent } from 'react';
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react';
import { conversationKey, isTemporary, type ConversationRecord } from '../../api/conversations';
import { REDUCED_FADE, SURFACE_EASE } from '../../app/motion';
import { marksRoom } from '../../api/rights';
import { openTabs } from '../../app/places';
import { isUnreadConversation, type State } from '../../app/store';
import { CloseIcon, GlobeIcon, TalkIcon } from '../../chat/icons';
import { fill, t, type Language } from '../../i18n/strings';

const MOVE = 0.18;
/** How much of a neighbour stays in sight beside the shown tab, in CSS px: the line goes on there. */
const PEEK = 24;
const tabId = (id: string) => `conversation-tab-${id}`;
const panelId = (stream: string) => `conversation-panel-${stream}`;
/** Whether the chat of a place is on the screen. */
export const hasPanel = (stream: string) => document.getElementById(panelId(stream)) !== null;
export const titleOf = (lang: Language, { title }: ConversationRecord) => title || t(lang, 'newConversation');

export const stateTexts = {
  question: 'question', stopped: 'stopped', working: 'working', unread: 'unread',
} as const;

/** What a tab or a row says about its conversation, the most urgent first. */
export function tabState(state: Pick<State, 'conversationMarks'>, record: ConversationRecord): keyof typeof stateTexts | undefined {
  if (record.state === 'question' || record.state === 'stopped') return record.state;
  if (record.state === 'working' || record.state === 'locked') return 'working';
  return isUnreadConversation(state, record) ? 'unread' : undefined;
}

/**
 * The React key of a conversation by id. A temporary one keeps its key when the server names it, so its tab and its chat
 * stay and with them the focus. A refused one gives way to an earlier conversation, which keeps its own key once a turn
 * ended in it: voice mode counts those turns.
 */
function useSteadyKeys(state: Pick<State, 'places' | 'conversations'>, stream: string) {
  const place = state.places[stream];
  const id = place?.shown ?? '';
  const [held, hold] = useState<{ id: string; keys: Record<string, string> }>({ id, keys: {} });
  let { keys } = held;
  if (held.id !== id) {
    const named = isTemporary(held.id) && !place?.records[held.id] && !state.conversations[conversationKey(stream, id)]?.finished;
    if (named) keys = { ...keys, [id]: held.id };
    hold({ id, keys });
  }
  return (of: string) => keys[of] ?? of;
}

function Tab({ lang, stream, record, mark, external, shown, stop, blocked, reduced, show, close, ref }: {
  lang: Language; stream: string; record: ConversationRecord; mark: ReturnType<typeof tabState>;
  shown: boolean;
  /** An external session commanded it while the room shows its mark (WEB-33). */
  external: boolean;
  /** The keyboard enters the line at this tab. */
  stop: boolean;
  blocked: boolean; reduced: boolean; show: () => void; close?: () => void; ref?: Ref<HTMLDivElement>;
}) {
  const title = titleOf(lang, record);
  return (
    // A closed tab that still fades takes no press.
    <motion.div ref={ref} role="presentation" className="conversation-tab" data-shown={shown} data-mark={record.mark} data-external={external || undefined} inert={!useIsPresent()}
      layout={reduced ? false : 'position'} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      transition={{ duration: reduced ? REDUCED_FADE : MOVE, ease: SURFACE_EASE }}
      // The middle button of a mouse closes a tab, as in a browser. It would start to scroll the line.
      onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
      onAuxClick={(event) => { if (event.button === 1) close?.(); }}>
      <button type="button" role="tab" id={tabId(record.id)} aria-selected={shown} tabIndex={stop ? 0 : -1}
        aria-controls={shown ? panelId(stream) : undefined} aria-keyshortcuts={close ? 'Delete' : undefined} onClick={show}>
        <span className="tab-slot" aria-hidden="true">
          {mark ? <span className="tab-mark" data-state={mark} aria-hidden="true">{mark === 'question' && '?'}</span> : <TalkIcon />}
        </span>
        <span className="tab-title">{title}</span>
        {/* The colour is never the only sign of a Yammy run (WEB-64). */}
        {record.mark && <span className="tab-word"><span className="sr-only">, </span>{t(lang, 'yammy')}</span>}
        {mark && <span className="sr-only">, {t(lang, stateTexts[mark])}</span>}
        {external && <span className="tab-globe"><GlobeIcon /><span className="sr-only">, {t(lang, 'tabExternal')}</span></span>}
      </button>
      {close && (
        // The other tabs are closed with Delete, so the keyboard does not stop at every button.
        <button type="button" className="tab-close" aria-label={fill(t(lang, 'conversationClose'), { title })}
          tabIndex={stop ? 0 : -1} disabled={blocked || isTemporary(record.id)} onClick={close}>
          <span aria-hidden="true"><CloseIcon /></span>
        </button>
      )}
    </motion.div>
  );
}

export function Tabs({ state, stream, show, close, dismissTab, dismissNew, add, end, readOnly }: {
  state: State; stream: string; show: (id: string) => void;
  /** None where a tab may not be closed. */
  close?: (id: string) => void;
  dismissTab: () => void; dismissNew: () => void;
  /** Stands right after the last tab, and beside `end` when the tabs scroll. */
  add?: ReactNode;
  /** Stays at the end of the line. */
  end?: ReactNode;
  /** Nothing starts a conversation here: only the server's conversations are tabs. */
  readOnly?: boolean;
}) {
  const { lang } = state;
  const line = useRef<HTMLDivElement>(null);
  const left = useRef<Element | null>(null);
  const reduced = Boolean(useReducedMotion());
  const place = state.places[stream];
  const tabs = openTabs(state, stream).filter(({ id }) => !readOnly || !isTemporary(id));
  const shown = place?.shown;
  const blocked = state.dev || state.connection !== 'online';
  const steadyKey = useSteadyKeys(state, stream);
  // The mark is a room's and shown to a trusted device only (WEB-33).
  const rights = stream.startsWith('room:') && !state.external ? state.rights[stream.slice('room:'.length)] : undefined;
  const commanded = marksRoom(rights) ? rights!.commanded : [];
  // A past conversation that is read has no tab.
  const entry = tabs.find(({ id }) => id === shown) ?? tabs[0];
  const order = tabs.map(({ id }) => id).join(' ');

  // Only the line scrolls: `scrollIntoView` would also move the view that slides in around it.
  function reveal() {
    const row = line.current;
    // By its id: a closed tab that still fades keeps its look.
    const tab = shown && document.getElementById(tabId(shown))?.parentElement;
    // A past conversation that is read has none.
    if (!row || !tab) return ends();
    const start = Math.max(0, tab.offsetLeft - PEEK);
    const end = Math.min(row.scrollWidth || Infinity, tab.offsetLeft + tab.offsetWidth + PEEK);
    if (start < row.scrollLeft) row.scrollLeft = start;
    else if (end > row.scrollLeft + row.clientWidth) row.scrollLeft = end - row.clientWidth;
    ends();
  }
  // Which ends of the line have further tabs: the stylesheet draws them under the edge there.
  function ends() {
    const row = line.current;
    if (!row) return;
    row.parentElement!.toggleAttribute('data-before', row.scrollLeft > 1);
    row.parentElement!.toggleAttribute('data-after', row.scrollWidth - row.clientWidth - row.scrollLeft > 1);
  }
  const latest = useRef(reveal);
  latest.current = reveal;
  useLayoutEffect(reveal, [shown, order]);
  // The screen was turned or the window resized.
  const lined = Boolean(place);
  useEffect(() => {
    const row = line.current;
    if (!row || !('ResizeObserver' in window)) return;
    const observer = new ResizeObserver(() => latest.current());
    observer.observe(row);
    return () => observer.disconnect();
  }, [lined]);

  // A closed tab that had the focus gives it to the shown one.
  useLayoutEffect(() => {
    const closed = left.current;
    left.current = null;
    const { activeElement } = document;
    if (!closed || (activeElement !== document.body && !closed.contains(activeElement))) return;
    if (shown) document.getElementById(tabId(shown))?.focus({ preventScroll: true });
  }, [order]);

  function closeTab(id: string) {
    if (!close || blocked || isTemporary(id)) return;
    const tab = document.getElementById(tabId(id))?.parentElement;
    left.current = tab?.contains(document.activeElement) ? tab : null;
    close(id);
  }

  // An arrow moves the focus only. Showing a conversation marks its result as read, so that takes a press.
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>('.conversation-tab:not([inert]) [role="tab"]')];
    const at = all.indexOf(event.target as HTMLElement);
    if (at < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    const next = { ArrowRight: (at + 1) % all.length, ArrowLeft: (at + all.length - 1) % all.length,
      Home: 0, End: all.length - 1 }[event.key];
    if (next !== undefined) all[next].focus();
    else if (event.key === 'Delete') closeTab(tabs[at].id);
    else return;
    event.preventDefault();
  }

  const error = (reason: true | string | undefined, dismiss: () => void) => reason !== undefined && (
    <div className="tab-error">
      <p className="error" role="alert">{reason === true ? t(lang, 'actionFailed') : reason}</p>
      <button type="button" onClick={dismiss}>{t(lang, 'close')}</button>
    </div>
  );
  return (
    <>
      {place && (
        <div className="tab-strip">
          <div className="tab-line">
            <div className="tab-window">
              <motion.div ref={line} layoutScroll className="conversation-tabs" role="tablist" onScroll={ends}
                aria-label={t(lang, 'conversationTabs')} aria-busy={!place.listed} onKeyDown={onKeyDown}>
                <AnimatePresence initial={false} mode="popLayout">
                  {tabs.map((record) => (
                    <Tab key={steadyKey(record.id)} lang={lang} stream={stream} record={record} mark={tabState(state, record)} external={commanded.includes(record.id)}
                      shown={record.id === shown} stop={record === entry} blocked={blocked} reduced={reduced} show={() => show(record.id)}
                      close={close && (() => closeTab(record.id))} />
                  ))}
                </AnimatePresence>
              </motion.div>
            </div>
            {add && <div className="tab-new">{add}</div>}
            <span className="tab-rest" aria-hidden="true" />
            {end}
          </div>
        </div>
      )}
      {error(state.tabErrors[stream]?.reason, dismissTab)}
      {error(state.conversationErrors[stream], dismissNew)}
    </>
  );
}

/** Where the owner was reading, by conversation key. One that is read at its end has no entry. */
export type ReadingPlaces = Map<string, number>;
const END = 48;

/**
 * The chat of the shown conversation. Each conversation has a chat of its own, so voice mode ends with a change and
 * never reads an old answer aloud.
 */
export function ConversationPanel({ state, stream, reading, children }: {
  state: State; stream: string; reading: ReadingPlaces; children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const place = state.places[stream];
  const id = place?.shown ?? '';
  const key = place ? conversationKey(stream, id) : stream;
  const chat = useSteadyKeys(state, stream)(id);

  // After the chat's own effect, which goes to the end. The event tells the chat that the owner is not there.
  useLayoutEffect(() => {
    const top = reading.get(key);
    const list = panel.current?.querySelector('.chat-scroll');
    if (!list || top === undefined) return;
    list.scrollTop = top;
    list.dispatchEvent(new Event('scroll'));
  }, [chat]);

  function onScroll({ target }: UIEvent) {
    if (!(target instanceof HTMLElement) || !target.classList.contains('chat-scroll')) return;
    if (target.scrollHeight - target.clientHeight - target.scrollTop <= END) reading.delete(key);
    else reading.set(key, target.scrollTop);
  }

  const record = place?.records[id];
  const isTab = openTabs(state, stream).some((tab) => tab.id === id);
  return (
    <div ref={panel} className="contents" onScrollCapture={onScroll} id={panelId(stream)}
      role={isTab ? 'tabpanel' : undefined} aria-labelledby={isTab ? tabId(id) : undefined}
      aria-label={!isTab && record ? titleOf(state.lang, record) : undefined}>
      <Fragment key={chat}>{children}</Fragment>
    </div>
  );
}
