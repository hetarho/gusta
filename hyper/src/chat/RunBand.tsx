import type { RunStatus } from './reduce';
import { t, type Language } from '../i18n/strings';

export function RunBand({ lang, status, disabled, stop }: {
  lang: Language; status?: RunStatus | null; disabled: boolean; stop: () => void;
}) {
  const deadline = new Date(status?.deadline ?? NaN);
  const until = Number.isFinite(deadline.getTime())
    ? deadline.toLocaleTimeString(lang, { hour: 'numeric', minute: '2-digit' }) : '';
  return (
    <div className="run-band">
      <div role="status">
        <strong>{t(lang, 'locked')}</strong>
        <p>{[
          until && `${t(lang, 'deadline')} ${until}`,
          status?.step,
          typeof status?.saved === 'number' && `${t(lang, 'saved')} ${status.saved}`,
          typeof status?.held === 'number' && `${t(lang, 'held')} ${status.held}`,
        ].filter(Boolean).join(' · ')}</p>
      </div>
      <button className="primary" disabled={disabled} onClick={stop}>{t(lang, 'stop')}</button>
    </div>
  );
}
