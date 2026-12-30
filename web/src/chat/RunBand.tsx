import { Chevron } from '../components/Chevron';
import type { Run } from './reduce';
import { StopIcon } from './icons';
import { clockLabel, t, type Language } from '../i18n/strings';

export function RunBand({ lang, title, detail, run, disabled, stopping, stopLabel, stopAll, stopAllLabel, stoppingAll, open, error, stop, dismiss }: {
  lang: Language;
  /** What works, where it is not any run. */
  title?: string;
  /** The second line of the band, when not read from `run`. */
  detail?: string;
  run?: Run; disabled: boolean; stopping: boolean;
  stopLabel?: string;
  /** Stops the whole Yammy run, beside stopping this proposal. */
  stopAll?: () => void; stopAllLabel?: string; stoppingAll?: boolean;
  /** Opens the sheet for this run. */
  open?: () => void;
  /** Why the last Stop or Close was taken back. */
  error?: string;
  stop: () => void; dismiss: () => void;
}) {
  const { status, unreadable, stopFailed } = run ?? {};
  const deadline = new Date(status?.deadline ?? NaN);
  const until = Number.isFinite(deadline.getTime())
    ? clockLabel(lang, deadline) : '';
  const heading = stopping || stoppingAll ? t(lang, 'stopping') : title ?? t(lang, 'locked');
  const subline = detail ?? (unreadable ? unreadable.reason : [
    until && `${t(lang, 'deadline')} ${until}`,
    status?.step,
    typeof status?.saved === 'number' && `${t(lang, 'saved')} ${status.saved}`,
    typeof status?.held === 'number' && `${t(lang, 'held')} ${status.held}`,
  ].filter(Boolean).join(' · '));
  return (
    <div className="run-band">
      {open ? (
        <button type="button" className="run-band-open" onClick={open}>
          {!unreadable && <span className="status-spinner" aria-hidden="true" />}
          <span className="run-band-text" role="status">
            <strong>{heading}<Chevron direction="right" /></strong>
            {subline && <span className="run-band-detail">{subline}</span>}
          </span>
        </button>
      ) : (
        <>
          {!unreadable && <span className="status-spinner" aria-hidden="true" />}
          <div role="status">
            <strong>{heading}</strong>
            <p>{subline}</p>
          </div>
        </>
      )}
      {error && <div className="error" role="alert">{error}</div>}
      <div className="chat-actions">
        {/* A run that cannot be read or stopped must not hold the room. Closing stops nothing (ARCH-13). */}
        {(unreadable || stopFailed) && <button type="button" disabled={disabled} onClick={dismiss}>{t(lang, 'close')}</button>}
        <button type="button" className="stop-button" disabled={disabled || stopping} onClick={stop}><StopIcon />{stopLabel ?? t(lang, 'stop')}</button>
        {stopAll && <button type="button" disabled={disabled || stoppingAll} onClick={stopAll}>{stopAllLabel ?? t(lang, 'stop')}</button>}
      </div>
    </div>
  );
}
