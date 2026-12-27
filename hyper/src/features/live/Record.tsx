// What Live lists under the hosted product (HYPER-54): branch previews, proposals without a choice, the sessions at work
// and the reports, each one folded line with its count. It only reads. A pick opens an address, a report or a new
// conversation with a request in its input box, and answers, starts, stops and changes nothing.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  appendReports, refreshReports, type ReadFailure, type RecordProposal, type RecordReads, type RecordSession,
  type ReportPage, type RoomRecord, type SessionKind,
} from '../../api/progress';
import { Report, safeLink, type ReportLoader } from '../../chat/Report';
import { ageLabel, fill, t, type Key, type Language } from '../../i18n/strings';
import { dayLabel, timeLabel } from '../notices/day';

export const RECORD_VIEW = { refreshMs: 30_000 };
/** How close to the end of the rows the next reports are asked for. */
const NEAR_END = 96;

const sessionKinds = {
  loop: 'recordLoop', scout: 'recordScout', worker: 'recordWorker', reviewer: 'recordReviewer', session: 'recordSession',
} as const satisfies Record<SessionKind, Key>;
/** The folded lines in their order. */
const parts = {
  previews: 'recordPreviews', proposals: 'recordProposals', sessions: 'recordSessions', reports: 'recordReports',
} as const satisfies Record<string, Key>;
type Part = keyof typeof parts;
const partNames = Object.keys(parts) as Part[];

/** What the picks of the rows do. A row whose pick is not given has no button. */
export type RecordPicks = { proposal?: (row: RecordProposal) => void };

/** The request that the pick of a proposal puts into the input box of a new conversation. The owner sends it. */
export const proposalRequest = (lang: Language, { id, title }: RecordProposal) =>
  fill(t(lang, 'recordRequest'), { title, id });

const joined = (...words: (string | null | undefined | false)[]) => words.filter(Boolean).join(' · ');

function dateTime(lang: Language, at: string) {
  const day = dayLabel(lang, at, new Date());
  return day && `${day} ${timeLabel(lang, at)}`;
}

type Shown = { record?: RoomRecord; settled?: boolean; failure?: ReadFailure };
type Listed = { page?: ReportPage; settled?: boolean; failure?: ReadFailure; more?: 'loading' | ReadFailure };

/** What was read of one room, read again when `roomState` changes and every `refreshMs` while the view is open. */
function useRecord(reads: RecordReads, roomId: string, roomState: string | undefined, online: boolean) {
  const [shown, setShown] = useState<Shown>({});
  const [listed, setListed] = useState<Listed>({});
  // Reads are numbered: an older answer never replaces a newer one.
  const asked = useRef(0);
  const taken = useRef({ record: 0, reports: 0 });
  const paging = useRef(false);

  const read = useCallback(() => {
    const request = ++asked.current;
    const newest = (part: keyof typeof taken.current) => {
      if (request < taken.current[part]) return false;
      taken.current[part] = request;
      return true;
    };
    void reads.progress(roomId).then((answer) => {
      if (!newest('record')) return;
      // What was read stays over a read that failed.
      setShown((before) => 'failure' in answer ? { ...before, settled: true, failure: answer.failure }
        : { settled: true, record: 'record' in answer ? answer.record : undefined });
    });
    void reads.reports(roomId).then((answer) => {
      if (!newest('reports')) return;
      setListed((before) => 'failure' in answer ? { ...before, settled: true, failure: answer.failure }
        : { settled: true, more: before.more, page: 'page' in answer ? refreshReports(before.page, answer.page) : undefined });
    });
  }, [reads, roomId]);

  useEffect(() => {
    if (!online) return;
    read();
    const timer = setInterval(read, RECORD_VIEW.refreshMs);
    return () => clearInterval(timer);
  }, [online, read, roomState]);

  const next = listed.page?.next;
  async function more() {
    if (!next || paging.current) return;
    paging.current = true;
    setListed((before) => ({ ...before, more: 'loading' }));
    const answer = await reads.reports(roomId, next);
    paging.current = false;
    setListed((before) => 'failure' in answer ? { ...before, more: answer.failure } : {
      ...before, more: undefined,
      // A first page that was read meanwhile can have replaced the rows this one follows.
      page: 'page' in answer && before.page?.next === next ? appendReports(before.page, answer.page) : before.page,
    });
  }

  return { shown, listed, read, more };
}

const Muted = ({ children }: { children: ReactNode }) => children ? <span className="block type-secondary text-muted">{children}</span> : null;

/** A row with its one button at the right. Without a pick it has none. */
function Row({ action, press, children }: { action?: string; press?: () => void; children: ReactNode }) {
  const id = useId();
  return (
    <li className="view-row">
      <div id={id} className="view-words">{children}</div>
      {press && (
        <div className="chat-actions shrink-0">
          <button type="button" aria-describedby={id} onClick={press}>{action}</button>
        </div>
      )}
    </li>
  );
}

function Session({ lang, row }: { lang: Language; row: RecordSession }) {
  const now = Date.now();
  const started = ageLabel(lang, row.startedAt ?? undefined, now), seen = ageLabel(lang, row.seenAt ?? undefined, now);
  return (
    <Row>
      <strong>{joined(t(lang, sessionKinds[row.kind]), row.tag)}</strong>
      <span className="block">{joined(row.task, row.question)}</span>
      <Muted>{joined(row.tool, row.model, started && fill(t(lang, 'recordStarted'), { age: started }),
        seen && fill(t(lang, 'recordSeen'), { age: seen }))}</Muted>
    </Row>
  );
}

/**
 * The view of Live: `children` is the hosted product, and the record stands under it. An opened report takes the view.
 */
