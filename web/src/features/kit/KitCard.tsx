// What a room says about its project's GUSTA (HYPER-46): in the place of the input box the card of a held room with its
// one button or what an install or update changed, above the input box the card of a conversation whose tool the project
// has no GUSTA for, and as a resting warning that the server is behind.
import { useId, type ReactNode } from 'react';
import type { HeldKit, KitChange, KitState } from '../../api/kit';
import { ProgressBar } from '../../app/ProgressBar';
import { fill, t, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { WarningIcon } from '../../chat/icons';
import { Toast } from '../../chat/Toast';

/** Why a held room starts nothing: on the card, on the Yammy button and in the room's menu. */
export const kitReason = (lang: Language, { state, installed, server }: HeldKit) =>
  state === 'missing' ? t(lang, 'kitMissing') : fill(t(lang, 'kitOlder'), { installed, server });

/** Why a commit is not on the remote. */
const unpublished = { off: 'kitNoRemote', absent: 'kitNoRemoteBranch', apart: 'kitApart', failed: 'kitPushFailed' } as const;
const CARD = 'chat-card mt-0 mb-2 animate-[notice-in_0.15s_ease-out]';

/** Whether the folder's commit, or the land branch's own one, is on the remote. A value it does not know says nothing of it. */
function Published({ lang, publish, detail, land = false }: { lang: Language; publish: string; detail: string; land?: boolean }) {
  if (publish === 'published') return <p>{t(lang, land ? 'kitLandedPublished' : 'kitPublished')}</p>;
  const reason = unpublished[publish as keyof typeof unpublished];
  if (!reason) return land ? <p>{t(lang, 'kitLanded')}</p> : null;
  return (
    <>
      <p>{fill(t(lang, land ? 'kitLandedUnpublished' : 'kitUnpublished'), { reason: t(lang, reason) })}</p>
      {publish === 'failed' && detail && <p className="approval-preview">{detail}</p>}
    </>
  );
}

/** The one button of a card, with the step that runs, why the last press failed and why it is dimmed. */
function Press({ lang, step, running, failure, working, online, press, children }: {
  lang: Language; step: string; running: boolean; failure?: true | string; working: boolean; online: boolean;
  press: () => void; children: ReactNode;
}) {
  const reasonId = useId();
  return (
    <>
      {running && (
        <div role="status">
          <p>{step}</p>
          <ProgressBar label={step} />
        </div>
      )}
      {failure !== undefined && (
        <p className="error approval-preview" role="alert">{failure === true ? t(lang, 'actionFailed') : failure}</p>
      )}
      {working && !running && <p id={reasonId}>{t(lang, 'kitWorking')}</p>}
      <div className="chat-actions">
        <PendingButton lang={lang} pending={running} type="button" className="primary"
          aria-describedby={working && !running ? reasonId : undefined}
          disabled={!online || working || running} onClick={press}>
          {children}
        </PendingButton>
      </div>
    </>
  );
}

export function KitCard({ lang, kit, change, result, lacks, starting, refusal, working, online, external, press, dismiss }: {
  lang: Language; kit?: KitState;
  /** The change as last read, and one that this page saw end well. */
  change?: KitChange; result?: KitChange;
  /** The tool of this conversation that the project has no GUSTA for. `starting`, `refusal` and `press` are then of its install. */
  lacks?: string;
  starting: boolean;
  /** Why the last press was not taken. `true` when the server gave no reason. */
  refusal?: true | string;
  /** A turn or a run works in the room. */
  working: boolean;
  online: boolean;
  /** An external session installs nothing (HYPER-32). */
  external: boolean;
  press: () => void; dismiss: () => void;
}) {
  if (kit?.state === 'missing' || kit?.state === 'older') {
    const held = kit as HeldKit;
    const running = starting || change?.state === 'running';
    const action = held.state === 'missing' ? 'kitInstall' : 'kitUpdate';
    const step = t(lang, held.state === 'missing' ? 'kitInstalling' : 'kitUpdating');
    const failure = running ? undefined : refusal ?? (change?.state === 'failed' ? change.error || true : undefined);
    return (
      <section className={`${CARD} caution-card`} aria-label="GUSTA">
        <p className="caution-title"><WarningIcon /><strong>{kitReason(lang, held)}</strong></p>
        {external ? <p>{t(lang, 'kitExternal')}</p> : (
          <Press lang={lang} step={step} running={running} failure={failure} working={working} online={online} press={press}>
            {t(lang, action)}
          </Press>
        )}
      </section>
    );
  }
  // An external session installs nothing and is not told what the project lacks (HYPER-32).
  if (lacks && !external) {
    return (
      <section className={`${CARD} caution-card`} aria-label="GUSTA">
        <p className="caution-title"><WarningIcon /><strong>{fill(t(lang, 'kitToolMissing'), { tool: lacks })}</strong></p>
        {/* The server's version would take the project back, so it installs nothing there. */}
        {kit?.state === 'newer' ? <p>{fill(t(lang, 'kitBehind'), { ...kit })}</p> : (
          <>
            {!starting && !working && <p>{t(lang, 'kitToolSends')}</p>}
            <Press lang={lang} step={fill(t(lang, 'kitToolInstalling'), { tool: lacks })} running={starting}
              failure={starting ? undefined : refusal} working={working} online={online} press={press}>
              {fill(t(lang, 'kitToolInstall'), { tool: lacks })}
            </Press>
          </>
        )}
      </section>
    );
  }
  if (result && !external) {
    const { action, from, to, commit, publish, publishDetail, land, landDetail, landPublish, landPublishDetail } = result;
    return (
      <section className={CARD} aria-label="GUSTA">
        <div role="status">
          <p><strong>{fill(t(lang, action === 'install' ? 'kitInstalled' : 'kitUpdated'), { from, to })}</strong></p>
          {commit && <p>{fill(t(lang, 'kitCommit'), { commit: commit.slice(0, 8) })}</p>}
          <Published lang={lang} publish={publish} detail={publishDetail} />
          {land === 'committed' && <Published lang={lang} publish={landPublish} detail={landPublishDetail} land />}
          {land === 'refused' && (
            <>
              <p className="caution-title"><WarningIcon /><strong>{t(lang, 'kitNotLanded')}</strong></p>
              {landDetail && <p className="approval-preview">{landDetail}</p>}
            </>
          )}
        </div>
        <div className="chat-actions">
          <button type="button" onClick={dismiss}>{t(lang, 'close')}</button>
        </div>
      </section>
    );
  }
  return kit?.state === 'newer'
    ? <Toast lang={lang} tone="caution" closable resting>{fill(t(lang, 'kitBehind'), { ...kit })}</Toast>
    : null;
}
