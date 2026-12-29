import type { Conversation } from './reduce';
import { t, type Language } from '../i18n/strings';
import { useState } from 'react';
import { PendingButton } from '../ui/PendingButton';
import { choiceLayout } from './Messages';

type Approval = NonNullable<Conversation['approval']>;
/** Open questions of work runs. `count`: those for the owner. `handled`: the runs whose coordinator answers (WEB-39), unnamed by an older server. */
type RunQuestions = { count: number; work?: string; handled?: string[] };

function ApprovalActions({ lang, approval, disabled, decide }: {
  lang: Language; approval: Approval; disabled: boolean; decide: (id: string, approve: boolean) => Promise<boolean>;
}) {
  // Belongs to the approval object it answered: a renewed one can be answered again, even under the same id.
  const [answer, setAnswer] = useState<{ approval: Approval; choice: boolean } | null>(null);
  const pending = answer?.approval === approval ? answer.choice : null;
  async function choose(choice: boolean) {
    if (pending !== null) return;
    const given = { approval, choice };
    setAnswer(given);
    if (!await decide(approval.id, choice)) setAnswer((current) => current === given ? null : current);
  }
  return <div className="chat-actions">
    <PendingButton lang={lang} className="primary" pending={pending === true} disabled={disabled || pending !== null} onClick={() => void choose(true)}>{t(lang, 'approve')}</PendingButton>
    <PendingButton lang={lang} pending={pending === false} disabled={disabled || pending !== null} onClick={() => void choose(false)}>{t(lang, 'decline')}</PendingButton>
  </div>;
}

export function Question({ lang, approval, questions, disabled, decide, fill }: {
  lang: Language; approval: Conversation['approval']; questions: Exclude<Conversation['questions'], { count: number }> | RunQuestions;
  disabled: boolean; decide: (id: string, approve: boolean) => Promise<boolean>; fill: (text: string) => void;
}) {
  return (
    <>
      {approval && <section className="chat-card">
        <strong>{t(lang, 'approval')}</strong>
        <p>{[approval.action, approval.work].filter(Boolean).join(' · ')}</p>
        {approval.preview && <p className="approval-preview">{approval.preview}</p>}
        <ApprovalActions lang={lang} approval={approval} disabled={disabled} decide={decide} />
      </section>}
      {Array.isArray(questions) ? questions.map(({ text, options }, index) => (
        <section className="chat-card" key={index}>
          <p>{text}</p>
          <div className="chat-actions choices" data-layout={choiceLayout(options.map(({ label }) => label))}>
            {options.map((option, i) => <button key={i} onClick={() => fill(option.text ?? option.label)}>{option.label}</button>)}
          </div>
        </section>
      )) : <>
        {Boolean(questions?.count) && <p className="chat-card" role="status">{[t(lang, 'question'), questions?.count, questions?.work].filter(Boolean).join(' · ')}</p>}
        {questions?.handled?.map((work) => <p className="chat-card" role="status" key={work}>{t(lang, 'coordinatorHandles')} · {work}</p>)}
      </>}
    </>
  );
}
