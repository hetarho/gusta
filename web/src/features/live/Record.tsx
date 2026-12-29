// The Progress tab of a room's Status (WEB-54): the tasks that no session holds, then proposals without a choice and the
// sessions at work, each one folded line with its count. It only reads. A pick opens a new conversation with a request in its input box, and
// answers, starts, stops and changes nothing.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  type ReadFailure, type RecordProposal, type RecordReads, type RecordSession, type RoomRecord, type SessionKind,
} from '../../api/progress';
import { Chevron } from '../../components/Chevron';
import { ageLabel, fill, t, type Key, type Language } from '../../i18n/strings';
import { Progress, showsProgress } from '../status/Progress';

export const RECORD_VIEW = { refreshMs: 30_000 };

const sessionKinds = {
  loop: 'recordLoop', scout: 'recordScout', worker: 'recordWorker', reviewer: 'recordReviewer', session: 'recordSession',
} as const satisfies Record<SessionKind, Key>;
/** The folded lines in their order. */
const parts = {
  proposals: 'recordProposals', sessions: 'recordSessions',
} as const satisfies Record<string, Key>;
type Part = keyof typeof parts;
const partNames = Object.keys(parts) as Part[];

/** What the picks of the rows do. A row whose pick is not given has no button. */
export type RecordPicks = { proposal?: (row: RecordProposal) => void };

/** The request that the pick of a proposal puts into the input box of a new conversation. The owner sends it. */
export const proposalRequest = (lang: Language, { id, title }: RecordProposal) =>
  fill(t(lang, 'recordRequest'), { title, id });

const joined = (...words: (string | null | undefined | false)[]) => words.filter(Boolean).join(' · ');

type Shown = { record?: RoomRecord; settled?: boolean; failure?: ReadFailure };

/** What was read of one room, read again when `roomState` changes and every `refreshMs` while the view is open. */
function useRecord(reads: RecordReads, roomId: string, roomState: string | undefined, online: boolean) {
  const [shown, setShown] = useState<Shown>({});
  // Reads are numbered: an older answer never replaces a newer one.
  const asked = useRef(0);
  const taken = useRef(0);

  const read = useCallback(() => {
    const request = ++asked.current;
    void reads.progress(roomId).then((answer) => {
      if (request < taken.current) return;
      taken.current = request;
      // What was read stays over a read that failed.
      setShown((before) => 'failure' in answer ? { ...before, settled: true, failure: answer.failure }
        : { settled: true, record: 'record' in answer ? answer.record : undefined });
    });
  }, [reads, roomId]);

  useEffect(() => {
    if (!online) return;
    read();
    const timer = setInterval(read, RECORD_VIEW.refreshMs);
    return () => clearInterval(timer);
  }, [online, read, roomState]);

  return { shown, read };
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
  const { reserved, finished } = row;
  return (
    <Row>
      <strong>{joined(t(lang, sessionKinds[row.kind]), row.tag)}</strong>
      <span className="block">{joined(row.task, row.question)}</span>
      {reserved !== null && (
        <span className="block tabular-nums">
          {finished === null ? fill(t(lang, 'recordReserved'), { n: reserved }) : fill(t(lang, 'recordReservedFinished'), { n: reserved, m: finished })}
        </span>
      )}
      <Muted>{joined(row.tool, row.model, started && fill(t(lang, 'recordStarted'), { age: started }),
        seen && fill(t(lang, 'recordSeen'), { age: seen }))}</Muted>
    </Row>
  );
}

export function RoomRecord({ lang, roomId, roomState, online, reads, picks = {}, note }: {
  lang: Language; roomId: string; roomState?: string; online: boolean; reads: RecordReads;
  picks?: RecordPicks;
  /** Says where what needs an answer stands. */
  note?: boolean;
}) {
  const { shown: { record, failure, settled }, read } = useRecord(reads, roomId, roomState, online);
  const [open, setOpen] = useState<Partial<Record<Part, boolean>>>({});
  const id = useId();

  const counts: Record<Part, number> = {
    proposals: record?.proposals.length ?? 0, sessions: record?.sessions.length ?? 0,
  };
  const rowsOf = (part: Part): ReactNode => {
    switch (part) {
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
    }
  };
  const lines = partNames.filter((part) => counts[part] !== 0);

  return (
    <div className="chat-scroll">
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
      {record && <Progress lang={lang} record={record} />}
      {lines.length > 0 && (
        <section className="record mx-3 mt-3 max-w-(--measure)" aria-label={t(lang, 'record')}>
          {lines.map((part) => (
            <div key={part}>
              <button type="button" className="menu-row record-line" aria-expanded={Boolean(open[part])} aria-controls={`${id}-${part}`}
                onClick={() => setOpen((before) => ({ ...before, [part]: !before[part] }))}>
                <span className="menu-text">{t(lang, parts[part])}</span>
                <span className="type-secondary text-muted tabular-nums">{counts[part]}</span>
                <Chevron direction={open[part] ? 'up' : 'down'} />
              </button>
              {open[part] && (
                <div id={`${id}-${part}`} className="chat-card mx-0">
                  <ul className="view-list">{rowsOf(part)}</ul>
                </div>
              )}
            </div>
          ))}
        </section>
      )}
      {settled && !failure && !lines.length && !(record && showsProgress(lang, record)) && <p className="mx-3 mt-3 type-secondary text-muted">{t(lang, 'progressEmpty')}</p>}
      {note && settled && lines.length > 0 && <p className="mx-3 mt-3 max-w-(--measure) type-secondary text-muted">{t(lang, 'recordInboxNote')}</p>}
    </div>
  );
}
