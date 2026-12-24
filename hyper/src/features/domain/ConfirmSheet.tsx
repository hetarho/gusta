import { PendingButton } from '../../ui/PendingButton';
import { useState } from 'react';
import type { Answer } from '../../api/accounts';
import { t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';

/** A question inside the page. `confirm` closes the sheet itself or returns the refusal. */
export function ConfirmSheet({ lang, title, question, action, online, refusal, confirm, close }: {
  lang: Language; title: string; question: string; action: string; online: boolean;
  /** Why an earlier confirmation was refused, shown from the start. */
  refusal?: string;
  confirm: () => Promise<Answer> | void; close: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(refusal ?? null);

  async function run() {
    setBusy(true);
    setError(null);
    const answer = await confirm();
    if (!answer) return;
    if (answer.ok) return close();
    setBusy(false);
    setError(answer.refusal || t(lang, 'actionFailed'));
  }

  return (
    <Sheet title={title} close={() => { if (!busy) close(); }} dismissable>
      <p>{question}</p>
      {error !== null && <p className="error" role="alert">{error}</p>}
      <div className="chat-actions">
        <button type="button" disabled={busy} onClick={close}>{t(lang, 'cancel')}</button>
        <PendingButton lang={lang} pending={busy} type="button" className="primary" disabled={!online || busy} onClick={() => void run()}>{action}</PendingButton>
      </div>
    </Sheet>
  );
}
