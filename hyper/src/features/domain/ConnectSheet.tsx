import { PendingButton } from '../../ui/PendingButton';
import { useState } from 'react';
import type { Answer } from '../../api/accounts';
import { t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';

/** A host name and a DNS API token for it: the preview domain's and the external host name's (HYPER-6, HYPER-30). */
export function ConnectSheet({ lang, title, field, label, hint, online, connect, close }: {
  lang: Language; title: string; field: string; label: string; hint: string; online: boolean;
  connect: (name: string, token: string) => Promise<Answer>; close: () => void;
}) {
  const [name, setName] = useState('');
  // The token lives in this field only, until it is sent or the sheet closes.
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const secret = token.trim();
    setToken('');
    setBusy(true);
    setError(null);
    const answer = await connect(name.trim(), secret);
    if (answer.ok) return close();
    setBusy(false);
    setError(answer.refusal || t(lang, 'actionFailed'));
  }

  return (
    <Sheet title={title} close={() => { if (!busy) close(); }}>
      <form onSubmit={(event) => { event.preventDefault(); if (!busy && online && name.trim() && token.trim()) void submit(); }}>
        <label>
          {label}
          <input className="block w-full" name={field} value={name} disabled={!online} autoComplete="off"
            autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={({ target }) => setName(target.value)} />
        </label>
        <p>{hint}</p>
        <label>
          {t(lang, 'dnsToken')}
          <input className="block w-full" type="password" name="token" value={token} disabled={!online} autoComplete="off"
            onChange={({ target }) => setToken(target.value)} />
        </label>
        <p>{t(lang, 'dnsTokenHint')}</p>
        <p>{t(lang, 'dnsTokenCheck')}</p>
        {error !== null && <p className="error" role="alert">{error}</p>}
        <div className="chat-actions">
          <button type="button" disabled={busy} onClick={close}>{t(lang, 'cancel')}</button>
          <PendingButton lang={lang} pending={busy} className="primary" disabled={!online || busy || !name.trim() || !token.trim()}>{t(lang, 'connect')}</PendingButton>
        </div>
      </form>
    </Sheet>
  );
}
