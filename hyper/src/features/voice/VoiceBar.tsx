import { t, type Language } from '../../i18n/strings';
import type { useVoice } from './useVoice';

export function VoiceBar({ lang, unavailable, phase, failed, toggle, cancel, interrupt }: {
  lang: Language; unavailable?: 'voiceNeedsHttps' | 'voiceUnsupported';
} & ReturnType<typeof useVoice>) {
  // These are exactly the phases with a recognition session.
  const hearing = phase === 'listening' || phase === 'pausing' || phase === 'speaking';
  return (
    <div className="voice-bar">
      <button type="button" aria-pressed={phase !== 'off'} disabled={Boolean(unavailable)} onClick={toggle}>
        {t(lang, 'voiceMode')}
      </button>
      {hearing && <span className="voice-live" role="status">
        {t(lang, phase === 'pausing' ? 'sendsAfterPause' : 'listening')}
      </span>}
      {phase === 'pausing' && <button type="button" onClick={cancel}>{t(lang, 'cancel')}</button>}
      {phase === 'sending' && <span role="status">{t(lang, 'waitingReply')}</span>}
      {phase === 'speaking' && <button type="button" className="voice-speaking" onClick={interrupt}>
        {t(lang, 'readingReply')}
      </button>}
      {unavailable && <span>{t(lang, unavailable)}</span>}
      {failed && <span className="error" role="alert">{t(lang, 'voiceFailed')}</span>}
    </div>
  );
}
