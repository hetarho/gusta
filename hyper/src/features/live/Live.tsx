// A room's Live view (HYPER-48): the project's product, alone at the top, and the press that publishes under it.
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { LIVE_VIEW, type LiveChange, type LiveRoom, type LiveSource, type LiveState, type LiveStep } from '../../api/live';
import { safeLink } from '../../chat/Report';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { dayLabel, timeLabel } from '../notices/day';

const stateNames = {
  running: 'liveRunning', publishing: 'livePublishing', failed: 'liveFailed', stopped: 'liveStopped', 'not set up': 'liveNotSetUp',
} as const satisfies Record<LiveState['state'], Key>;
export const stepNames = { prepare: 'liveStepPrepare', build: 'liveStepBuild', start: 'liveStepStart' } as const satisfies Record<LiveStep, Key>;

function publishedAt(lang: Language, at: string) {
  const day = dayLabel(lang, at, new Date());
  return day && fill(t(lang, 'livePublishedAt'), { when: `${day} ${timeLabel(lang, at)}` });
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
        {href && <p><strong className="text-body">{new URL(href).host}</strong></p>}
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

function Refusal({ lang, refusal, of }: { lang: Language; refusal: LiveRoom['refusal']; of: LiveChange[] }) {
  if (!refusal || !of.includes(refusal.change)) return null;
  return <p className="chat-card error approval-preview" role="alert">
    {refusal.reason === true ? t(lang, 'liveRefused') : refusal.reason}
  </p>;
}

export function Live({ lang, roomId, online, source }: {
  lang: Language; roomId: string; online: boolean; source: LiveSource;
}) {
  const { shown, failed, stale, changing: pressed, refusal } = useSyncExternalStore(source.subscribe,
    useCallback(() => source.room(roomId), [source, roomId])) ?? {};
  useEffect(() => {
    if (!online) return;
    const read = () => { if (document.visibilityState !== 'hidden') source.load(roomId); };
    source.load(roomId);
    const timer = setInterval(read, LIVE_VIEW.refreshMs);
    // On return as well: a hidden page's timers run late.
    document.addEventListener('visibilitychange', read);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [source, roomId, online]);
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

  return (
    <div className="chat-scroll">
      {failed && <p className="chat-card error" role="alert">{t(lang, 'liveError')}</p>}
      {!shown && !failed && <p className="chat-card" role="status">{t(lang, 'loading')}</p>}
      {shown && <Product lang={lang} live={shown} href={href} />}
      {shown?.commands && shown.state !== 'not set up' && (
        <div className="chat-actions mx-3 mt-3 max-w-(--measure) text-small">
          <PendingButton lang={lang} pending={publishing} type="button" className="primary w-full justify-center"
            disabled={blocked} onClick={() => press('publish')}>{publishLabel(lang, shown.commit, ahead)}</PendingButton>
        </div>
      )}
      <Refusal lang={lang} refusal={refusal} of={['publish']} />
      {(href || toggle) && (
        <div className="chat-actions mx-3 mt-3">
          {href && <a href={href} target="_blank" rel="noopener noreferrer">{t(lang, 'liveOpen')}</a>}
          {toggle && <PendingButton lang={lang} pending={changing === toggle} type="button" disabled={blocked}
            onClick={() => press(toggle)}>{t(lang, toggle === 'stop' ? 'liveStop' : 'liveStart')}</PendingButton>}
        </div>
      )}
      <Refusal lang={lang} refusal={refusal} of={['stop', 'start']} />
    </div>
  );
}
