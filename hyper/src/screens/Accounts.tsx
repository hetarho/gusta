import { useCallback, useEffect, useRef, useState } from 'react';
import { toolName, type Account, type AccountActions, type AccountRef } from '../api/accounts';
import { ProgressBar } from '../app/ProgressBar';
import { AddAccount } from '../features/accounts/AddAccount';
import type { SignInEnd } from '../features/accounts/relay';
import { RemoveAccount } from '../features/accounts/RemoveAccount';
import { SignInPanel } from '../features/accounts/SignInPanel';
import { SignInState } from '../features/accounts/SignInState';
import { PendingButton } from '../ui/PendingButton';
import { t, usageLabel, type Language } from '../i18n/strings';

const keyOf = ({ tool, label }: AccountRef) => `${tool}/${label}`;
const ends = { 'signed-in': 'signInDone', failed: 'signInFailed', cancelled: 'signInCancelled' } as const;

export function Accounts({ lang, accounts, failed, online, load, actions }: {
  lang: Language; accounts: Account[] | null; failed: boolean; online: boolean; load: () => void; actions: AccountActions;
}) {
  const [removing, setRemoving] = useState<Account | null>(null);
  const [relay, setRelay] = useState<{ id: string; account: AccountRef } | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  // What the last sign-in of a row came to.
  const [result, setResult] = useState<{ key: string; text: string; error: boolean } | null>(null);
  const shown = useRef(false);
  const running = useRef<string | null>(null);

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

  async function signIn(account: AccountRef) {
    setStarting(keyOf(account));
    setResult(null);
    const answer = await actions.startSignIn(account);
    if (!shown.current) {
      if (answer.ok) void actions.cancelSignIn(answer.data);
      return;
    }
    setStarting(null);
    if (!answer.ok) return setResult({ key: keyOf(account), text: answer.refusal || t(lang, 'actionFailed'), error: true });
    running.current = answer.data;
    setRelay({ id: answer.data, account });
  }

  const relayKey = relay && keyOf(relay.account);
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
        {failed && <p className="chat-card error" role="alert">{t(lang, 'accountsError')}</p>}
        {!accounts && !failed && <p className="chat-card" role="status">{t(lang, 'loading')}</p>}
        {accounts && !accounts.length && <p className="chat-card empty-line">{t(lang, 'noAccounts')}</p>}
        <ul>
          {accounts?.map((account) => {
            const { tool, label, identifier, loggedIn, usage } = account;
            const key = keyOf(account);
            const name = `${toolName(tool)} ${label}`;
            const figure = usageLabel(lang, { percent: usage, at: account.usageAt, reason: account.usageReason });
            return (
              <li className={`chat-card${removingKey === key ? ' opacity-50' : ''}`} key={key}>
                <p><strong>{toolName(tool)}</strong> {label}</p>
                {identifier && <p>{identifier}</p>}
                <p><SignInState lang={lang} state={loggedIn === null ? 'unknown' : loggedIn ? 'in' : 'out'} />{figure && ` · ${figure}`}</p>
                {usage !== null && <ProgressBar label={`${t(lang, 'usage')} ${name}`} value={usage} />}
                {result?.key === key && (
                  <p className={result.error ? 'error' : undefined} role={result.error ? 'alert' : 'status'}>{result.text}</p>
                )}
                <div className="chat-actions">
                  <PendingButton lang={lang} pending={starting === key} type="button" className={loggedIn === false ? 'primary' : undefined}
                    aria-label={`${t(lang, 'signInStart')} ${name}`} disabled={!online || !!starting}
                    onClick={() => void signIn(account)}>{t(lang, 'signInStart')}</PendingButton>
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
        <SignInPanel key={relay.id} lang={lang} account={relay.account} id={relay.id} online={online} actions={actions}
          end={end} close={cancel} />
      )}
    </>
  );
}
