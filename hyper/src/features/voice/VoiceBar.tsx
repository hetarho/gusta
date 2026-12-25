// Voice mode in the input box: an icon that stays in place, and one line above the field saying what it does while it does something.
import { MicrophoneIcon } from '../../chat/icons';
import { t, type Language } from '../../i18n/strings';
import type { useVoice } from './useVoice';

type Voice = ReturnType<typeof useVoice>;
type Unavailable = 'voiceNeedsHttps' | 'voiceUnsupported';

const PHASE_TEXT = {
  off: undefined, listening: 'listening', pausing: 'sendsAfterPause', sending: 'waitingReply', speaking: 'readingReply',
} as const;

export function VoiceToggle({ lang, unavailable, statusId, phase, toggle, tell }: {
  lang: Language; unavailable?: Unavailable; statusId: string;
  /** Shows why it is not available. */
  tell: () => void;
} & Pick<Voice, 'phase' | 'toggle'>) {
  return (
    <button type="button" className="tool" aria-label={t(lang, 'voiceMode')} aria-pressed={phase !== 'off'}
      aria-describedby={unavailable ? statusId : undefined} aria-disabled={unavailable ? true : undefined} onClick={unavailable ? tell : toggle}>
      <MicrophoneIcon />
    </button>
  );
}

export function VoiceStatus({ lang, unavailable, id, phase, failed, cancel, interrupt }: {
  lang: Language; unavailable?: Unavailable; id: string;
} & Pick<Voice, 'phase' | 'failed' | 'cancel' | 'interrupt'>) {
  // These are exactly the phases with a recognition session.
  const hearing = phase === 'listening' || phase === 'pausing' || phase === 'speaking';
  const className = hearing ? 'voice-status voice-live' : 'voice-status';
  const action = phase === 'pausing' ? cancel : phase === 'speaking' ? interrupt : undefined;
  const key = unavailable ?? (failed ? 'voiceFailed' : PHASE_TEXT[phase]);
  const text = key && t(lang, key);
  if (action) return <button type="button" id={id} className={className} onClick={action}>{text}</button>;
  // A new element for a failure: a role that only changes on a standing one may go unannounced.
  return failed ? <span key="failed" id={id} className="voice-status error" role="alert">{text}</span>
    : <span id={id} className={className} role="status">{text}</span>;
}
