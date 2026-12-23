import { useState } from 'react';
import type { Answer } from '../../api/accounts';
import { fill, t, type Language } from '../../i18n/strings';
import { kindName } from './kinds';

export type WithdrawRights = (project: string, kind: string) => Promise<Answer>;

/** One collapsed line, and nothing while the list is empty. */
export function AlwaysAllowed({ lang, project, kinds, online, withdraw }: {
  lang: Language; project: string; kinds: string[]; online: boolean; withdraw: WithdrawRights;
}) {
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!kinds.length) return null;

  async function send(kind: string) {
    setSending(kind);
    setError(null);
    const reply = await withdraw(project, kind);
    setSending(null);
    if (!reply.ok) setError(reply.refusal || t(lang, 'actionFailed'));
  }

  return (
    <details className="lobby-notices always-allowed">
      <summary>{fill(t(lang, 'alwaysAllowed'), { n: kinds.length })}</summary>
      {error !== null && <p className="chat-card error" role="alert">{error}</p>}
      <ul className="notice-list">
        {kinds.map((kind) => (
          <li className="chat-card" key={kind}>
            <p>{kindName(lang, kind)}</p>
            <div className="chat-actions">
              <button type="button" aria-label={`${t(lang, 'withdraw')} ${kindName(lang, kind)}`}
                disabled={!online || sending !== null} onClick={() => void send(kind)}>{t(lang, 'withdraw')}</button>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
