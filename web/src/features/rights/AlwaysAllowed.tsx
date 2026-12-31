import { useState } from 'react';
import type { Answer } from '../../api/accounts';
import type { MarkHolder } from '../../api/rights';
import { fill, t, type Language } from '../../i18n/strings';
import { Toast } from '../../chat/Toast';
import { GlobeIcon } from '../../chat/icons';
import { kindName } from './kinds';
import { PendingButton } from '../../ui/PendingButton';

export type WithdrawRights = (project: string, kind: string) => Promise<Answer>;

/** What the owner has to do before a holder can be closed: nothing for one that rests (WEB-33). */
const rest = (state: string) => state === 'idle' || state === 'stopped' ? 'holdRests' : state === 'question' ? 'holdAnswer' : 'holdWorks';
const stateKey = { holdRests: 'holdRests', holdAnswer: 'holdAnswer', holdWorks: 'holdWorks' } as const;

/** The resting warning of a room marked external (WEB-33), and the list as one collapsed line while it has an entry. */
export function AlwaysAllowed({ lang, project, kinds, marked, holding, order = [], online, withdraw, endMark }: {
  lang: Language; project: string; kinds: string[]; marked: boolean;
  /** Who holds the mark. Undefined of a server that does not say: the earlier line stands alone. */
  holding?: MarkHolder[];
  /** The ids of the open tabs: the rows follow it, then the closed ones. */
  order?: string[];
  online: boolean; withdraw: WithdrawRights;
  /** Closes the holders and starts a new conversation. False when a step failed. */
  endMark?: () => Promise<boolean>;
}) {
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  async function send(kind: string) {
    setSending(kind);
    setError(null);
    const reply = await withdraw(project, kind);
    setSending(null);
    if (!reply.ok) setError(reply.refusal || t(lang, 'actionFailed'));
  }

  const [failed, fail] = useState(false);
  async function end() {
    if (!endMark) return;
    setClosing(true);
    fail(false);
    const done = await endMark();
    setClosing(false);
    if (!done) fail(true);
  }

  const place = (id: string) => { const at = order.indexOf(id); return at < 0 ? order.length : at; };
  const rows = holding && [...holding].sort((a, b) => place(a.id) - place(b.id));
  const states = new Set(rows?.map(({ state }) => rest(state)));
  const wait = states.has('holdAnswer') ? 'markWaitAnswer' : states.has('holdWorks') ? 'markWaitWork' : undefined;
  const label = wait ? t(lang, wait) : rows?.length ? fill(t(lang, 'markClose'), { n: rows.length }) : t(lang, 'markStart');
  const detail = rows && (
    <>
      {rows.length > 0 && (
        <ul className="toast-holders">
          {rows.map((row) => (
            <li key={row.id}>
              <GlobeIcon />
              <span className="holder-title">{row.title || t(lang, 'newConversation')}</span>
              <span className="holder-state">{t(lang, stateKey[rest(row.state)])}</span>
            </li>
          ))}
        </ul>
      )}
      {failed && <p className="toast-fail" role="alert">{t(lang, 'markCloseFailed')}</p>}
      <PendingButton lang={lang} pending={closing} type="button" className="toast-end" disabled={!online || closing || Boolean(wait)}
        onClick={() => void end()}>{label}</PendingButton>
    </>
  );
  const mark = marked && (
    <Toast lang={lang} tone="caution" resting extra={detail}>
      <span className="external-mark">{rows?.length
        ? fill(t(lang, 'markHolding'), { n: rows.length })
        : fill(t(lang, 'externalMark'), { button: t(lang, 'newConversation') })}</span>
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
