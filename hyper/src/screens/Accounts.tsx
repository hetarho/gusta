import { useEffect } from 'react';
import { toolName, type Account } from '../api/accounts';
import { t, type Language } from '../i18n/strings';

export function Accounts({ lang, accounts, failed, online, load }: {
  lang: Language; accounts: Account[] | null; failed: boolean; online: boolean; load: () => void;
}) {
  useEffect(() => { if (online) load(); }, [load, online]);
  return (
    <div className="chat-scroll">
      {failed && <p className="chat-card error" role="alert">{t(lang, 'accountsError')}</p>}
      {!accounts && !failed && <p className="chat-card" role="status">{t(lang, 'loading')}</p>}
      {accounts && !accounts.length && <p className="chat-card">{t(lang, 'noAccounts')}</p>}
      <ul>
        {accounts?.map(({ tool, label, loggedIn, usage }) => (
          <li className="chat-card" key={`${tool}/${label}`}>
            <p><strong>{toolName(tool)}</strong> {label}</p>
            <p>{t(lang, loggedIn === null ? 'signInUnknown' : loggedIn ? 'signedIn' : 'signedOut')} · {usage === null
              ? t(lang, 'usageUnknown') : `${t(lang, 'usage')} ${Math.round(usage)}%`}</p>
            {usage !== null && <progress aria-label={`${t(lang, 'usage')} ${toolName(tool)} ${label}`} value={usage} max={100} />}
          </li>
        ))}
      </ul>
    </div>
  );
}
