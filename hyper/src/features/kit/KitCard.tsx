// What a room says about its project's GUSTA (HYPER-46): in the place of the input box the card of a held room with its
// one button or what an install or update changed, and as a resting warning that the server is behind.
import { useId } from 'react';
import type { HeldKit, KitChange, KitState } from '../../api/kit';
import { ProgressBar } from '../../app/ProgressBar';
import { fill, t, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { WarningIcon } from '../../chat/icons';
import { Toast } from '../../chat/Toast';

/** Why a held room starts nothing: on the card, on the Yammy button and in the room's menu. */
export const kitReason = (lang: Language, { state, installed, server }: HeldKit) =>
  state === 'missing' ? t(lang, 'kitMissing') : fill(t(lang, 'kitOlder'), { installed, server });

const publishing = { published: 'kitPublished', off: 'kitUnpublished', apart: 'kitApart' } as const;
const CARD = 'chat-card mt-0 mb-2 animate-[notice-in_0.15s_ease-out]';

export function KitCard({ lang, kit, change, result, starting, refusal, working, online, external, press, dismiss }: {
  lang: Language; kit?: KitState;
  /** The change as last read, and one that this page saw end well. */
  change?: KitChange; result?: KitChange;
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
  const reasonId = useId();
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
                {t(lang, action)}
              </PendingButton>
            </div>
          </>
        )}
      </section>
    );
  }
  if (result && !external) {
    const { action, from, to, commit, publish, land, landDetail } = result;
    const published = publishing[publish as keyof typeof publishing];
    return (
      <section className={CARD} aria-label="GUSTA">
        <div role="status">
          <p><strong>{fill(t(lang, action === 'install' ? 'kitInstalled' : 'kitUpdated'), { from, to })}</strong></p>
          {commit && <p>{fill(t(lang, 'kitCommit'), { commit: commit.slice(0, 8) })}</p>}
          {published && <p>{t(lang, published)}</p>}
          {land === 'committed' && <p>{t(lang, 'kitLanded')}</p>}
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
