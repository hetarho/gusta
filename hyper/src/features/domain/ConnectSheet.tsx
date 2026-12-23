import { useState } from 'react';
import type { DomainActions } from '../../api/domain';
import { t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';

export function ConnectSheet({ lang, replace, online, connect, close }: {
  lang: Language; replace: boolean; online: boolean; connect: DomainActions['connect']; close: () => void;
}) {
  const [base, setBase] = useState('');
  // The token lives in this field only, until it is sent or the sheet closes.
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const request = { base: base.trim(), token: token.trim(), ...(replace ? { replace } : {}) };
    setToken('');
    setBusy(true);
    setError(null);
    const answer = await connect(request);
    if (answer.ok) return close();
    setBusy(false);
    setError(answer.refusal || t(lang, 'actionFailed'));
  }

  return (
    <Sheet title={t(lang, 'connectDomain')} close={close}>
      <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <label>
          {t(lang, 'domainBase')}
          <input className="block w-full" name="base" value={base} disabled={!online} autoComplete="off"
            autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={({ target }) => setBase(target.value)} />
        </label>
        <p>{t(lang, 'domainBaseHint')}</p>
        <label>
          {t(lang, 'dnsToken')}
          <input className="block w-full" type="password" name="token" value={token} disabled={!online} autoComplete="off"
            onChange={({ target }) => setToken(target.value)} />
        </label>
        <p>{t(lang, 'dnsTokenHint')}</p>
        <p>{t(lang, 'dnsTokenCheck')}</p>
        {error !== null && <p className="error" role="alert">{error}</p>}
        <div className="chat-actions">
          <button type="button" onClick={close}>{t(lang, 'cancel')}</button>
          <button className="primary" disabled={!online || busy || !base.trim() || !token.trim()}>{t(lang, 'connect')}</button>
        </div>
      </form>
    </Sheet>
  );
}
