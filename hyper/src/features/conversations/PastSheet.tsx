// Every conversation of the lobby or of a room: its sheet and the button at the end of the tab line (HYPER-40).
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { pastConversations, pastNeedsOwner, type State } from '../../app/store';
import { t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { dayLabel, timeLabel } from '../notices/day';
import { stateTexts, tabState, titleOf } from './Tabs';

/** How close to the end of the list the next page is asked for. */
const NEAR_END = 96;

function timeOf(lang: Language, at: string) {
  const day = dayLabel(lang, at, new Date());
  return day && `${day} ${timeLabel(lang, at)}`;
}

type Past = {
  state: State; stream: string;
  /** Reads the list from its start, or with `more` its next page. */
  load: (more: boolean) => void;
  /** Shows a conversation. It opens no session and no tab. */
  show: (id: string) => void;
};

/** The sheet and what opens it, for the button at the end of the tab line and for the room's menu. */
export function usePastSheet({ state, stream, load, show }: Past) {
  const { lang, connection } = state;
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const askedMore = useRef(false);
  const online = connection === 'online';
  const past = state.past[stream];
  const rows = open ? pastConversations(state, stream) : [];

  function request(more: boolean) {
    askedMore.current = more;
    load(more);
  }

  function loadNear() {
    const rowsBox = list.current;
    if (!rowsBox || !online || past?.state !== 'ready' || !past.next) return;
    if (rowsBox.scrollHeight - rowsBox.clientHeight - rowsBox.scrollTop <= NEAR_END) request(true);
  }

  // A page that does not fill the list brings no scroll event.
  useEffect(loadNear, [open, past?.state, past?.next]);

  function start() {
    setOpen(true);
    if (online) request(false);
  }

  // Outside the view, which slides and whose line folds away.
  const sheet = open && createPortal(
    <Sheet title={t(lang, 'pastConversations')} close={() => setOpen(false)} dismissable>
      {!online && <p role="status">{t(lang, connection)}</p>}
      <div ref={list} className="past-list max-h-[60dvh] space-y-1 overflow-y-auto" onScroll={loadNear}>
        {rows.length > 0 && (
          <ul className="space-y-1">
            {rows.map((record) => {
              const mark = tabState(state, record);
              return (
                <li key={record.id}>
                  <button type="button" className="block w-full rounded-lg px-2 py-2 text-left -outline-offset-2 hover:bg-raised"
                    aria-current={record.id === state.places[stream]?.shown || undefined}
                    onClick={() => {
                      show(record.id);
                      setOpen(false);
                    }}>
                    <span className="past-title block truncate text-body font-semibold">{titleOf(lang, record)}</span>
                    <span className="flex flex-wrap items-center gap-x-2 text-muted">
                      <span className="past-time">{timeOf(lang, record.at)}</span>
                      {mark && (
                        <span className="past-state flex items-center gap-1">
                          <span className="tab-mark" data-state={mark} aria-hidden="true">{mark === 'question' && '?'}</span>
                          {t(lang, stateTexts[mark])}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {online && (past?.state === 'failed' ? (
          <>
            <p className="error" role="alert">{t(lang, 'pastError')}</p>
            <div className="chat-actions">
              <button type="button" onClick={() => request(askedMore.current)}>{t(lang, 'retry')}</button>
            </div>
          </>
        ) : past?.state !== 'ready' ? <p role="status">{t(lang, 'loading')}</p>
          : !rows.length && <p className="empty-line">{t(lang, 'pastEmpty')}</p>)}
      </div>
      <div className="chat-actions">
        <button type="button" onClick={() => setOpen(false)}>{t(lang, 'close')}</button>
      </div>
    </Sheet>, document.body);

  return { start, request, sheet };
}

export function PastConversations(props: Past) {
  const { state, stream } = props;
  const { lang } = state;
  const online = state.connection === 'online';
  const { start, request, sheet } = usePastSheet(props);
  const marked = pastNeedsOwner(state, stream);
  const label = t(lang, 'pastConversations');

  // The mark needs the closed conversations before the sheet is opened, also after the server was away.
  useEffect(() => { if (online) request(false); }, [online]);

  return (
    <div className="flex shrink-0 items-center border-b border-l border-edge px-1">
      <button type="button" className="tool relative -outline-offset-2" aria-haspopup="dialog"
        aria-label={marked ? `${label}, ${t(lang, 'pastNeedsOwner')}` : label}
        onClick={start}>
        <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" />
        </svg>
        <AnimatePresence initial={false}>
          {marked && (
            <motion.span className="past-mark unread-dot absolute top-1 right-1" aria-hidden="true"
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} />
          )}
        </AnimatePresence>
      </button>
      {sheet}
    </div>
  );
}
