import { useState } from 'react';
import { automatic, WORDS_LENGTH, type RightsAnswer, type RightsRequest } from '../../api/rights';
import type { Answer } from '../../api/accounts';
import { t, type Language } from '../../i18n/strings';
import { kindName } from './kinds';
import { PendingButton } from '../../ui/PendingButton';

export type AnswerRights = (project: string, id: string, answer: RightsAnswer, words?: string) => Promise<Answer>;

const outcomes = { allowed: 'rightsAllowed', refused: 'rightsRefused', done: 'rightsDone', failed: 'rightsFailed', interrupted: 'rightsInterrupted' } as const;

function Card({ lang, request, online, answer }: {
  lang: Language; request: RightsRequest; online: boolean; answer?: AnswerRights;
}) {
  const { id, project, kind, reason, state } = request;
  const [words, setWords] = useState('');
  // Stays set once the server took the answer, until the request's new state arrives.
  const [sent, setSent] = useState<RightsAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const disabled = !online || sent !== null;
  const detail = state === 'refused' ? request.words : state === 'waiting' || state === 'allowed' ? '' : request.result;

  async function send(choice: RightsAnswer) {
    if (!answer) return;
    setSent(choice);
    setError(null);
    const reply = await answer(project, id, choice, choice === 'refuse' ? words.trim() : undefined);
    if (reply.ok) return;
    setSent(null);
    setError(reply.refusal || t(lang, 'actionFailed'));
  }

  return (
    <section className="chat-card rights-card" aria-label={`${t(lang, 'rightsRequest')} · ${kindName(lang, kind)}`}>
      <p><strong>{t(lang, 'rightsRequest')}</strong> <span className="code-chip">{kindName(lang, kind)}</span></p>
      <p className="approval-preview">{reason}</p>
      {state === 'waiting' && !answer ? <p role="status">{t(lang, 'rightsTrustedDevice')}</p> : state === 'waiting' ? (
        <>
          <label className="block">
            {t(lang, 'refuseWords')}
            <textarea className="block w-full" rows={2} maxLength={WORDS_LENGTH} disabled={disabled} value={words}
              onChange={({ target }) => setWords(target.value)} />
          </label>
          {error !== null && <p className="error" role="alert">{error}</p>}
          <div className="chat-actions">
            <PendingButton lang={lang} pending={sent === 'once'} type="button" className="primary" disabled={disabled} onClick={() => void send('once')}>
              {t(lang, 'allowOnce')}
            </PendingButton>
            <PendingButton lang={lang} pending={sent === 'always'} type="button" disabled={disabled} onClick={() => void send('always')}>{t(lang, 'allowAlways')}</PendingButton>
            <PendingButton lang={lang} pending={sent === 'refuse'} type="button" disabled={disabled} onClick={() => void send('refuse')}>{t(lang, 'refuse')}</PendingButton>
          </div>
        </>
      ) : (
        <>
          <p role="status">{t(lang, outcomes[state])}</p>
          {detail && <p className="approval-preview">{detail}</p>}
        </>
      )}
    </section>
  );
}

/** Every request the server keeps that the owner was asked about, newest last. Without `answer` a card only shows. */
export function RightsCards({ lang, requests, online, answer }: {
  lang: Language; requests: RightsRequest[]; online: boolean; answer?: AnswerRights;
}) {
  return requests.filter((request) => !automatic(request)).map((request) =>
    <Card key={request.id} lang={lang} request={request} online={online} answer={answer} />);
}
