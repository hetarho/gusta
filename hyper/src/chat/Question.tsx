import type { Conversation } from './reduce';
import { t, type Language } from '../i18n/strings';

export function Question({ lang, approval, questions, disabled, decide, fill }: {
  lang: Language; approval: Conversation['approval']; questions: Conversation['questions'];
  disabled: boolean; decide: (id: string, approve: boolean) => void; fill: (text: string) => void;
}) {
  return (
    <>
      {approval && <section className="chat-card">
        <strong>{t(lang, 'approval')}</strong>
        <p>{[approval.action, approval.work].filter(Boolean).join(' · ')}</p>
        {approval.preview && <p className="approval-preview">{approval.preview}</p>}
        <div className="chat-actions">
          <button className="primary" disabled={disabled} onClick={() => decide(approval.id, true)}>{t(lang, 'approve')}</button>
          <button disabled={disabled} onClick={() => decide(approval.id, false)}>{t(lang, 'decline')}</button>
        </div>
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
