import type { Conversation } from './reduce';
import { t, type Language } from '../i18n/strings';
import { useState } from 'react';
import { PendingButton } from '../ui/PendingButton';

function ApprovalActions({ lang, id, disabled, decide }: {
  lang: Language; id: string; disabled: boolean; decide: (id: string, approve: boolean) => Promise<boolean>;
}) {
  const [pending, setPending] = useState<boolean | null>(null);
  async function choose(choice: boolean) {
    if (pending !== null) return;
    setPending(choice);
    if (!await decide(id, choice)) setPending(null);
  }
  return <div className="chat-actions">
    <PendingButton lang={lang} className="primary" pending={pending === true} disabled={disabled || pending !== null} onClick={() => void choose(true)}>{t(lang, 'approve')}</PendingButton>
    <PendingButton lang={lang} pending={pending === false} disabled={disabled || pending !== null} onClick={() => void choose(false)}>{t(lang, 'decline')}</PendingButton>
  </div>;
}

export function Question({ lang, approval, questions, disabled, decide, fill }: {
  lang: Language; approval: Conversation['approval']; questions: Conversation['questions'];
  disabled: boolean; decide: (id: string, approve: boolean) => Promise<boolean>; fill: (text: string) => void;
}) {
  return (
    <>
      {approval && <section className="chat-card">
        <strong>{t(lang, 'approval')}</strong>
        <p>{[approval.action, approval.work].filter(Boolean).join(' · ')}</p>
        {approval.preview && <p className="approval-preview">{approval.preview}</p>}
        <ApprovalActions key={approval.id} lang={lang} id={approval.id} disabled={disabled} decide={decide} />
      </section>}
      {Array.isArray(questions) ? questions.map(({ text, options }, index) => (
        <section className="chat-card" key={index}>
          <p>{text}</p>
          <div className="chat-actions">
            {options.map((option, i) => <button key={i} onClick={() => fill(option.text ?? option.label)}>{option.label}</button>)}
          </div>
        </section>
      )) : Boolean(questions?.count) && <p className="chat-card" role="status">{[t(lang, 'question'), questions?.count, questions?.work].filter(Boolean).join(' · ')}</p>}
    </>
  );
}
