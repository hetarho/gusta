// External access on a trusted device: connect the host name, open the sheet that issues a code and answers the request it
// or a reconnection opens, end sessions, open the devices that may reconnect and the address (WEB-30, WEB-31, WEB-52, WEB-62).
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Answer } from '../../api/accounts';
import type { External, ExternalActions, ExternalGrant, ExternalHost, ExternalRequest } from '../../api/external';
import type { Room } from '../../api/transport';
import { fill, type Language, t } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { Sheet } from '../accounts/Sheet';
import { ExternalAnswer } from './ExternalAnswer';
import { DevicesSheet, Line, SessionCard } from './ExternalCards';
import { ExternalSheet, type MadeCode } from './ExternalSheet';
import { HostCard } from './HostCard';

export type ExternalProps = {
  external: External | null; failed: boolean; hostName: ExternalHost | null; hostFailed: boolean;
  rooms: Room[]; actions: ExternalActions;
};

const MINUTE = 60_000;

/** What the sheet shows. The approval keeps its request, which the server stops listing when it ends. */
type Shown = { view: 'scope'; expired: boolean } | { view: 'code' } | { view: 'devices' }
  | { view: 'answer'; request: ExternalRequest; reconnect: boolean };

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

export function ExternalSection({ lang, online, external, failed, hostName, hostFailed, rooms, actions }: ExternalProps & {
  lang: Language; online: boolean;
}) {
  // The code's digits live here only: leaving the screen or the code's end drops them.
  const [made, setMade] = useState<(MadeCode & { before?: string }) | null>(null);
  const [sheet, setSheet] = useState<Shown | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const listed = useRef('');
  const latest = useRef(external);
  latest.current = external;
  const content = useRef<HTMLDivElement>(null);
  const { load } = actions;
  useEffect(() => { if (online) load(); }, [load, online]);

  // The digits are gone. A sheet that showed them asks the scope again, and says so when it was the time that ended them.
  function drop(code: MadeCode) {
    const expired = Date.now() >= Date.parse(code.expiresAt);
    setMade(null);
    setSheet((shown) => shown?.view === 'code' ? { view: 'scope', expired } : shown);
  }

  // Once the server has listed this code, a list without it means it was used, cancelled or replaced.
  // A list read before the issue lacks it too, so that alone drops nothing.
  useEffect(() => {
    if (!made || !external) return;
    const { code, request } = external;
    if (request && request.id !== made.before) {
      // The code was entered. Only the sheet that showed it goes on to the approval.
      setMade(null);
      setSheet((shown) => shown?.view === 'code' ? { view: 'answer', request, reconnect: false } : shown);
    } else if (code?.expiresAt === made.expiresAt) listed.current = made.expiresAt;
    else if (listed.current === made.expiresAt) drop(made);
  }, [made, external]);

  // Without a host name there is nothing to issue, and the sheet must not come back by itself with the next one.
  const connected = !external || external.host !== null;
  useEffect(() => {
    if (!connected) setSheet((shown) => shown?.view === 'answer' ? shown : null);
  }, [connected]);

  // Neither the sheet of devices without a device in it.
  const rights = external?.rights ?? [];
  const listsNone = sheet?.view === 'devices' && !rights.length;
  useEffect(() => { if (listsNone) setSheet(null); }, [listsNone]);

  // The button pressed last leaves with its state of the sheet or with its device, so the focus goes back to the sheet itself.
  useEffect(() => {
    content.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
  }, [sheet?.view, sheet?.view === 'devices' && rights.length]);

  const off = !online || busy !== null;

  async function run<T>(key: string, request: () => Promise<Answer<T>>) {
    setBusy(key);
    setError(null);
    const answer = await request();
    setBusy(null);
    if (!answer.ok) setError(answer.refusal || t(lang, 'actionFailed'));
    return answer;
  }

  function open(shown: Shown | null) {
    setError(null);
    setSheet(shown);
  }

  async function issue(grant: ExternalGrant) {
    const answer = await run('issue', () => actions.issue(grant));
    if (!answer.ok) return;
    // A request known by now is of an earlier code.
    setMade({ ...answer.data, grant, before: latest.current?.request?.id });
    setSheet({ view: 'code' });
  }

  async function cancel(code: MadeCode) {
    if ((await run('cancel', actions.cancel)).ok) drop(code);
  }

  async function reply(id: string, approve: boolean) {
    if ((await run(approve ? 'approve' : 'refuse', () => actions.answer(id, approve))).ok) setSheet(null);
  }

  // A reconnection asks for the approval a code does, under its own name (WEB-52).
  const requests = external ? [
    ...(external.request ? [{ request: external.request, reconnect: false }] : []),
    ...external.reconnects.map((request) => ({ request, reconnect: true })),
  ] : [];
  const requestName = (reconnect: boolean) => t(lang, reconnect ? 'externalReconnectRequest' : 'externalRequest');
  const title = (shown: Shown) => shown.view === 'answer' ? requestName(shown.reconnect)
    : t(lang, shown.view === 'devices' ? 'externalRights' : 'externalAllow');

  return (
    <section className="chat-card" aria-label={t(lang, 'externalAccess')}>
      <strong className="flex flex-wrap items-center justify-between gap-x-3">
        {t(lang, 'externalAccess')}
        {external?.host && (
          <span className="flex items-center gap-2 type-secondary font-normal text-muted">
            <span className="value-dot" data-state={external.sessions.length ? 'saved' : undefined} aria-hidden="true" />
            {fill(t(lang, 'externalActive'), { n: external.sessions.length })}
          </span>
        )}
      </strong>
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
          <p>{t(lang, 'externalPurpose')}</p>
          <div className="chat-actions">
            <button type="button" className="primary" disabled={off} onClick={() => open({ view: 'scope', expired: false })}>
              {t(lang, 'externalAllow')}
            </button>
          </div>
          {made && (
            <div>
              <Line name={t(lang, 'externalCodeOpen')} disabled={busy !== null} press={() => open({ view: 'code' })} />
              <div className="px-2 type-secondary text-muted">
                <Countdown key={made.expiresAt} expiresAt={made.expiresAt} text={t(lang, 'externalCodeLeft')} over={() => drop(made)} />
              </div>
            </div>
          )}
          {requests.length > 0 && (
            <div role="status">
              {requests.map(({ request, reconnect }) => (
                <Line key={request.id} name={requestName(reconnect)} detail={request.device} disabled={busy !== null}
                  press={() => open({ view: 'answer', request, reconnect })} />
              ))}
            </div>
          )}
          {!external.sessions.length && <p>{t(lang, 'externalNoSessions')}</p>}
          {external.sessions.length > 0 && (
            <ul className="list-none space-y-2 pl-0" aria-label={t(lang, 'externalSessions')}>
              {external.sessions.map((session) => (
                <SessionCard key={session.id} lang={lang} rooms={rooms} session={session} disabled={off}
                  pending={busy === session.id} dimmed={busy === session.id || busy === 'all'}
                  end={() => void run(session.id, () => actions.end(session.id))} />
              ))}
            </ul>
          )}
          {external.sessions.length > 1 && (
            <div className="chat-actions">
              <PendingButton lang={lang} pending={busy === 'all'} type="button" disabled={off} onClick={() => void run('all', actions.endAll)}>{t(lang, 'externalEndAll')}</PendingButton>
            </div>
          )}
          {rights.length > 0 && (
            <Line name={t(lang, 'externalRights')} aside={rights.length} disabled={busy !== null}
              press={() => open({ view: 'devices' })} />
          )}
        </>
      )}
      <HostCard lang={lang} online={online} status={hostName} failed={hostFailed} actions={actions} />
      {error !== null && !sheet && <p className="error" role="alert">{error}</p>}
      {/* Outside the card, whose rules for its lines would restyle the sheet, and outside the view, which slides. */}
      {sheet && createPortal(
        <Sheet title={title(sheet)} dismissable
          close={() => { if (busy === null) open(null); }}>
          <div ref={content} className="space-y-3">
            {sheet.view === 'answer' ? (
              // Its own answer on the way can end it before the reply of the server is here.
              <ExternalAnswer lang={lang} online={online} rooms={rooms} request={sheet.request} busy={busy} error={error}
                ended={busy === null && !requests.some(({ request }) => request.id === sheet.request.id)}
                answer={(approve) => void reply(sheet.request.id, approve)} />
            ) : sheet.view === 'devices' ? (
              <DevicesSheet lang={lang} online={online} rooms={rooms} rights={rights} busy={busy} error={error}
                remove={(id) => void run(`right ${id}`, () => actions.removeRight(id))}
                removeAll={() => void run('rights', actions.removeRights)} />
            ) : (
              <ExternalSheet lang={lang} online={online} rooms={rooms} host={external?.host ?? ''}
                made={sheet.view === 'code' ? made : null} expired={sheet.view === 'scope' && sheet.expired}
                busy={busy} error={error} issue={(grant) => void issue(grant)}
                cancel={() => { if (made) void cancel(made); }} over={() => { if (made) drop(made); }} />
            )}
          </div>
        </Sheet>, document.body)}
    </section>
  );
}
