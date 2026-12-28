// A project's inbox in its room (HYPER-45): read by kind, and settled one entry at a time. A confirmation is held while
// the sheet is open, so that it can be taken back without a request, and is sent when the sheet leaves.
import { useEffect, useRef, useState } from 'react';
import { INBOX_KINDS, type InboxActions, type InboxCounts, type InboxEntry, type InboxKind, type UnsavedEntries } from '../../api/inbox';
import type { Connection } from '../../api/transport';
import { fill, t, type Language } from '../../i18n/strings';
import { dayLabel } from '../notices/day';
import { unsavedText } from './UnsavedConfirmations';

/** How close to the end of the list the next page is asked for. */
const NEAR_END = 96;

type Filter = 'all' | InboxKind;
const filterNames = {
  all: 'inboxAll', waiting: 'inboxWaiting', parked: 'inboxParked', decided: 'inboxDecided', suggest: 'inboxSuggest',
} as const satisfies Record<Filter, string>;

type List = { entries: InboxEntry[]; next: string | null };
/** `before`: the page that was not read. */
type Failure = { filter: Filter; before?: string; reason: string };

// The record writes a day as YYMMDD.
function dayOf(lang: Language, date: string) {
  const [, year, month, day] = date.match(/^(\d\d)(\d\d)(\d\d)$/) ?? [];
  return year ? dayLabel(lang, `20${year}-${month}-${day}T00:00`, new Date()) : date;
}

function Entry({ lang, entry, filtered, online, confirm, quote }: {
  lang: Language; entry: InboxEntry;
  /** The chosen filter already says the kind. */
  filtered: boolean; online: boolean; confirm: () => void; quote: () => void;
}) {
  const [whole, setWhole] = useState(false);
  const { kind, refs, date, text } = entry;
  return (
    <li className="inbox-row" data-kind={kind}>
      <p className="inbox-meta">
        <span className={filtered ? 'inbox-kind sr-only' : 'inbox-kind'}>{t(lang, filterNames[kind])}</span>
        <span>{[refs.join(' '), dayOf(lang, date)].filter(Boolean).join(' · ')}</span>
      </p>
      <button type="button" className="inbox-text" aria-expanded={whole} onClick={() => setWhole(!whole)}>
        <span className={whole ? 'block' : 'line-clamp-3'}>{text}</span>
      </button>
      <div className="chat-actions">
        {kind === 'waiting' ? <button type="button" onClick={quote}>{t(lang, 'inboxAnswer')}</button>
          : <button type="button" disabled={!online} onClick={confirm}>{t(lang, 'inboxConfirm')}</button>}
        {kind === 'decided' && <button type="button" onClick={quote}>{t(lang, 'inboxChange')}</button>}
      </div>
    </li>
  );
}

