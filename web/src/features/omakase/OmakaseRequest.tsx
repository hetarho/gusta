// The request to the owner at the end of an omakase project's work, and what its orchestrator decided (WEB-70).
// Every text of the record was written by a session and is drawn as plain text.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Answer } from '../../api/accounts';
import {
  OMAKASE_DEFAULT_HOURS, OMAKASE_HOURS, OMAKASE_TEXT_LENGTH, omakaseAnswerPath, readOmakaseRefusal,
  type OmakaseAsk, type OmakaseBodies, type OmakaseDecision, type OmakaseEndReason, type OmakaseRoom,
} from '../../api/omakase';
import { HttpError } from '../../api/transport';
import type { createStore } from '../../app/store';
import { OpenIcon } from '../../chat/icons';
import { Chevron } from '../../components/Chevron';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { Sheet } from '../accounts/Sheet';
import { ConfirmSheet } from '../domain/ConfirmSheet';
import { dayTimeLabel } from '../notices/day';
import { reasonOf } from './OmakaseLine';
import { dayLabel, Period, refusalText, type OmakaseCalls } from './OmakaseStart';
import { useOmakaseRecord } from './Stage';

type Choice = 'take' | 'more' | 'away';

const ENDS = {
  period: 'omakaseEndPeriod', error: 'omakaseEndError', foundation: 'omakaseEndFoundation', 'left-in-row': 'omakaseEndLeft',
  'nothing-landed': 'omakaseEndNothing', 'no-idea': 'omakaseEndNoIdea', blocked: 'omakaseEndBlocked', publish: 'omakaseEndPublish',
} as const satisfies Record<OmakaseEndReason, Key>;

/** The words of a refused answer: the client's where they name a next step, else the server's own. */
function refusedText(lang: Language, error: unknown) {
  if (!(error instanceof HttpError)) return t(lang, 'omakaseAnswerLost');
  const refused = readOmakaseRefusal(error.data);
  if (refused && ['working', 'agents', 'domain'].includes(refused.reason)) return refusalText(lang, refused);
  return reasonOf(error) || t(lang, 'actionFailed');
}

export function DecisionList({ lang, decisions }: { lang: Language; decisions: OmakaseDecision[] }) {
  return (
    <ol className="omakase-decisions">
      {[...decisions].reverse().map(({ id, at, about, choice, reason }) => (
        <li key={id}>
          <p className="type-secondary text-muted">{[t(lang, 'omakaseDecidedBy'), at && dayTimeLabel(lang, at)].filter(Boolean).join(' · ')}</p>
          <strong>{about}</strong>
          <p>{choice}</p>
          {reason && <p className="type-secondary text-muted">{fill(t(lang, 'omakaseDecisionWhy'), { reason })}</p>}
        </li>
      ))}
    </ol>
  );
}

/** One line that opens the list of the decisions, from the first one on. */
function DecisionsLine({ lang, decisions }: { lang: Language; decisions: OmakaseDecision[] }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button type="button" className="omakase-decided" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {fill(t(lang, 'omakaseDecided'), { n: decisions.length })}<Chevron direction="right" />
      </button>
      {open && createPortal(
        <Sheet title={t(lang, 'omakaseDecisions')} close={close} dismissable>
          <DecisionList lang={lang} decisions={decisions} />
          <div className="chat-actions"><button type="button" onClick={close}>{t(lang, 'close')}</button></div>
        </Sheet>, document.body)}
    </>
  );
}

function Part({ lang, title, children, none }: { lang: Language; title: string; children: ReactNode; none: boolean }) {
  return (
    <section aria-label={title}>
      <p className="type-secondary font-semibold text-muted">{title}</p>
      {none ? <p>{t(lang, 'omakaseNone')}</p> : <ul>{children}</ul>}
    </section>
  );
}

