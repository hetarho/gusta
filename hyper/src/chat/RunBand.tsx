import type { Run } from './reduce';
import { t, type Language } from '../i18n/strings';

export function RunBand({ lang, run, disabled, stop, dismiss }: {
  lang: Language; run?: Run; disabled: boolean; stop: () => void; dismiss: () => void;
}) {
  const { status, unreadable, stopFailed } = run ?? {};
  const deadline = new Date(status?.deadline ?? NaN);
  const until = Number.isFinite(deadline.getTime())
    ? deadline.toLocaleTimeString(lang, { hour: 'numeric', minute: '2-digit' }) : '';
  return (
    <div className="run-band">
      <div role="status">
        <strong>{t(lang, 'locked')}</strong>
        <p>{unreadable ? unreadable.reason : [
          until && `${t(lang, 'deadline')} ${until}`,
          status?.step,
          typeof status?.saved === 'number' && `${t(lang, 'saved')} ${status.saved}`,
          typeof status?.held === 'number' && `${t(lang, 'held')} ${status.held}`,
        ].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="chat-actions">
        {/* A run that cannot be read or stopped must not hold the room. Closing stops nothing (ARCH-13). */}
        {(unreadable || stopFailed) && <button type="button" disabled={disabled} onClick={dismiss}>{t(lang, 'close')}</button>}
        <button type="button" className="primary" disabled={disabled} onClick={stop}>{t(lang, 'stop')}</button>
      </div>
    </div>
  );
}
