// External access on a trusted device: connect the host name, issue a code, answer the request it opens, end sessions
// (HYPER-30, HYPER-31).
import { useEffect, useRef, useState } from 'react';
import type { Answer } from '../../api/accounts';
import {
  externalLengths, type External, type ExternalActions, type ExternalCode, type ExternalHost, type ExternalScope,
} from '../../api/external';
import type { Room } from '../../api/transport';
import { fill, t, type Language } from '../../i18n/strings';
import { HostCard } from './HostCard';

export type ExternalProps = {
  external: External | null; failed: boolean; hostName: ExternalHost | null; hostFailed: boolean;
  rooms: Room[]; actions: ExternalActions;
};

const MINUTE = 60_000;
// The whole line presses, not only the mark.
const CHOICE = 'flex min-h-(--size-target) items-center gap-2';
const MARK = 'min-h-0 shrink-0 accent-accent';

/** The minutes a code has left. Mount one for each code: it starts from the time it is mounted. */
export function Countdown({ expiresAt, text, over }: { expiresAt: string; text: string; over: () => void }) {
  const [now, setNow] = useState(Date.now);
  const left = Date.parse(expiresAt) - now;

  useEffect(() => {
    const tick = () => {
      if (Date.now() >= Date.parse(expiresAt)) over();
      else setNow(Date.now());
    };
    // Again when the shown minute runs out, and on return: a hidden page's timers run late.
    const timer = setTimeout(tick, Math.max(0, left % MINUTE || Math.min(left, MINUTE)));
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [expiresAt, left]);

  return left > 0 ? <p>{fill(text, { n: Math.ceil(left / MINUTE) })}</p> : null;
}

function lengthName(lang: Language, minutes: number) {
  if (minutes < 60) return fill(t(lang, 'externalMinutes'), { n: minutes });
  return minutes === 60 ? t(lang, 'externalHour') : fill(t(lang, 'externalHours'), { n: minutes / 60 });
}

function scopeName(lang: Language, scope: ExternalScope, rooms: Room[]) {
  if (scope === 'all') return t(lang, 'externalEveryProject');
  return scope.map((id) => rooms.find((room) => room.id === id)?.name ?? id).join(', ');
}

const lobbyName = (lang: Language, readable: boolean) => t(lang, readable ? 'externalLobbyShown' : 'externalLobbyHidden');

const clockTime = (lang: Language, at: string) =>
  new Date(at).toLocaleString(lang, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function ExternalSection({ lang, online, external, failed, hostName, hostFailed, rooms, actions }: ExternalProps & {
  lang: Language; online: boolean;
}) {
  const [every, setEvery] = useState(false);
  const [ticked, setTicked] = useState<string[]>([]);
  const [lobby, setLobby] = useState(false);
  const [minutes, setMinutes] = useState(externalLengths[0]);
  // The code's digits live here only: leaving the screen or the code's end drops them.
  const [made, setMade] = useState<ExternalCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listed = useRef('');
  const { load } = actions;
  useEffect(() => { if (online) load(); }, [load, online]);

  // Once the server has listed this code, a list without it means it was used, cancelled or replaced.
  // A list read before the issue lacks it too, so that alone drops nothing.
  const current = external?.code?.expiresAt;
  useEffect(() => {
    if (!made) return;
    if (current === made.expiresAt) listed.current = current;
    else if (listed.current === made.expiresAt) setMade(null);
  }, [made, current]);

  const chosen = rooms.map((room) => room.id).filter((id) => ticked.includes(id));
  const off = !online || busy;

  async function run<T>(request: () => Promise<Answer<T>>) {
    setBusy(true);
    setError(null);
    const answer = await request();
    setBusy(false);
    if (!answer.ok) setError(answer.refusal || t(lang, 'actionFailed'));
    return answer;
  }

  async function issue() {
    const answer = await run(() => actions.issue({ projects: every ? 'all' : chosen, lobby, minutes }));
    if (answer.ok) setMade(answer.data);
  }

  async function cancel() {
    if ((await run(actions.cancel)).ok) setMade(null);
  }

  const request = external?.request;

  return (
    <section className="chat-card" aria-label={t(lang, 'externalAccess')}>
      <strong>{t(lang, 'externalAccess')}</strong>
      <HostCard lang={lang} online={online} status={hostName} failed={hostFailed} actions={actions} />
      {!external && !failed && <p role="status">{t(lang, 'loading')}</p>}
      {failed && (
        <>
          <p className="error" role="alert">{t(lang, 'externalError')}</p>
          <div className="chat-actions">
            <button type="button" disabled={!online} onClick={load}>{t(lang, 'retry')}</button>
          </div>
        </>
      )}
      {external?.host && (
        <>
          {request && (
            <div role="group" aria-label={t(lang, 'externalRequest')}>
              <p role="status">{t(lang, 'externalRequest')}</p>
              <p className="font-mono text-heading tracking-widest">{request.confirm}</p>
              <p>{t(lang, 'externalCompare')}</p>
              <p>{request.device}</p>
              <p>{lengthName(lang, request.minutes)}</p>
              <p>{scopeName(lang, request.projects, rooms)}</p>
              <p>{lobbyName(lang, request.lobby)}</p>
              <div className="chat-actions">
                <button type="button" disabled={off} onClick={() => void run(() => actions.answer(request.id, false))}>
                  {t(lang, 'refuse')}
                </button>
                <button type="button" className="primary" disabled={off}
                  onClick={() => void run(() => actions.answer(request.id, true))}>
                  {t(lang, 'approve')}
                </button>
              </div>
            </div>
          )}
          {made && (
            <div role="group" aria-label={t(lang, 'externalCode')}>
              <p className="font-mono text-heading tracking-widest">{made.code}</p>
              <Countdown key={made.expiresAt} expiresAt={made.expiresAt} text={t(lang, 'externalCodeExpires')}
                over={() => setMade(null)} />
              <div className="chat-actions">
                <button type="button" disabled={off} onClick={() => void cancel()}>{t(lang, 'externalCancelCode')}</button>
              </div>
            </div>
          )}
          <fieldset disabled={!online}>
            <legend>{t(lang, 'externalScope')}</legend>
            <label className={CHOICE}>
              <input type="checkbox" className={MARK} checked={every} onChange={({ target }) => setEvery(target.checked)} />
              <span>{t(lang, 'externalEveryProject')}</span>
            </label>
            {rooms.map(({ id, name }) => (
              <label key={id} className={CHOICE}>
                <input type="checkbox" className={MARK} checked={!every && ticked.includes(id)} disabled={every}
                  onChange={({ target }) =>
                    setTicked(target.checked ? [...ticked, id] : ticked.filter((entry) => entry !== id))} />
                <span>{name}</span>
              </label>
            ))}
          </fieldset>
          <label className={CHOICE}>
            <input type="checkbox" className={MARK} checked={lobby} disabled={!online}
              onChange={({ target }) => setLobby(target.checked)} />
            <span>{t(lang, 'externalReadLobby')}</span>
          </label>
          <fieldset disabled={!online}>
            <legend>{t(lang, 'externalLength')}</legend>
            <div className="flex flex-wrap gap-x-4">
              {externalLengths.map((length) => (
                <label key={length} className={CHOICE}>
                  <input type="radio" className={MARK} name="external-length" checked={length === minutes}
                    onChange={() => setMinutes(length)} />
                  <span>{lengthName(lang, length)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="chat-actions">
            <button type="button" className="primary" disabled={off || !(every || chosen.length)} onClick={() => void issue()}>
              {t(lang, 'externalIssue')}
            </button>
          </div>
          <p><strong>{t(lang, 'externalSessions')}</strong></p>
          {!external.sessions.length && <p>{t(lang, 'externalNoSessions')}</p>}
          <ul aria-label={t(lang, 'externalSessions')}>
            {external.sessions.map((session) => (
              <li key={session.id} className="preview-row">
                <p>{session.device}</p>
                <p>{scopeName(lang, session.projects, rooms)}</p>
                <p>{lobbyName(lang, session.lobby)}</p>
                <p>{fill(t(lang, 'externalSpan'),
                  { start: clockTime(lang, session.startedAt), end: clockTime(lang, session.endsAt) })}</p>
                <div className="chat-actions">
                  <button type="button" disabled={off} onClick={() => void run(() => actions.end(session.id))}>
                    {t(lang, 'externalEnd')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {external.sessions.length > 0 && (
            <div className="chat-actions">
              <button type="button" disabled={off} onClick={() => void run(actions.endAll)}>{t(lang, 'externalEndAll')}</button>
            </div>
          )}
        </>
      )}
      {error !== null && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
