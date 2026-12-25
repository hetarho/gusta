import { useState } from 'react';
import type { Answer } from '../../api/accounts';
import { fill, t, type Language } from '../../i18n/strings';
import { Toast } from '../../chat/Toast';
import { kindName } from './kinds';
import { PendingButton } from '../../ui/PendingButton';

export type WithdrawRights = (project: string, kind: string) => Promise<Answer>;

/** The resting warning of a room marked external (HYPER-33), and the list as one collapsed line while it has an entry. */
export function AlwaysAllowed({ lang, project, kinds, marked, online, withdraw }: {
  lang: Language; project: string; kinds: string[]; marked: boolean; online: boolean; withdraw: WithdrawRights;
}) {
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function send(kind: string) {
    setSending(kind);
    setError(null);
    const reply = await withdraw(project, kind);
    setSending(null);
    if (!reply.ok) setError(reply.refusal || t(lang, 'actionFailed'));
  }

  const mark = marked && (
    <Toast lang={lang} tone="caution" resting>
      <span className="external-mark">{fill(t(lang, 'externalMark'), { button: t(lang, 'newConversation') })}</span>
    </Toast>
  );
  const list = kinds.length > 0 && (
    <details className="lobby-notices always-allowed">
      <summary>{fill(t(lang, 'alwaysAllowed'), { n: kinds.length })}</summary>
      {error !== null && <p className="chat-card error" role="alert">{error}</p>}
      <ul className="notice-list">
        {kinds.map((kind) => (
          <li className="chat-card" key={kind}>
            <p>{kindName(lang, kind)}</p>
            <div className="chat-actions">
              <PendingButton lang={lang} pending={sending === kind} type="button" aria-label={`${t(lang, 'withdraw')} ${kindName(lang, kind)}`}
                disabled={!online || sending !== null} onClick={() => void send(kind)}>{t(lang, 'withdraw')}</PendingButton>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
  return <>{mark}{list}</>;
}
