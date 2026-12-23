import { useState } from 'react';
import { WORDS_LENGTH, type RightsAnswer, type RightsRequest } from '../../api/rights';
import type { Answer } from '../../api/accounts';
import { t, type Language } from '../../i18n/strings';
import { kindName } from './kinds';

export type AnswerRights = (project: string, id: string, answer: RightsAnswer, words?: string) => Promise<Answer>;

// Answered cards that stay in the conversation; the server keeps many more.
const ANSWERED_SHOWN = 3;

const outcomes = { allowed: 'rightsAllowed', refused: 'rightsRefused', done: 'rightsDone', failed: 'rightsFailed' } as const;
const open = ({ state }: RightsRequest) => state === 'waiting' || state === 'allowed';

function Card({ lang, request, online, answer }: {
  lang: Language; request: RightsRequest; online: boolean; answer: AnswerRights;
}) {
  const { id, project, kind, reason, state } = request;
  const [words, setWords] = useState('');
  // Stays set once the server took the answer, until the request's new state arrives.
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = !online || sent;
  const detail = state === 'refused' ? request.words : state === 'done' || state === 'failed' ? request.result : '';

  async function send(choice: RightsAnswer) {
    setSent(true);
    setError(null);
    const reply = await answer(project, id, choice, choice === 'refuse' ? words.trim() : undefined);
    if (reply.ok) return;
    setSent(false);
    setError(reply.refusal || t(lang, 'actionFailed'));
  }

  return (
    <section className="chat-card rights-card" aria-label={`${t(lang, 'rightsRequest')} · ${kindName(lang, kind)}`}>
      <p><strong>{t(lang, 'rightsRequest')}</strong> <span className="code-chip">{kindName(lang, kind)}</span></p>
      <p className="approval-preview">{reason}</p>
      {state === 'waiting' ? (
        <>
          <label className="block">
            {t(lang, 'refuseWords')}
            <textarea className="block w-full" rows={2} maxLength={WORDS_LENGTH} disabled={disabled} value={words}
              onChange={({ target }) => setWords(target.value)} />
          </label>
          {error !== null && <p className="error" role="alert">{error}</p>}
          <div className="chat-actions">
            <button type="button" className="primary" disabled={disabled} onClick={() => void send('once')}>
              {t(lang, 'allowOnce')}
            </button>
            <button type="button" disabled={disabled} onClick={() => void send('always')}>{t(lang, 'allowAlways')}</button>
            <button type="button" disabled={disabled} onClick={() => void send('refuse')}>{t(lang, 'refuse')}</button>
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

/** Every open request and the newest answered ones, newest last. */
export function RightsCards({ lang, requests, online, answer }: {
  lang: Language; requests: RightsRequest[]; online: boolean; answer: AnswerRights;
}) {
  const recent = new Set(requests.filter((request) => !open(request)).slice(-ANSWERED_SHOWN));
  return requests.filter((request) => open(request) || recent.has(request)).map((request) =>
    <Card key={request.id} lang={lang} request={request} online={online} answer={answer} />);
}
