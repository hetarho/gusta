// A room's Live view (HYPER-48): the project's product, alone at the top, the press that publishes under it and the rows
// that open its sheets. Under them stands the record of the room (HYPER-54), and above them the release line (HYPER-55).
import { useCallback, useEffect, useId, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { LIVE_VIEW, stepNames, type LiveChange, type LiveRoom, type LiveSource, type LiveState } from '../../api/live';
import type { RecordReads } from '../../api/progress';
import type { ReleaseReads } from '../../api/releases';
import { safeLink, type ReportLoader } from '../../chat/Report';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { RoomRecord, type RecordPicks } from './Record';
import { ReleaseLine, ReleaseView, useReleases } from './Releases';
import { LiveSheet, sheetNames, when, type SheetName } from './Sheets';

const stateNames = {
  running: 'liveRunning', publishing: 'livePublishing', failed: 'liveFailed', stopped: 'liveStopped', 'not set up': 'liveNotSetUp',
} as const satisfies Record<LiveState['state'], Key>;

function publishedAt(lang: Language, at: string) {
  const time = when(lang, at);
  return time && fill(t(lang, 'livePublishedAt'), { when: time });
}

function publishLabel(lang: Language, commit: LiveState['commit'], ahead: number | null) {
  // Before the first publishing there is nothing to be ahead of.
  if (!commit) return t(lang, 'livePublish');
  if (ahead === null) return t(lang, 'livePublishUnknown');
  return ahead === 1 ? t(lang, 'livePublishOne') : fill(t(lang, 'livePublishAhead'), { n: ahead });
}

/** Why the product is not as the owner asked. */
function Problem({ lang, live: { state, lastBuild, running, keepsEnding } }: { lang: Language; live: LiveState }) {
  // The end of the publishing that runs now is not known, and what the one before it said is over.
  const publishing = state !== 'publishing' && lastBuild?.ok === false;
  return (
    <>
      {publishing && <>
        <p className="error">{t(lang, 'livePublishFailed')}</p>
        {lastBuild.reason && <p className="approval-preview">{lastBuild.reason}</p>}
        {running && <p>{t(lang, 'liveEarlierRuns')}</p>}
      </>}
      {keepsEnding ? <p className="error">{t(lang, 'liveKeepsEnding')}</p>
        : state === 'failed' && !publishing && <p className="error">{t(lang, 'liveNotRunning')}</p>}
    </>
  );
}

function Product({ lang, live, href }: { lang: Language; live: LiveState; href?: string }) {
  const { state, hosting, reason, commit, commands, valuesNewer, step } = live;
  return (
    <section className="chat-card shadow-(--shadow-lit)" aria-label={t(lang, 'liveProduct')}>
      <div role="status" className="space-y-1">
        <p>{t(lang, stateNames[state])}{state === 'publishing' && step && ` · ${t(lang, stepNames[step])}`}</p>
        {href && <p><strong className="type-heading-3">{new URL(href).host}</strong></p>}
        {commit && <>
          {!href && <p className="text-muted">{t(lang, 'liveNoAddress')}</p>}
          <p><code>{commit.id.slice(0, 7)}</code> {commit.subject}</p>
          <p className="text-muted">{publishedAt(lang, commit.publishedAt)}</p>
        </>}
        <Problem lang={lang} live={live} />
        {valuesNewer && <p>{t(lang, 'liveValuesNewer')}</p>}
        {!hosting ? <p className="approval-preview">{reason}</p>
          : !commands && state !== 'publishing' && <p>{t(lang, 'liveHowToAsk')}</p>}
      </div>
    </section>
  );
}

function Refusal({ lang, refusal, of }: { lang: Language; refusal: LiveRoom['refusal']; of: (change: LiveChange) => boolean }) {
  if (!refusal || !of(refusal.change)) return null;
  return <p className="chat-card error approval-preview" role="alert">
    {refusal.reason === true ? t(lang, 'liveRefused') : refusal.reason}
  </p>;
}

export function Live({ lang, roomId, roomState, online, source, product, reads, report, openReport, loadReport, picks }: {
  lang: Language; roomId: string; roomState?: string; online: boolean; source: LiveSource;
  /** false where the hosted product is not read: the record stands alone. */
  product: boolean;
  reads: RecordReads & ReleaseReads; report?: string; openReport: (name?: string) => void; loadReport: ReportLoader; picks?: RecordPicks;
}) {
  const { shown, failed, stale, changing: pressed, refusal } = useSyncExternalStore(source.subscribe,
    useCallback(() => source.room(roomId), [source, roomId])) ?? {};
  useEffect(() => {
    if (!online || !product) return;
    const read = () => { if (document.visibilityState !== 'hidden') source.load(roomId); };
    source.load(roomId);
    const timer = setInterval(read, LIVE_VIEW.refreshMs);
    // On return as well: a hidden page's timers run late.
    document.addEventListener('visibilitychange', read);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [source, roomId, online, product]);
  const changing = pressed ?? shown?.changing;
  // A press publishes the branch as it is then, so an old count would promise fewer commits than go out.
  const ahead = online && !failed && !stale ? shown?.ahead ?? null : null;
  const publishing = changing === 'publish' || shown?.state === 'publishing';
  const blocked = !online || Boolean(changing) || publishing;
  const href = safeLink(shown?.addresses[0]);
  // One that ended by itself is started as a stopped one is.
  const toggle = changing === 'stop' || changing === 'start' ? changing
    : shown?.running ? 'stop' : shown?.commit && shown.state !== 'publishing' ? 'start' : undefined;
  const press = (change: LiveChange) => source.change(roomId, change);
  // With its room: a sheet of one room must not stay over another.
  const [opened, setOpened] = useState<{ room: string; name: SheetName }>();
  const sheet = opened?.room === roomId ? opened.name : undefined;
  const progress = shown?.state !== 'publishing' ? undefined
    : [t(lang, stateNames.publishing), shown.step && t(lang, stepNames[shown.step])].filter(Boolean).join(' · ');
  const publishable = shown?.commands && shown.state !== 'not set up' ? shown : undefined;
  // It holds back no press: the list can be wrong, and the owner decides.
  const empty = shown?.neededEmpty ?? 0;
  const emptyLine = fill(t(lang, 'liveValueNeededEmpty'), { n: empty });
  const releases = useReleases(reads, roomId, roomState, online);
  // With its room, as a sheet is.
  const [recordOf, setRecordOf] = useState<string>();
  const releasesId = useId();

  // One work at a time: the opened record takes the view under the line. A report that is asked for comes first.
  if (recordOf === roomId && releases.record && !report) {
    return <ReleaseView lang={lang} online={online} releases={releases} close={() => setRecordOf(undefined)} />;
  }

  return (
    <RoomRecord lang={lang} roomId={roomId} roomState={roomState} online={online} reads={reads} report={report}
      openReport={openReport} loadReport={loadReport} picks={picks} note={product}>
      <ReleaseLine lang={lang} record={releases.record} open={false} controls={releasesId} toggle={() => setRecordOf(roomId)} />
      {product && <>
      {failed && <p className="chat-card error" role="alert">{t(lang, 'liveError')}</p>}
      {!shown && !failed && <p className="chat-card" role="status">{t(lang, 'loading')}</p>}
      {shown && <Product lang={lang} live={shown} href={href} />}
      {publishable && (
        <div className="chat-actions mx-3 mt-3 max-w-(--measure) type-secondary">
          <PendingButton lang={lang} pending={publishing} type="button" className="primary w-full justify-center"
            disabled={blocked} onClick={() => press('publish')}>{publishLabel(lang, publishable.commit, ahead)}</PendingButton>
        </div>
      )}
      {publishable && empty > 0 && <p className="mx-3 mt-1 max-w-(--measure) type-secondary text-warning" role="note">{emptyLine}</p>}
      <Refusal lang={lang} refusal={refusal} of={(change) => change === 'publish'} />
      {shown?.hosting && (
        <ul className="mx-3 mt-3 max-w-(--measure) list-none pl-0">
          {Object.entries(sheetNames).map(([name, title]) => (
            <li key={name}>
              <button type="button" className="menu-row" aria-haspopup="dialog"
                onClick={() => setOpened({ room: roomId, name: name as SheetName })}>
                {name === 'values' && empty > 0 ? <>
                  <span className="menu-text">{t(lang, title)}</span>
                  <span className="menu-badge" aria-label={emptyLine}>{empty}</span>
                </> : t(lang, title)}
              </button>
            </li>
          ))}
        </ul>
      )}
      {(href || toggle) && (
        <div className="chat-actions mx-3 mt-3">
          {href && <a href={href} target="_blank" rel="noopener noreferrer">{t(lang, 'liveOpen')}</a>}
          {toggle && <PendingButton lang={lang} pending={changing === toggle} type="button" disabled={blocked}
            onClick={() => press(toggle)}>{t(lang, toggle === 'stop' ? 'liveStop' : 'liveStart')}</PendingButton>}
        </div>
      )}
      <Refusal lang={lang} refusal={refusal} of={(change) => change !== 'publish'} />
      </>}
      {/* Outside the view, which slides. */}
      {product && shown && sheet && createPortal(<LiveSheet key={sheet} name={sheet} lang={lang} roomId={roomId} online={online}
        source={source} shown={shown} changing={changing ?? undefined} blocked={blocked} progress={progress} refusal={refusal}
        close={() => setOpened(undefined)} />, document.body)}
    </RoomRecord>
  );
}
