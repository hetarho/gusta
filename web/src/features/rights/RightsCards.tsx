import { useState } from 'react';
import { automatic, WORDS_LENGTH, type RightsAnswer, type RightsRequest } from '../../api/rights';
import type { Answer } from '../../api/accounts';
import type { Message } from '../../chat/reduce';
import { t, type Language } from '../../i18n/strings';
import { kindName } from './kinds';
import { PendingButton } from '../../ui/PendingButton';

export type AnswerRights = (project: string, id: string, answer: RightsAnswer, words?: string) => Promise<Answer>;

const outcomes = { allowed: 'rightsAllowed', refused: 'rightsRefused', done: 'rightsDone', failed: 'rightsFailed', interrupted: 'rightsInterrupted' } as const;

/** A request that still needs the owner or the administrator. */
const unfinished = ({ state }: RightsRequest) => state === 'waiting' || state === 'allowed';

// The room hears an end as `Rights request <id> (<kind>): <state>` (src/host-request-cli.mjs). Only the id is read.
const END = /^Rights request (\S+) \(/;

const rightsEnd = ({ who, author, text }: Message) => who === 'user' && !author ? END.exec(text)?.[1] : undefined;

/** The finished requests whose end a shown message tells, by the place of the first message that tells it. `endOf`: the id
 * of the request whose end a message tells. */
export function toldEnds<Request extends { id: string }>(messages: Message[], finished: Request[], endOf = rightsEnd) {
  const left = new Map(finished.map((request) => [request.id, request]));
  const ends = new Map<number, Request>();
  messages.forEach((message, index) => {
    const id = endOf(message);
    const request = id === undefined ? undefined : left.get(id);
    if (request && left.delete(request.id)) ends.set(index, request);
  });
  return ends;
}

/** The requests whose card stands in this conversation. Without an id a room has one conversation. */
export const requestsOf = <Request extends { conversation: string | null }>(requests: Request[], conversation: string | undefined) =>
  requests.filter((request) => !conversation || !request.conversation || request.conversation === conversation);

/** The finished requests the owner was asked about. Their cards stand in the conversation. */
export const finishedRequests = (requests: RightsRequest[]) =>
  requests.filter((request) => !automatic(request) && !unfinished(request));

export function RightsCard({ lang, request, online, answer, className = '' }: {
  lang: Language; request: RightsRequest; online: boolean; answer?: AnswerRights; className?: string;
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
    <section className={`chat-card rights-card ${className}`} aria-label={`${t(lang, 'rightsRequest')} · ${kindName(lang, kind)}`}>
      <p><strong className="type-heading-3">{t(lang, 'rightsRequest')}</strong> <span className="code-chip">{kindName(lang, kind)}</span></p>
      <p className="approval-preview">{reason}</p>
      {state === 'waiting' && !answer ? <p role="status">{t(lang, 'rightsTrustedDevice')}</p> : state === 'waiting' ? (
        <>
          {error !== null && <p className="error" role="alert">{error}</p>}
          <div className="chat-actions">
            <PendingButton lang={lang} pending={sent === 'once'} type="button" className="primary" disabled={disabled} onClick={() => void send('once')}>
              {t(lang, 'allowOnce')}
            </PendingButton>
            <PendingButton lang={lang} pending={sent === 'always'} type="button" disabled={disabled} onClick={() => void send('always')}>{t(lang, 'allowAlways')}</PendingButton>
            <PendingButton lang={lang} pending={sent === 'refuse'} type="button" disabled={disabled} onClick={() => void send('refuse')}>{t(lang, 'refuse')}</PendingButton>
          </div>
          {/* Few refusals need words: the field opens on a press and does not stand before the answer. */}
          <details className="refuse-words">
            <summary>{t(lang, 'refuseWords')}</summary>
            <textarea className="block w-full" rows={2} maxLength={WORDS_LENGTH} disabled={disabled} value={words}
              aria-label={t(lang, 'refuseWords')} onChange={({ target }) => setWords(target.value)} />
          </details>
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

/** The unfinished requests the owner was asked about, newest last. Without `answer` a card only shows. */
export function RightsCards({ lang, requests, online, answer }: {
  lang: Language; requests: RightsRequest[]; online: boolean; answer?: AnswerRights;
}) {
  return requests.filter((request) => !automatic(request) && unfinished(request)).map((request) =>
    <RightsCard key={request.id} lang={lang} request={request} online={online} answer={answer} />);
}