function MoreSheet({ lang, online, text, setText, send, close }: {
  lang: Language; online: boolean; text: string; setText: (text: string) => void;
  send: (body: OmakaseBodies['more']) => Promise<Answer>; close: () => void;
}) {
  const [hours, setHours] = useState(OMAKASE_DEFAULT_HOURS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const words = text.trim();
  const blocked = !online || busy || !words;

  async function submit() {
    if (blocked) return;
    setBusy(true);
    setError(null);
    const answer = await send({ hours, text: words, language: lang });
    if (answer.ok) return;
    setBusy(false);
    setError(answer.refusal);
  }

  return (
    <Sheet title={t(lang, 'omakaseMore')} close={() => { if (!busy) close(); }} dismissable>
      <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <label>
          {t(lang, 'omakaseMoreText')}
          <textarea rows={4} maxLength={OMAKASE_TEXT_LENGTH} placeholder={t(lang, 'omakaseMorePlaceholder')} value={text} readOnly={busy}
            onChange={({ target }) => setText(target.value.slice(0, OMAKASE_TEXT_LENGTH))} />
        </label>
        <Period lang={lang} choices={OMAKASE_HOURS} value={hours} pick={setHours} disabled={busy} />
        <p className="omakase-allows type-secondary">{t(lang, 'omakaseMoreAllows')}</p>
        {error !== null && <p className="error" role="alert">{error}</p>}
        <div className="chat-actions">
          <button type="button" disabled={busy} onClick={close}>{t(lang, 'cancel')}</button>
          <PendingButton lang={lang} pending={busy} className="primary" disabled={blocked}>{t(lang, 'omakaseStart')}</PendingButton>
        </div>
      </form>
    </Sheet>
  );
}

function RequestCard({ lang, name, ask, online, external, text, setText, send }: {
  lang: Language; name: string; ask: OmakaseAsk; online: boolean; external: boolean; text: string; setText: (text: string) => void;
  send: <T extends Choice>(answer: T, body: OmakaseBodies[T]) => Promise<Answer>;
}) {
  const [open, setOpen] = useState<'more' | 'away' | null>(null);
  const [taking, setTaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pressed = useRef(false);
  const { deployed, reason, address, purpose, landed, left, missing } = ask;
  const href = deployed && address && /^https?:\/\//i.test(address) ? address : null;
  const close = () => setOpen(null);

  async function take() {
    if (pressed.current) return;
    pressed.current = true;
    setTaking(true);
    setError(null);
    const answer = await send('take', {});
    pressed.current = false;
    setTaking(false);
    if (!answer.ok) setError(answer.refusal);
  }

  return (
    <section className="chat-card omakase-request" aria-label={t(lang, 'omakaseRequest')}>
      <p className="type-display">{t(lang, deployed ? 'omakaseDeployed' : 'omakaseNotDeployed')}</p>
      {!deployed && reason && <p>{t(lang, ENDS[reason])}</p>}
      {name && <strong>{name}</strong>}
      {purpose && <p>{purpose}</p>}
      {href && <div className="chat-actions">
        <a className="open-link omakase-address" href={href} target="_blank" rel="noopener noreferrer"><span>{t(lang, 'omakaseOpen')}<small>{href}</small></span><OpenIcon /></a>
      </div>}
      <Part lang={lang} title={t(lang, 'omakaseLanded')} none={!landed.length}>{landed.map((title, index) => <li key={index}>{title}</li>)}</Part>
      <Part lang={lang} title={t(lang, 'omakaseLeft')} none={!left.length}>
        {left.map(({ title, reason: why }, index) => <li key={index}>{title}{why && <span className="text-muted"> · {why}</span>}</li>)}
      </Part>
      <Part lang={lang} title={t(lang, 'omakaseMissing')} none={!missing.length}>{missing.map((one, index) => <li key={index}>{one}</li>)}</Part>
      {error !== null && <p className="error" role="alert">{error}</p>}
      <div className="chat-actions">
        <PendingButton lang={lang} pending={taking} type="button" className="primary" disabled={!online || taking} onClick={() => void take()}>{t(lang, 'omakaseTake')}</PendingButton>
        {!external && <>
          <button type="button" aria-haspopup="dialog" disabled={!online || taking} onClick={() => setOpen('more')}>{t(lang, 'omakaseMore')}</button>
          <button type="button" aria-haspopup="dialog" disabled={!online || taking} onClick={() => setOpen('away')}>{t(lang, 'omakaseAway')}</button>
        </>}
      </div>
      {external && <p className="type-secondary text-muted">{t(lang, 'omakaseTrustedOnly')}</p>}
      {open && createPortal(open === 'more'
        ? <MoreSheet lang={lang} online={online} text={text} setText={setText} send={(body) => send('more', body)} close={close} />
        : <ConfirmSheet lang={lang} title={t(lang, 'omakaseAway')} question={t(lang, 'omakaseAwayQuestion')} action={t(lang, 'omakaseAway')}
          online={online} confirm={() => send('away', { yes: true })} close={close} />, document.body)}
    </section>
  );
}

const ANSWERED = { take: 'omakaseTookOver', more: 'omakaseLeftMore', away: 'omakasePutAway' } as const satisfies Record<Choice, Key>;

/** What a room's chat shows of the omakase project: the record for the stage, the request and the line of the decisions. */
export type OmakaseParts = {
  held: ReturnType<typeof useOmakaseRecord>;
  /** `waits`: the card still wants an answer. */
  request?: { card: ReactNode; waits: boolean };
  decisions?: ReactNode;
};

/** Lives as long as the room is open, so that an answered card stays as a line and a typed text is kept in every conversation. */
export function useOmakaseParts({ lang, project, room, source, calls, online, external, dev, home }: {
  lang: Language; project: string;
  /** null for an ordinary room, and once the owner has taken over. */
  room: OmakaseRoom | null;
  source: ReturnType<typeof createStore>['omakase']; calls: Pick<OmakaseCalls, 'post'>;
  online: boolean; external: boolean; dev: boolean; home: () => void;
}): OmakaseParts {
  // Read in every room: only the record tells one that was taken over from an ordinary one, which answers 404.
  const held = useOmakaseRecord(source, project, online);
  // The line that an answered card leaves stands until the room is opened anew.
  const [marked, mark] = useState(Boolean(room));
  if (room && !marked) mark(true);
  const [answered, setAnswered] = useState<{ answer: Choice; cycle: number; hours?: number } | null>(null);
  const [text, setText] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const { record } = held;
  if (!record) {
    // Without the record there is no card, and so no way to answer.
    return { held, request: room?.step === 'asking' && held.state === 'failed' ? {
      waits: false, card: (
        <section className="chat-card" aria-label={t(lang, 'omakaseRequest')}>
          <p className="error" role="alert">{t(lang, 'omakaseUnread')}</p>
          <div className="chat-actions"><button type="button" disabled={!online} onClick={held.retry}>{t(lang, 'retry')}</button></div>
        </section>
      ),
    } : undefined };
  }

  async function send<T extends Choice>(answer: T, body: OmakaseBodies[T]): Promise<Answer> {
    try {
      const data = await calls.post(omakaseAnswerPath(project, answer), body);
      if (mounted.current) {
        setAnswered({ answer, cycle: record!.cycle, ...('hours' in body ? { hours: body.hours } : {}) });
        if (answer === 'more') setText('');
        if (answer === 'away') home();
      }
      return { ok: true, data };
    } catch (failure) {
      return { ok: false, refusal: refusedText(lang, failure), status: failure instanceof HttpError ? failure.status : 0 };
    }
  }

  const waits = record.state === 'asking' && Boolean(record.ask) && answered?.cycle !== record.cycle;
  // Another device can have taken over.
  const done = answered ?? (marked && record.state === 'taken' && record.ask ? { answer: 'take' as const, hours: undefined } : null);
  return {
    held,
    request: waits ? {
      waits, card: <RequestCard key={record.cycle} lang={lang} name={record.product.name} ask={record.ask!} online={online && !dev} external={external}
        text={text} setText={setText} send={send} />,
    } : done ? {
      waits, card: <p className="chat-card omakase-request" role="status">
        {fill(t(lang, ANSWERED[done.answer]), { time: done.hours ? dayLabel(lang, done.hours) : '' })}</p>,
    } : undefined,
    decisions: room && record.decisions.length > 0 ? <DecisionsLine lang={lang} decisions={record.decisions} /> : undefined,
  };
}
