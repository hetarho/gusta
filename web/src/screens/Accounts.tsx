import { useCallback, useEffect, useRef, useState } from 'react';
import { SIGN_IN_SIDES, toolName, type Account, type AccountActions, type AccountRef } from '../api/accounts';
import { ProgressBar } from '../app/ProgressBar';
import { AddAccount } from '../features/accounts/AddAccount';
import { signInKey, type SignInEnd, type SignInTarget } from '../features/accounts/relay';
import { RemoveAccount } from '../features/accounts/RemoveAccount';
import { SignInPanel } from '../features/accounts/SignInPanel';
import { SignInState } from '../features/accounts/SignInState';
import { PendingButton } from '../ui/PendingButton';
import { resetLabel, sideLabel, t, usageLabel, type Language } from '../i18n/strings';

const keyOf = ({ tool, label }: AccountRef) => `${tool}/${label}`;
const ends = { 'signed-in': 'signInDone', failed: 'signInFailed', cancelled: 'signInCancelled' } as const;

export function Accounts({ lang, accounts, failed, online, load, actions }: {
  lang: Language; accounts: Account[] | null; failed: boolean; online: boolean; load: () => void; actions: AccountActions;
}) {
  const [removing, setRemoving] = useState<Account | null>(null);
  const [relay, setRelay] = useState<({ id: string } & SignInTarget) | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  // What the last sign-in of a row, or of one of its two lines, came to.
  const [result, setResult] = useState<{ key: string; text: string; error: boolean } | null>(null);
  const shown = useRef(false);
  const running = useRef<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const reading = useRef(false);

  useEffect(() => { if (online) load(); }, [load, online]);

  // Leaving the view cancels its relay, so the account can be signed in again.
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      // StrictMode leaves and returns at once: only a view that stayed away cancels.
      queueMicrotask(() => { if (!shown.current && running.current) void actions.cancelSignIn(running.current); });
    };
  }, [actions]);

  async function signIn(target: SignInTarget) {
    const { account, side } = target;
    setStarting(signInKey(target));
    setResult(null);
    const answer = await actions.startSignIn(account, side);
    if (!shown.current) {
      if (answer.ok) void actions.cancelSignIn(answer.data);
      return;
    }
    setStarting(null);
    if (!answer.ok) return setResult({ key: signInKey(target), text: answer.refusal || t(lang, 'actionFailed'), error: true });
    running.current = answer.data;
    setRelay({ id: answer.data, ...target });
  }

  async function refresh() {
    if (reading.current) return;
    reading.current = true;
    setRefreshing(true);
    setRefreshError(null);
    const answer = await actions.refresh();
    reading.current = false;
    if (!shown.current) return;
    setRefreshing(false);
    if (!answer.ok) setRefreshError(answer.refusal || t(lang, 'refreshUsageFailed'));
  }

  const relayKey = relay && signInKey(relay);
  const end = useCallback((outcome: SignInEnd) => {
    running.current = null;
    setRelay(null);
    if (relayKey) {
      setResult({
        key: relayKey, error: outcome.state !== 'signed-in',
        text: outcome.state === 'gone' ? outcome.refusal || t(lang, 'actionFailed') : t(lang, ends[outcome.state]),
      });
    }
    load();
  }, [relayKey, lang, load]);

  function cancel() {
    if (running.current) void actions.cancelSignIn(running.current);
    running.current = null;
    setRelay(null);
  }

  return (
    <>
      <div className="chat-scroll">
        <div className="chat-actions items-center justify-end">
          {refreshError && <p className="error mr-auto" role="alert">{refreshError}</p>}
          {/* A button of `.chat-actions` is pressed over at least 44 CSS px each way: the theme reaches past its edge (HYPER-10). */}
          <PendingButton lang={lang} pending={refreshing} type="button"
            disabled={!online || refreshing} onClick={() => void refresh()}>{t(lang, 'refreshUsage')}</PendingButton>
        </div>
        {failed && <p className="chat-card error" role="alert">{t(lang, 'accountsError')}</p>}
        {!accounts && !failed && <p className="chat-card" role="status">{t(lang, 'loading')}</p>}
        {accounts && !accounts.length && <p className="chat-card empty-line">{t(lang, 'noAccounts')}</p>}
        <ul>
          {accounts?.map((account) => {
            const { tool, label, identifier, loggedIn, sides, usage } = account;
            const key = keyOf(account);
            const name = `${toolName(tool)} ${label}`;
            const figure = usageLabel(lang, { percent: usage, at: account.usageAt, reason: account.usageReason, left: true });
            const reset = usage === null ? '' : resetLabel(lang, account.usageResetAt);
            const stateOf = (signedIn: boolean | null) => signedIn === null ? 'unknown' : signedIn ? 'in' : 'out';
            const outcome = (target: SignInTarget) => result?.key === signInKey(target) && (
              <p className={result.error ? 'error' : undefined} role={result.error ? 'alert' : 'status'}>{result.text}</p>
            );
            const signInButton = (target: SignInTarget, signedIn: boolean | null, called: string) => (
              <PendingButton lang={lang} pending={starting === signInKey(target)} type="button" className={signedIn === false ? 'primary' : undefined}
                aria-label={`${t(lang, 'signInStart')} ${called}`} disabled={!online || !!starting}
                onClick={() => void signIn(target)}>{t(lang, 'signInStart')}</PendingButton>
            );
            // Shown once when both sign-ins report the same one, else on each line.
            const shared = sides ? (sides.lobby.identifier === sides.rooms.identifier ? sides.lobby.identifier : null) : identifier;
            return (
              <li className={`chat-card${removingKey === key ? ' text-muted' : ''}`} key={key}>
                <p><strong>{toolName(tool)}</strong> {label}</p>
                {shared && <p>{shared}</p>}
                {sides ? (
                  <>
                    {SIGN_IN_SIDES.map((side) => {
                      const { signedIn, identifier: own } = sides[side];
                      const target = { account, side };
                      return (
                        <div className="space-y-1" role="group" aria-label={`${name} ${sideLabel(lang, side)}`} key={side}>
                          <p>
                            <strong>{sideLabel(lang, side)}</strong> <SignInState lang={lang} state={stateOf(signedIn)} />
                            {!shared && own && ` · ${own}`}
                          </p>
                          {signedIn === false && <p className="error">{t(lang, side === 'rooms' ? 'signedOutForRooms' : 'signedOutForLobby')}</p>}
                          {outcome(target)}
                          <div className="chat-actions">{signInButton(target, signedIn, `${name} ${sideLabel(lang, side)}`)}</div>
                        </div>
                      );
                    })}
                    {figure && <p>{figure}</p>}
                    {reset && <p className="font-semibold text-accent">{reset}</p>}
                  </>
                ) : (
                  <>
                    <p><SignInState lang={lang} state={stateOf(loggedIn)} />{figure && ` · ${figure}`}</p>
                    {reset && <p className="font-semibold text-accent">{reset}</p>}
                  </>
                )}
                {account.usageReadFailed && <p className="error">{t(lang, 'usageReadFailed')}</p>}
                {usage !== null && <ProgressBar label={`${t(lang, 'usage')} ${name}`} value={usage} />}
                {!sides && outcome({ account })}
                <div className="chat-actions">
                  {!sides && signInButton({ account }, loggedIn, name)}
                  <button type="button" aria-label={`${t(lang, 'remove')} ${name}`} disabled={!online}
                    onClick={() => setRemoving(account)}>{t(lang, 'remove')}</button>
                </div>
              </li>
            );
          })}
        </ul>
        {accounts && accounts.length > 0 && (
          <AddAccount lang={lang} tools={[...new Set(accounts.map(({ tool }) => tool))]} online={online} add={actions.add} />
        )}
      </div>
      {removing && (
        <RemoveAccount lang={lang} account={removing} online={online} remove={async (account) => {
          setRemovingKey(keyOf(account));
          try { return await actions.remove(account); } finally { setRemovingKey(null); }
        }}
          close={() => setRemoving(null)} />
      )}
      {relay && (
        <SignInPanel key={relay.id} lang={lang} account={relay.account} side={relay.side} id={relay.id} online={online} actions={actions}
          end={end} close={cancel} />
      )}
    </>
  );
}