export function Inbox({ lang, project, connection, actions, unsaved, kind, quote }: {
  lang: Language;
  project: string;
  connection: Connection;
  actions: InboxActions;
  /** The confirmations sent earlier that were not saved. */
  unsaved?: UnsavedEntries;
  /** The kind that is chosen first. Without it every kind is shown. */
  kind?: InboxKind;
  /** Closes the sheet and puts the words into the input box of the open conversation. */
  quote: (text: string) => void;
}) {
  const online = connection === 'online';
  const [filter, setFilter] = useState<Filter>(kind ?? 'all');
  // What was read, by filter. A failed read leaves it as it is.
  const [lists, setLists] = useState<Partial<Record<Filter, List>>>({});
  const [counts, setCounts] = useState<InboxCounts | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [held, setHeld] = useState<InboxEntry[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Reads are numbered: an older answer never replaces a newer one.
  const asked = useRef(0);
  const newest = useRef<Partial<Record<Filter, number>>>({});
  const reading = useRef(new Set<Filter>());
  const counted = useRef(0);
  const leaving = useRef<string[]>([]);

  async function read(which: Filter, before?: string) {
    const request = ++asked.current;
    newest.current[which] = request;
    reading.current.add(which);
    setFailure(null);
    const answer = await actions.load(project, which === 'all' ? undefined : which, before);
    if (newest.current[which] !== request) return;
    reading.current.delete(which);
    if (!answer.ok) {
      setFailure({ filter: which, before, reason: answer.refusal });
      return;
    }
    const { entries, next } = answer.data;
    if (request > counted.current) {
      counted.current = request;
      setCounts(answer.data.counts);
    }
    setLists((all) => {
      // One row for each id: an entry can come twice when the inbox changed between two pages.
      const shown = before ? all[which]?.entries ?? [] : [];
      const known = new Set(shown.map(({ id }) => id));
      return { ...all, [which]: { entries: [...shown, ...entries.filter(({ id }) => !known.has(id))], next } };
    });
  }

  useEffect(() => { if (online) void read(filter); }, [project, online, filter]);

  useEffect(() => () => actions.confirm(project, leaving.current), []);

  const gone = new Set(held.map(({ id }) => id));
  // One that is confirmed again waits with the others. Taken back, it is told again.
  const reasons = Object.entries(unsaved ?? {}).filter(([id]) => !gone.has(id)).map(([, reason]) => reason);
  const page = lists[filter];
  const rows = page?.entries.filter(({ id }) => !gone.has(id)) ?? [];
  const failed = failure?.filter === filter ? failure : null;

  function loadNear() {
    const box = list.current;
    // A failed page waits for its button.
    if (!box || !online || !page?.next || failed || reading.current.has(filter)) return;
    if (box.scrollHeight - box.clientHeight - box.scrollTop <= NEAR_END) void read(filter, page.next);
  }

  // A page that does not fill the list brings no scroll event, and neither does a row that was confirmed.
  useEffect(loadNear, [filter, online, page?.next, rows.length]);

  function hold(entries: InboxEntry[]) {
    leaving.current = entries.map(({ id }) => id);
    setHeld(entries);
    // The pressed button goes away with its row: the focus stays in the sheet.
    root.current?.focus({ preventScroll: true });
  }

  const left = (kind: InboxKind) => Math.max(0, counts![kind] - held.filter((entry) => entry.kind === kind).length);
  const countOf = (which: Filter) => which === 'all' ? INBOX_KINDS.reduce((sum, kind) => sum + left(kind), 0) : left(which);

  return (
    <div ref={root} className="inbox" tabIndex={-1}>
      <div className="chat-actions setting-choices" role="group" aria-label={t(lang, 'inboxKind')}>
        {(['all', ...INBOX_KINDS] as const).map((which) => (
          <button key={which} type="button" aria-pressed={which === filter} onClick={() => setFilter(which)}>
            {[t(lang, filterNames[which]), counts && countOf(which)].filter((part) => part !== null).join(' ')}
          </button>
        ))}
      </div>
      {!online && <p role="status">{t(lang, connection)}</p>}
      {reasons.length > 0 && <p className="error" role="alert">{unsavedText(lang, reasons)}</p>}
      <div key={filter} ref={list} className="inbox-list" onScroll={loadNear}>
        {rows.length > 0 && (
          <ul>
            {rows.map((entry) => (
              <Entry key={entry.id} lang={lang} entry={entry} filtered={filter !== 'all'} online={online} confirm={() => hold([...held, entry])}
                quote={() => quote(entry.text)} />
            ))}
          </ul>
        )}
        {failed ? (
          <>
            <p className="error" role="alert">{failed.reason || t(lang, 'inboxUnread')}</p>
            <div className="chat-actions">
              <button type="button" disabled={!online} onClick={() => void read(filter, failed.before)}>{t(lang, 'retry')}</button>
            </div>
          </>
        ) : online && (!page ? <p role="status">{t(lang, 'loading')}</p>
          : page.next ? null : !rows.length && <p className="empty-line">{t(lang, 'inboxEmpty')}</p>)}
      </div>
      {held.length > 0 && (
        <div className="chat-actions inbox-held">
          <p role="status">{fill(t(lang, 'inboxHeld'), { n: held.length })}</p>
          <button type="button" onClick={() => hold(held.slice(0, -1))}>{t(lang, 'inboxTakeBack')}</button>
        </div>
      )}
    </div>
  );
}
