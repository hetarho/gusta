import { PendingButton } from '../../ui/PendingButton';
import { useState } from 'react';
import { toolName, type Account, type AccountActions } from '../../api/accounts';
import { t, type Language } from '../../i18n/strings';
import { Sheet } from './Sheet';

/** Asks before it sends. */
export function RemoveAccount({ lang, account, online, remove, close }: {
  lang: Language; account: Account; online: boolean; remove: AccountActions['remove']; close: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    const answer = await remove(account);
    if (answer.ok) return close();
    setBusy(false);
    setError(answer.refusal || t(lang, 'actionFailed'));
  }

  return (
    <Sheet title={`${toolName(account.tool)} ${account.label}`} close={() => { if (!busy) close(); }} dismissable>
      {account.identifier && <p>{account.identifier}</p>}
      <p>{t(lang, 'removeQuestion')}</p>
      {error !== null && <p className="error" role="alert">{error}</p>}
      <div className="chat-actions">
        <button type="button" disabled={busy} onClick={close}>{t(lang, 'cancel')}</button>
        <PendingButton lang={lang} pending={busy} type="button" className="primary" disabled={!online || busy} onClick={() => void confirm()}>
          {t(lang, 'remove')}
        </PendingButton>
      </div>
    </Sheet>
  );
}
