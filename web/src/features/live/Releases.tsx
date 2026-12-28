// The release line at the top of Live and the record it opens (HYPER-55): the newest release with its date, the published
// one when it is another, and `waiting <n>` while entries wait. Opened, the waiting entries come first and then every
// release, newest first. It only reads: nothing here starts a release or publishes.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  appendReleases, refreshReleases, type ReleaseEntry, type ReleaseName, type ReleaseReads, type ReleaseRecord,
} from '../../api/releases';
import { fill, t, type Language } from '../../i18n/strings';
import { RECORD_VIEW } from './Record';

/** How close to the end of the record the next releases are asked for. */
const NEAR_END = 96;

/** The day of a YYMMDD date in the owner's language. A date of another form is shown as it is. */
export function releaseDay(lang: Language, date: string) {
  const [, year, month, day] = /^(\d\d)(\d\d)(\d\d)$/.exec(date) ?? [];
  const at = new Date(2000 + Number(year), Number(month) - 1, Number(day));
  return year && at.getDate() === Number(day)
    ? at.toLocaleDateString(lang, { year: 'numeric', month: 'long', day: 'numeric' }) : date;
}

const named = (lang: Language, { name, date }: ReleaseName) => [name, releaseDay(lang, date)].filter(Boolean).join(' · ');

type Read = { record?: ReleaseRecord; more?: 'loading' | { detail: string } };
export type Releases = Read & { loadMore(): void };

/** The record of one room, read again when `roomState` changes and every `refreshMs` while Live is open. */
export function useReleases(reads: ReleaseReads, roomId: string, roomState: string | undefined, online: boolean): Releases {
  const [read, setRead] = useState<Read>({});
  // Reads are numbered: an older answer never replaces a newer one.
  const asked = useRef(0);
  const paging = useRef(false);

  const first = useCallback(() => {
    const request = ++asked.current;
    void reads.releases(roomId).then((answer) => {
      if (request !== asked.current) return;
      // What was read stays over a read that failed.
      setRead((before) => 'failure' in answer ? before
        : 'record' in answer ? { ...before, record: refreshReleases(before.record, answer.record) } : {});
    });
  }, [reads, roomId]);

  useEffect(() => {
    if (!online) return;
    first();
    const timer = setInterval(first, RECORD_VIEW.refreshMs);
    return () => clearInterval(timer);
  }, [online, first, roomState]);

  const next = read.record?.next;
  const loadMore = useCallback(() => {
    if (!next || paging.current) return;
    paging.current = true;
    setRead((before) => ({ ...before, more: 'loading' }));
    void reads.releases(roomId, next).then((answer) => {
      paging.current = false;
      setRead((before) => 'failure' in answer ? { ...before, more: answer.failure } : {
        // A first page that was read meanwhile can have replaced the releases this one follows.
        record: 'record' in answer && before.record?.next === next ? appendReleases(before.record, answer.record) : before.record,
      });
    });
  }, [reads, roomId, next]);

  return { ...read, loadMore };
}

/** The line. It is absent without a record. */
export function ReleaseLine({ lang, record, open, controls, toggle }: {
  lang: Language; record?: ReleaseRecord; open: boolean; controls: string; toggle: () => void;
}) {
  if (!record) return null;
  const { newest, published, waiting } = record;
  return (
    <div className="release-line mx-3 mt-3 max-w-(--measure)">
      <button type="button" className="menu-row" aria-expanded={open} aria-controls={controls} onClick={toggle}>
        <span className="menu-text">
          <strong>{newest ? named(lang, newest) : t(lang, 'releaseNone')}</strong>
          {published && <span className="block type-secondary text-muted">{fill(t(lang, 'releasePublished'), { name: named(lang, published) })}</span>}
        </span>
        {waiting.length > 0 && <span className="type-secondary text-muted tabular-nums">{fill(t(lang, 'releaseWaiting'), { n: waiting.length })}</span>}
        <span className="chevron" aria-hidden="true">{open ? '⌄' : '›'}</span>
      </button>
    </div>
  );
}

const Entries = ({ entries }: { entries: ReleaseEntry[] }) => (
  <ul className="view-list">
    {entries.map(({ task, text }, index) => (
      <li key={index} className="view-row">
        <div className="view-words">{text}{task && <span className="type-secondary text-muted"> · {task}</span>}</div>
      </li>
    ))}
  </ul>
);

/** The opened record. It takes the view under the line, and its end asks for more releases. */
export function ReleaseList({ lang, id, online, releases: { record, more, loadMore }, near }: {
  lang: Language; id: string; online: boolean; releases: Releases;
  /** Whether the view is scrolled close to its end. */
  near: () => boolean;
}) {
  const next = record?.next;
  // A page that does not fill the view brings no scroll event. A failed page waits for its button.
  useEffect(() => { if (online && next && !more && near()) loadMore(); }, [online, next, more, near, loadMore]);
  if (!record) return null;
  return (
    <section id={id} className="release-record mx-3 max-w-(--measure)" aria-label={t(lang, 'releaseRecord')}>
      {record.waiting.length > 0 && (
        <div className="chat-card mx-0">
          <h3 className="type-heading-3">{fill(t(lang, 'releaseWaitingTitle'), { n: record.waiting.length })}</h3>
          <Entries entries={record.waiting} />
        </div>
      )}
      {record.releases.map((release) => (
        <div key={release.name} className="chat-card mx-0">
          <h3 className="type-heading-3">{release.name}</h3>
          <p className="type-secondary text-muted">{releaseDay(lang, release.date)}</p>
          <Entries entries={release.entries} />
        </div>
      ))}
      {more === 'loading' && <p role="status" className="mt-3 type-secondary text-muted">{t(lang, 'loading')}</p>}
      {more && more !== 'loading' && (
        <div className="chat-card mx-0">
          <p className="error" role="alert">{more.detail || t(lang, 'releaseError')}</p>
          <div className="chat-actions"><button type="button" disabled={!online} onClick={loadMore}>{t(lang, 'retry')}</button></div>
        </div>
      )}
    </section>
  );
}

/** The scrolling view of the opened record: the line, and the record alone under it. */
export function ReleaseView({ lang, online, releases, close }: { lang: Language; online: boolean; releases: Releases; close: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const near = useCallback(() => {
    const view = box.current;
    return Boolean(view) && view!.scrollHeight - view!.clientHeight - view!.scrollTop <= NEAR_END;
  }, []);
  const { more, loadMore } = releases;
  return (
    <div key="releases" ref={box} className="chat-scroll" onScroll={() => { if (online && !more && near()) loadMore(); }}>
      <ReleaseLine lang={lang} record={releases.record} open controls={id} toggle={close} />
      <ReleaseList lang={lang} id={id} online={online} releases={releases} near={near} />
    </div>
  );
}
