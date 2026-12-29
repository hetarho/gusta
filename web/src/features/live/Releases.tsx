// The release record (WEB-55): what the Change Log shows, and the names that the card of the hosted product takes from
// it. It only reads: nothing here starts a release or publishes.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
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

export const named = (lang: Language, { name, date }: ReleaseName) => [name, releaseDay(lang, date)].filter(Boolean).join(' · ');

type Read = {
  record?: ReleaseRecord; settled?: boolean; failure?: { detail: string }; more?: 'loading' | { detail: string };
};
export type Releases = Read & { read(): void; loadMore(): void };

/**
 * The record of one room, read again when `roomState` changes and every `refreshMs` while Status is open. Also when it was
 * read for another version than the one that Live says was published at `publishedAt`.
 */
export function useReleases(reads: ReleaseReads, roomId: string, roomState: string | undefined, publishedAt: string | undefined,
  online: boolean): Releases {
  const [read, setRead] = useState<Read>({});
  // Reads are numbered: an older answer never replaces a newer one.
  const asked = useRef(0);
  const paging = useRef(false);

  const first = useCallback(() => {
    const request = ++asked.current;
    void reads.releases(roomId).then((answer) => {
      if (request !== asked.current) return;
      // What was read stays over a read that failed.
      setRead((before) => 'failure' in answer ? { ...before, settled: true, failure: answer.failure }
        : 'record' in answer ? { more: before.more, settled: true, record: refreshReleases(before.record, answer.record) }
          : { settled: true });
    });
  }, [reads, roomId]);

  useEffect(() => {
    if (!online) return;
    first();
    const timer = setInterval(first, RECORD_VIEW.refreshMs);
    return () => clearInterval(timer);
  }, [online, first, roomState]);

  const readFor = read.record?.publishedAt;
  useEffect(() => {
    if (online && publishedAt && readFor !== undefined && readFor !== publishedAt) first();
  }, [online, first, publishedAt, readFor]);

  const next = read.record?.next;
  const loadMore = useCallback(() => {
    if (!next || paging.current) return;
    paging.current = true;
    setRead((before) => ({ ...before, more: 'loading' }));
    void reads.releases(roomId, next).then((answer) => {
      paging.current = false;
      setRead((before) => 'failure' in answer ? { ...before, more: answer.failure } : {
        ...before, more: undefined,
        // A first page that was read meanwhile can have replaced the releases this one follows.
        record: 'record' in answer && before.record?.next === next ? appendReleases(before.record, answer.record) : before.record,
      });
    });
  }, [reads, roomId, next]);

  return { ...read, read: first, loadMore };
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

/** Says that the record could not be read, so that it does not look like a project without releases. */
export function ReadFailed({ lang, online, failure, read }: { lang: Language; online: boolean } & Pick<Releases, 'failure' | 'read'>) {
  if (!failure) return null;
  return (
    <div className="chat-card">
      <p className="error" role="alert">{failure.detail || t(lang, 'releaseReadError')}</p>
      {online && <div className="chat-actions"><button type="button" onClick={read}>{t(lang, 'retry')}</button></div>}
    </div>
  );
}

/** The Change Log tab: the waiting entries, then the releases newest first. Its end asks for more of them. */
export function ChangeLog({ lang, online, releases: { record, settled, failure, more, read, loadMore }, place }: {
  lang: Language; online: boolean; releases: Releases;
  /** Where the owner left the log. */
  place: MutableRefObject<number>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const near = useCallback(() => {
    const view = box.current;
    return Boolean(view) && view!.scrollHeight - view!.clientHeight - view!.scrollTop <= NEAR_END;
  }, []);
  useLayoutEffect(() => { box.current!.scrollTop = place.current; }, []);
  const next = record?.next;
  // A page that does not fill the view brings no scroll event. A failed page waits for its button.
  useEffect(() => { if (online && next && !more && near()) loadMore(); }, [online, next, more, near, loadMore]);
  const empty = record ? !record.waiting.length && !record.releases.length : settled && !failure;
  return <>
    {/* Over what was read before and outside what scrolls: the owner sees it wherever they are in the log. */}
    <ReadFailed lang={lang} online={online} failure={failure} read={read} />
    <div ref={box} className="chat-scroll" onScroll={({ currentTarget }) => {
      place.current = currentTarget.scrollTop;
      if (online && !more && near()) loadMore();
    }}>
      {!online && <p className="chat-card" role="status">{t(lang, 'recordLost')}</p>}
      {!settled && online && <p className="mx-3 mt-3 type-secondary text-muted" role="status">{t(lang, 'loading')}</p>}
      {empty && <p className="mx-3 mt-3 type-secondary text-muted">{t(lang, 'changeLogEmpty')}</p>}
      {record && (
        <section className="release-record mx-3 max-w-(--measure)" aria-label={t(lang, 'releaseRecord')}>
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
      )}
    </div>
  </>;
}
