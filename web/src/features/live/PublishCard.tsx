// The card of a request to publish (HYPER-48). It names what would go public, and only a press on it publishes that.
import { stepNames, type LiveState } from '../../api/live';
import type { PublishAnswer, PublishPress, PublishPresses, PublishRequest, PublishState } from '../../api/publish';
import type { Message } from '../../chat/reduce';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';

export type AnswerPublish = (request: string, answer: PublishAnswer) => Promise<void>;

const outcomes = {
  publishing: 'livePublishing', published: 'publishDone', failed: 'publishFailed', 'not-now': 'publishDeclined',
  overtaken: 'publishOvertaken', interrupted: 'rightsInterrupted',
} as const satisfies Record<Exclude<PublishState, 'waiting'>, Key>;

const unfinished = ({ state }: PublishRequest) => state === 'waiting' || state === 'publishing';
export const finishedPublishes = (requests: PublishRequest[]) => requests.filter((request) => !unfinished(request));

// The server tells an end in one line of its own: LIVE_REQUEST_PREFIX and liveRequestMessage of src/publish-live-requests.mjs.
const PREFIX = 'Publish request ';
const END = new RegExp(`^${PREFIX}(\\S+) \\([^)]*\\): .*$`);

/** The request whose end this message tells. A longer text that quotes the line is an answer of the coordinator's. */
export const publishEnd = ({ who, text }: Message) => who === 'user' ? undefined : END.exec(text)?.[1];

function aheadLabel(lang: Language, ahead: number | null) {
  if (ahead === null) return t(lang, 'publishAheadUnknown');
  return ahead === 1 ? t(lang, 'publishAheadOne') : fill(t(lang, 'publishAhead'), { n: ahead });
}

/** `live`: what the project hosts, when this page read it: it tells the step of the publishing. `press`: the last one here that
 * the server's state of the request has not settled. */
export function PublishCard({ lang, request, press, online, external, live, answer, className = '' }: {
  lang: Language; request: PublishRequest; press?: PublishPress; online: boolean; external: boolean; live?: LiveState; answer?: AnswerPublish; className?: string;
}) {
  const { id, commit, subject, ahead, commands, neededEmpty, reason } = request;
  const pending = press?.state === 'sent' || press?.state === 'taken';
  const state = request.state === 'waiting' && press?.answer === 'publish' && pending ? 'publishing' : request.state;
  const step = request.state === 'publishing' && live?.state === 'publishing' ? live.step : null;
  const disabled = !online || pending || press?.state === 'unsure';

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
      </> : <>
        {neededEmpty > 0 && <p className="type-secondary text-warning">{fill(t(lang, 'liveValueNeededEmpty'), { n: neededEmpty })}</p>}
        {!answer ? <p role="status">{t(lang, 'rightsTrustedDevice')}</p> : <>
        {press?.state === 'refused' && <p className="error approval-preview" role="alert">{press.reason || t(lang, 'actionFailed')}</p>}
        {press?.state === 'unsure' && <p role="status">{t(lang, 'publishUnsure')}</p>}
        {press?.state === 'unheard' && <p role="status">{t(lang, 'publishUnheard')}</p>}
        <div className="chat-actions">
          <button type="button" className="primary" disabled={disabled} onClick={() => void answer(id, 'publish')}>{t(lang, 'livePublish')}</button>
          <PendingButton lang={lang} pending={pending && press.answer === 'not-now'} type="button" disabled={disabled}
            onClick={() => void answer(id, 'not-now')}>{t(lang, 'publishNotNow')}</PendingButton>
        </div>
        </>}
      </>}
    </section>
  );
}

/** The unfinished requests, newest last. Without `answer` a card only shows. */
export function PublishCards({ requests, presses, ...card }: { requests: PublishRequest[]; presses: PublishPresses }
  & Omit<Parameters<typeof PublishCard>[0], 'request' | 'press'>) {
  return requests.filter(unfinished).map((request) =>
    <PublishCard key={request.id} {...card} request={request} press={presses[request.id]} />);
}
