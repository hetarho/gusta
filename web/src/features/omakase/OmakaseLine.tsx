// The line of the omakase work above a room's input box: its step, the time left and what the owner can do (WEB-68).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Answer } from '../../api/accounts';
import { omakaseAnswerPath, type OmakaseAnswer, type OmakaseRoom } from '../../api/omakase';
import { HttpError } from '../../api/transport';
import { StopIcon } from '../../chat/icons';
import { fill, omakaseStep, t, type Language } from '../../i18n/strings';
import { ConfirmSheet } from '../domain/ConfirmSheet';
import { dayTimeLabel } from '../notices/day';
import { timeLeft } from '../yammy/message';
import { useMinute } from '../yammy/YammyStart';
import type { OmakaseCalls } from './OmakaseStart';

const HOUR = 3_600_000;

/** Days and hours from one day on, below that as a Yammy run tells it. Undefined once it passed. */
function periodLeft(lang: Language, deadline: string, now: number) {
  const hours = Math.floor((Date.parse(deadline) - now) / HOUR);
  if (!(hours >= 24)) return timeLeft(lang, deadline, now);
  const time = [fill(t(lang, 'omakaseLeftDays'), { n: Math.floor(hours / 24) }),
    hours % 24 && fill(t(lang, 'omakaseLeftHours'), { n: hours % 24 })].filter(Boolean).join(' ');
  return fill(t(lang, 'yammyTimeLeft'), { time });
}

/** The server's own words for a refused request, '' without any. */
export function reasonOf(error: unknown) {
  const reason = error instanceof HttpError && (error.data as { error?: unknown } | null | undefined)?.error;
  return typeof reason === 'string' ? reason.trim() : '';
}

export function OmakaseLine({ lang, project, omakase, online, dev, calls, children }: {
  lang: Language; project: string; omakase: OmakaseRoom; online: boolean; dev: boolean; calls: Pick<OmakaseCalls, 'post'>;
  /** What stands under the step, on a line of its own. */
  children?: ReactNode;
}) {
  const { step, deadline, waitUntil } = omakase;
  const asking = step === 'asking', resting = step === 'resting';
  const now = useMinute(!asking);
  const [pressed, setPressed] = useState<'stop' | 'go-on' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [taking, setTaking] = useState(false);
  const press = useRef<symbol | null>(null);

  // The room that is read after reconnecting tells what became of a press.
  useEffect(() => {
    if (online) return;
    press.current = null;
    setPressed(null);
  }, [online]);

  async function send(answer: OmakaseAnswer): Promise<Answer> {
    try {
      return { ok: true, data: await calls.post(omakaseAnswerPath(project, answer), {}) };
    } catch (failure) {
      return { ok: false, refusal: reasonOf(failure), status: failure instanceof HttpError ? failure.status : 0 };
    }
  }

  async function run(answer: 'stop' | 'go-on') {
    if (press.current) return;
    const own = press.current = Symbol();
    setPressed(answer);
    setError(null);
    const result = await send(answer);
    if (press.current !== own) return;
    press.current = null;
    setPressed(null);
    if (!result.ok) setError(result.refusal || t(lang, answer === 'stop' ? 'stopError' : 'actionFailed'));
  }

  const until = step === 'waiting' && waitUntil && dayTimeLabel(lang, waitUntil);
  const detail = asking ? '' : [until && fill(t(lang, 'omakaseUntil'), { time: until }), periodLeft(lang, deadline, now)].filter(Boolean).join(' · ');
  const disabled = !online || dev || pressed !== null;
  return (
    <div className="run-band omakase-line">
      {!asking && !resting && step !== 'waiting' && <span className="status-spinner" aria-hidden="true" />}
      <div className="omakase-line-text">
        <strong role="status">{pressed === 'stop' ? t(lang, 'stopping') : omakaseStep(lang, step)}</strong>
        {detail && <p>{detail}</p>}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {!asking && (
        <div className="chat-actions">
          {resting ? <button type="button" disabled={disabled} onClick={() => void run('go-on')}>{t(lang, 'omakaseGoOn')}</button>
            : <button type="button" className="stop-button" disabled={disabled} onClick={() => void run('stop')}><StopIcon />{t(lang, 'stop')}</button>}
          <button type="button" disabled={disabled} aria-haspopup="dialog" onClick={() => setTaking(true)}>{t(lang, 'omakaseTake')}</button>
        </div>
      )}
      {children}
      {taking && createPortal(
        <ConfirmSheet lang={lang} title={t(lang, 'omakaseTake')} question={t(lang, 'omakaseTakeQuestion')} action={t(lang, 'omakaseTake')}
          online={online && !dev} confirm={() => send('take')} close={() => setTaking(false)} />, document.body)}
    </div>
  );
}
