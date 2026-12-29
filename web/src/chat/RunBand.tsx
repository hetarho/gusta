import type { Run } from './reduce';
import { StopIcon } from './icons';
import { clockLabel, t, type Language } from '../i18n/strings';

export function RunBand({ lang, title, run, disabled, stopping, error, stop, dismiss }: {
  lang: Language;
  /** What works, where it is not any run. */
  title?: string; run?: Run; disabled: boolean; stopping: boolean;
  /** Why the last Stop or Close was taken back. */
  error?: string;
  stop: () => void; dismiss: () => void;
}) {
  const { status, unreadable, stopFailed } = run ?? {};
  const deadline = new Date(status?.deadline ?? NaN);
  const until = Number.isFinite(deadline.getTime())
    ? clockLabel(lang, deadline) : '';
  return (
    <div className="run-band">
      {!unreadable && <span className="status-spinner" aria-hidden="true" />}
      <div role="status">
        <strong>{stopping ? t(lang, 'stopping') : title ?? t(lang, 'locked')}</strong>
        <p>{unreadable ? unreadable.reason : [
          until && `${t(lang, 'deadline')} ${until}`,
          status?.step,
          typeof status?.saved === 'number' && `${t(lang, 'saved')} ${status.saved}`,
          typeof status?.held === 'number' && `${t(lang, 'held')} ${status.held}`,
        ].filter(Boolean).join(' · ')}</p>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="chat-actions">
        {/* A run that cannot be read or stopped must not hold the room. Closing stops nothing (ARCH-13). */}
        {(unreadable || stopFailed) && <button type="button" disabled={disabled} onClick={dismiss}>{t(lang, 'close')}</button>}
        <button type="button" className="stop-button" disabled={disabled || stopping} onClick={stop}><StopIcon />{t(lang, 'stop')}</button>
      </div>
    </div>
  );
}
