import { PendingButton } from '../../ui/PendingButton';
// External access on a trusted device: connect the host name, issue a code, answer the request it or a reconnection
// opens, end sessions, remove the devices that may reconnect (HYPER-30, HYPER-31, HYPER-52).
import { useEffect, useRef, useState } from 'react';
import type { Answer } from '../../api/accounts';
import {
  externalLengths, type External, type ExternalActions, type ExternalCode, type ExternalHost, type ExternalScope,
} from '../../api/external';
import type { Room } from '../../api/transport';
import { clockLabel, fill, type Language, lengthLabel, t } from '../../i18n/strings';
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

function scopeName(lang: Language, scope: ExternalScope, rooms: Room[]) {
  if (scope === 'all') return t(lang, 'externalEveryProject');
  return scope.map((id) => rooms.find((room) => room.id === id)?.name ?? id).join(', ');
}

const lobbyName = (lang: Language, readable: boolean) => t(lang, readable ? 'externalLobbyShown' : 'externalLobbyHidden');

// A rule, not a clock time: each use moves the end, and the list is not read again for it.
const idleLine = (lang: Language, minutes: number) =>
  fill(t(lang, 'externalIdleLine'), { time: lengthLabel(lang, minutes) });

const clockTime = (lang: Language, at: string) =>
  clockLabel(lang, new Date(at), { month: 'numeric', day: 'numeric' });

export function ExternalSection({ lang, online, external, failed, hostName, hostFailed, rooms, actions }: ExternalProps & {
  lang: Language; online: boolean;
}) {
  const [every, setEvery] = useState(false);
  const [ticked, setTicked] = useState<string[]>([]);
  const [lobby, setLobby] = useState(false);
  const [minutes, setMinutes] = useState(externalLengths[0]);
  // The code's digits live here only: leaving the screen or the code's end drops them.
  const [made, setMade] = useState<ExternalCode | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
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
  const off = !online || busy !== null;

  async function run<T>(key: string, request: () => Promise<Answer<T>>) {
    setBusy(key);
    setError(null);
    const answer = await request();
    setBusy(null);
    if (!answer.ok) setError(answer.refusal || t(lang, 'actionFailed'));
    return answer;
  }

  async function issue() {
    const answer = await run('issue', () => actions.issue({ projects: every ? 'all' : chosen, lobby, minutes }));
    if (answer.ok) setMade(answer.data);
  }

  async function cancel() {
    if ((await run('cancel', actions.cancel)).ok) setMade(null);
  }

  // A reconnection asks for the approval a code does, under its own name (HYPER-52).
  const requests = external ? [
    ...(external.request ? [{ request: external.request, name: t(lang, 'externalRequest') }] : []),
    ...external.reconnects.map((request) => ({ request, name: t(lang, 'externalReconnectRequest') })),
  ] : [];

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
          {requests.map(({ request, name }) => (
            <div key={request.id} role="group" aria-label={name}>
              <p role="status">{name}</p>
              <p className="type-number">{request.confirm}</p>
              <p>{t(lang, 'externalCompare')}</p>
              <p>{request.device}</p>
              <p>{idleLine(lang, request.minutes)}</p>
              <p>{scopeName(lang, request.projects, rooms)}</p>
              <p>{lobbyName(lang, request.lobby)}</p>
              <div className="chat-actions">
                <PendingButton lang={lang} pending={busy === `refuse ${request.id}`} type="button" disabled={off} onClick={() => void run(`refuse ${request.id}`, () => actions.answer(request.id, false))}>
                  {t(lang, 'refuse')}
                </PendingButton>
                <PendingButton lang={lang} pending={busy === `approve ${request.id}`} type="button" className="primary" disabled={off}
                  onClick={() => void run(`approve ${request.id}`, () => actions.answer(request.id, true))}>
                  {t(lang, 'approve')}
                </PendingButton>
              </div>
            </div>
          ))}
          {made && (
            <div role="group" aria-label={t(lang, 'externalCode')}>
              <p className="type-number">{made.code}</p>
              <Countdown key={made.expiresAt} expiresAt={made.expiresAt} text={t(lang, 'externalCodeExpires')}
                over={() => setMade(null)} />
              <div className="chat-actions">
                <PendingButton lang={lang} pending={busy === 'cancel'} type="button" disabled={off} onClick={() => void cancel()}>{t(lang, 'externalCancelCode')}</PendingButton>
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
                  <span>{lengthLabel(lang, length)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="chat-actions">
            <PendingButton lang={lang} pending={busy === 'issue'} type="button" className="primary" disabled={off || !(every || chosen.length)} onClick={() => void issue()}>
              {t(lang, 'externalIssue')}
            </PendingButton>
          </div>
          <p><strong>{t(lang, 'externalSessions')}</strong></p>
          {!external.sessions.length && <p>{t(lang, 'externalNoSessions')}</p>}
          <ul className="view-list" aria-label={t(lang, 'externalSessions')}>
            {external.sessions.map((session) => (
              <li key={session.id} className={`session-row${busy === session.id || busy === 'all' ? ' text-muted' : ''}`}>
                <p>{session.device}</p>
                <p>{scopeName(lang, session.projects, rooms)}</p>
                <p>{lobbyName(lang, session.lobby)}</p>
                <p>{fill(t(lang, 'externalStarted'), { start: clockTime(lang, session.startedAt) })}</p>
                <p>{idleLine(lang, session.minutes)}</p>
                <div className="chat-actions">
                  <PendingButton lang={lang} pending={busy === session.id} type="button" disabled={off} onClick={() => void run(session.id, () => actions.end(session.id))}>
                    {t(lang, 'externalEnd')}
                  </PendingButton>
                </div>
              </li>
            ))}
          </ul>
          {external.sessions.length > 0 && (
            <div className="chat-actions">
              <PendingButton lang={lang} pending={busy === 'all'} type="button" disabled={off} onClick={() => void run('all', actions.endAll)}>{t(lang, 'externalEndAll')}</PendingButton>
            </div>
          )}
          {external.rights.length > 0 && (
            <>
              <p><strong>{t(lang, 'externalRights')}</strong></p>
              <ul className="view-list" aria-label={t(lang, 'externalRights')}>
                {external.rights.map((right) => (
                  <li key={right.id} className={`session-row${busy === `right ${right.id}` || busy === 'rights' ? ' text-muted' : ''}`}>
                    <p>{right.device}</p>
                    <p>{scopeName(lang, right.projects, rooms)}</p>
                    <p>{lobbyName(lang, right.lobby)}</p>
                    <p>{fill(t(lang, 'externalRightUntil'), { time: clockTime(lang, right.until) })}</p>
                    <div className="chat-actions">
                      <PendingButton lang={lang} pending={busy === `right ${right.id}`} type="button" disabled={off}
                        onClick={() => void run(`right ${right.id}`, () => actions.removeRight(right.id))}>
                        {t(lang, 'remove')}
                      </PendingButton>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="chat-actions">
                <PendingButton lang={lang} pending={busy === 'rights'} type="button" disabled={off} onClick={() => void run('rights', actions.removeRights)}>{t(lang, 'externalRemoveAll')}</PendingButton>
              </div>
            </>
          )}
        </>
      )}
      {error !== null && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