export function RoomRecord({ lang, roomId, roomState, online, reads, report, openReport, loadReport, picks = {}, note, children }: {
  lang: Language; roomId: string; roomState?: string; online: boolean; reads: RecordReads;
  /** The report that is open. */
  report?: string; openReport: (name?: string) => void; loadReport: ReportLoader;
  picks?: RecordPicks;
  /** Says where what needs an answer stands. */
  note?: boolean;
  children?: ReactNode;
}) {
  const { shown: { record, failure: recordFailure, settled: recordRead }, listed, read, more } = useRecord(reads, roomId, roomState, online);
  const list = useRef<HTMLDivElement>(null);
  const place = useRef(0);
  const reading = Boolean(report);
  const { page } = listed;
  const failure = recordFailure ?? listed.failure;
  const settled = Boolean(recordRead && listed.settled);
  // A link to a report leads back to the reports.
  const [open, setOpen] = useState<Partial<Record<Part, boolean>>>(() => report ? { reports: true } : {});
  const id = useId();

  // The rows are where they were left when an opened report is closed.
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = place.current; }, [reading]);

  function loadNear() {
    const box = list.current;
    // A failed page waits for its button.
    if (!box || !open.reports || !online || listed.more || !page?.next) return;
    if (box.scrollHeight - box.clientHeight - box.scrollTop <= NEAR_END) void more();
  }

  // A page that does not fill the list brings no scroll event.
  useEffect(loadNear, [reading, online, page?.next, open.reports]);

  if (report) {
    return (
      <div key="report" className="chat-scroll">
        <div className="chat-actions px-3 pt-2">
          <button type="button" onClick={() => openReport(undefined)}>{t(lang, 'recordBack')}</button>
        </div>
        <Report lang={lang} roomId={roomId} name={report} load={loadReport} />
      </div>
    );
  }

  const counts: Record<Part, number | string> = {
    previews: record?.previews.length ?? 0, proposals: record?.proposals.length ?? 0, sessions: record?.sessions.length ?? 0,
    reports: page ? page.count ?? `${page.reports.length}${page.next ? '+' : ''}` : 0,
  };
  const rowsOf = (part: Part): ReactNode => {
    switch (part) {
      case 'previews':
        return record?.previews.map((row) => {
          const href = safeLink(row.url);
          return (
            <li key={row.id} className="view-row">
              <div className="view-words"><strong>{row.branch}</strong></div>
              {href && (
                <div className="chat-actions shrink-0">
                  <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`${t(lang, 'liveOpen')} ${row.branch}`}>
                    {t(lang, 'liveOpen')} ↗
                  </a>
                </div>
              )}
            </li>
          );
        });
      case 'proposals':
        return record?.proposals.map((row) => {
          const { proposal } = picks;
          return (
            <Row key={row.id} action={t(lang, 'recordPick')} press={proposal && (() => proposal(row))}>
              <strong>{row.title}</strong>
            </Row>
          );
        });
      case 'sessions':
        return record?.sessions.map((row, index) => <Session key={index} lang={lang} row={row} />);
      case 'reports':
        return page?.reports.map((row) => (
          <li key={row.name}>
            <button type="button" className="view-row" onClick={() => openReport(row.name)}>
              <span className="view-words">
                <strong>{row.title}</strong>
                <span className="line-clamp-2 type-secondary">{row.summary}</span>
                <Muted>{dateTime(lang, row.at)}</Muted>
              </span>
              <span className="chevron" aria-hidden="true">›</span>
            </button>
          </li>
        ));
    }
  };
  const lines = partNames.filter((part) => counts[part] !== 0);

  return (
    <div key="rows" ref={list} className="chat-scroll" onScroll={({ currentTarget }) => {
      place.current = currentTarget.scrollTop;
      loadNear();
    }}>
      {children}
      {!online && <p className="chat-card" role="status">{t(lang, 'recordLost')}</p>}
      {failure && (
        <div className="chat-card">
          <p className="error" role="alert">
            {failure.timeout ? t(lang, 'recordTimeout') : failure.detail || t(lang, 'recordError')}
          </p>
          {online && <div className="chat-actions"><button type="button" onClick={read}>{t(lang, 'retry')}</button></div>}
        </div>
      )}
      {!settled && online && <p className="mx-3 mt-3 type-secondary text-muted" role="status">{t(lang, 'recordLoading')}</p>}
      {lines.length > 0 && (
        <section className="record mx-3 mt-3 max-w-(--measure)" aria-label={t(lang, 'record')}>
          {lines.map((part) => (
            <div key={part}>
              <button type="button" className="menu-row record-line" aria-expanded={Boolean(open[part])} aria-controls={`${id}-${part}`}
                onClick={() => setOpen((before) => ({ ...before, [part]: !before[part] }))}>
                <span className="menu-text">{t(lang, parts[part])}</span>
                <span className="type-secondary text-muted tabular-nums">{counts[part]}</span>
                <span className="chevron" aria-hidden="true">{open[part] ? '⌄' : '›'}</span>
              </button>
              {open[part] && (
                <div id={`${id}-${part}`} className="chat-card mx-0">
                  <ul className="view-list">{rowsOf(part)}</ul>
                  {part === 'reports' && listed.more === 'loading' && <p role="status">{t(lang, 'loading')}</p>}
                  {part === 'reports' && listed.more && listed.more !== 'loading' && (
                    <>
                      <p className="error" role="alert">{listed.more.detail || t(lang, 'recordError')}</p>
                      <div className="chat-actions">
                        <button type="button" disabled={!online} onClick={() => void more()}>{t(lang, 'retry')}</button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          ))}
        </section>
      )}
      {note && settled && <p className="mx-3 mt-3 max-w-(--measure) type-secondary text-muted">{t(lang, 'recordInboxNote')}</p>}
    </div>
  );
}
