// The card of a request to publish (HYPER-48). It names what would go public, and only a press on it publishes that.
import { useEffect, useState } from 'react';
import type { Answer } from '../../api/accounts';
import type { LiveState } from '../../api/live';
import type { PublishAnswer, PublishRequest, PublishState } from '../../api/publish';
import type { Message } from '../../chat/reduce';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { stepNames } from './Live';

export type AnswerPublish = (request: string, answer: PublishAnswer) => Promise<Answer>;

const outcomes = {
  publishing: 'livePublishing', published: 'publishDone', failed: 'publishFailed', 'not-now': 'publishDeclined',
  overtaken: 'publishOvertaken', interrupted: 'rightsInterrupted',
} as const satisfies Record<Exclude<PublishState, 'waiting'>, Key>;

const unfinished = ({ state }: PublishRequest) => state === 'waiting' || state === 'publishing';
export const finishedPublishes = (requests: PublishRequest[]) => requests.filter((request) => !unfinished(request));

// The server tells an end in one line of its own: LIVE_REQUEST_PREFIX and liveRequestMessage of src/hyper-live-requests.mjs.
const PREFIX = 'Publish request ';
const END = new RegExp(`^${PREFIX}(\\S+) \\([^)]*\\): .*$`);

/** The request whose end this message tells. A longer text that quotes the line is an answer of the coordinator's. */
export const publishEnd = ({ who, text }: Message) => who === 'user' ? undefined : END.exec(text)?.[1];

function aheadLabel(lang: Language, ahead: number | null) {
  if (ahead === null) return t(lang, 'publishAheadUnknown');
  return ahead === 1 ? t(lang, 'publishAheadOne') : fill(t(lang, 'publishAhead'), { n: ahead });
}

/** `live`: what the project hosts, when this page read it: it tells the step of the publishing. */
export function PublishCard({ lang, request, online, external, live, answer, className = '' }: {
  lang: Language; request: PublishRequest; online: boolean; external: boolean; live?: LiveState; answer?: AnswerPublish; className?: string;
}) {
  const { id, commit, subject, ahead, commands, reason } = request;
  // Stays set once the server took the answer, until the request's new state arrives.
  const [sent, setSent] = useState<PublishAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The answer to a press may never come over a lost connection: what the server tells after it decides.
  useEffect(() => { if (!online || request.state !== 'waiting') setSent(null); }, [online, request.state]);
  const state = request.state === 'waiting' && sent === 'publish' ? 'publishing' : request.state;
  const step = request.state === 'publishing' && live?.state === 'publishing' ? live.step : null;
  const disabled = !online || sent !== null;

  async function send(choice: PublishAnswer) {
    if (!answer) return;
    setSent(choice);
    setError(null);
    const reply = await answer(id, choice);
    if (reply.ok) return;
    setSent(null);
    setError(reply.refusal || t(lang, 'actionFailed'));
  }

  return (
    <section className={`chat-card publish-card animate-[notice-in_0.15s_ease-out] ${className}`}
      aria-label={`${t(lang, 'publishRequest')} · ${commit.slice(0, 7)}`}>
      <p><strong>{t(lang, 'publishRequest')}</strong></p>
      <p><code>{commit.slice(0, 7)}</code> {subject}</p>
      <p className="text-muted">{aheadLabel(lang, ahead)}</p>
      {!external && commands && <>
        <p>{t(lang, 'publishCommands')}</p>
        <p className="text-muted">{t(lang, 'publishBuild')}</p>
        <p className="approval-preview"><code>{commands.build}</code></p>
        <p className="text-muted">{t(lang, 'publishServe')}</p>
        <p className="approval-preview"><code>{commands.serve}</code></p>
      </>}
      {state !== 'waiting' ? <>
        <p role="status">{t(lang, outcomes[state])}{step && ` · ${t(lang, stepNames[step])}`}</p>
        {(state === 'failed' || state === 'overtaken') && reason && <p className="approval-preview">{reason}</p>}
      </> : !answer ? <p role="status">{t(lang, 'rightsTrustedDevice')}</p> : <>
        {error !== null && <p className="error approval-preview" role="alert">{error}</p>}
        <div className="chat-actions">
          <button type="button" className="primary" disabled={disabled} onClick={() => void send('publish')}>{t(lang, 'livePublish')}</button>
          <PendingButton lang={lang} pending={sent === 'not-now'} type="button" disabled={disabled}
            onClick={() => void send('not-now')}>{t(lang, 'publishNotNow')}</PendingButton>
        </div>
      </>}
    </section>
  );
}

/** The unfinished requests, newest last. Without `answer` a card only shows. */
export function PublishCards({ requests, ...card }: { requests: PublishRequest[] } & Omit<Parameters<typeof PublishCard>[0], 'request'>) {
  return requests.filter(unfinished).map((request) => <PublishCard key={request.id} {...card} request={request} />);
}
