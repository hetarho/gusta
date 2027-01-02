// The request to the owner at the end of an omakase project's work, and what its orchestrator decided (WEB-70).
// Every text of the record was written by a session and is drawn as plain text.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Answer } from '../../api/accounts';
import {
  OMAKASE_DEFAULT_HOURS, OMAKASE_HOURS, OMAKASE_TEXT_LENGTH, omakaseAnswerPath, readOmakaseRecord, readOmakaseRefusal, type OmakaseRecord,
  omakasePicturePath, type OmakaseLook, type OmakaseAsk, type OmakaseBodies, type OmakaseDecision, type OmakaseRoom,
} from '../../api/omakase';
import { HttpError } from '../../api/transport';
import type { createStore } from '../../app/store';
import { Chevron } from '../../components/Chevron';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { Sheet } from '../accounts/Sheet';
import { ConfirmSheet } from '../domain/ConfirmSheet';
import { dayTimeLabel } from '../notices/day';
import { Handover, ReportLine, RequestFacts } from './Handover';
import { reasonOf } from './OmakaseLine';
import { dayLabel, Period, refusalText, OthersAtWork, useOthersAtWork, type OmakaseCalls } from './OmakaseStart';
import { ApprovedProposal, Proposal, ProposalActions, type ProposalChoice } from './Proposal';
import { namesOf, useOmakaseRecord } from './Stage';

type Choice = 'take' | 'more' | 'away';

/** The words of a refused answer: the client's where they name a next step, else the server's own. */
function refusedText(lang: Language, error: unknown) {
  if (!(error instanceof HttpError)) return t(lang, 'omakaseAnswerLost');
  const refused = readOmakaseRefusal(error.data);
  if (refused && ['agents', 'domain'].includes(refused.reason)) return refusalText(lang, refused);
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

function Picture({ lang, src, label }: { lang: Language; src: string; label: string }) {
  const [failed, setFailed] = useState(false);
  return <figure className="space-y-1 py-2">
    <figcaption className="type-secondary font-semibold">{label}</figcaption>
    {failed ? <p className="text-muted">{t(lang, 'lookPictureFailed')}</p>
      : <img className="mx-auto max-w-full" loading="lazy" alt={label} src={src} onError={() => setFailed(true)} />}
  </figure>;
}

function LookLine({ lang, project, record, look }: {
  lang: Language; project: string; record: OmakaseRecord; look: OmakaseLook;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const title = record.features.find(({ id }) => id === look.feature)?.title || look.feature;
  const changes = look.changes.map(({ decision, reason }) => {
    const item = record.decisions.find(({ id }) => id === decision);
    return { line: item ? `${item.about} · ${item.choice}` : reason, reason: item ? reason : '' };
  });
  const first = changes[0]?.line ?? t(lang, look.state === 'open' ? 'lookOpen' : look.state === 'skipped' ? 'lookSkipped' : 'lookUnchanged');
  const unseen = !look.seen && t(lang, 'handoverUnseen');
  return <>
    <button type="button" className="omakase-decided mx-2 min-h-(--size-touch) min-w-0" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <span className="truncate">{title} · {unseen && `${unseen} `}{first}</span>
      {changes.length > 1 && <span className="shrink-0">{fill(t(lang, 'lookMore'), { n: changes.length - 1 })}</span>}
      <Chevron direction="right" />
    </button>
    {open && createPortal(
      <Sheet title={title} close={close} dismissable>
        {unseen && <p>{unseen}</p>}
        {!changes.length ? <p>{first}</p> : <ol className="omakase-decisions">
          {changes.map(({ line, reason }, index) => <li key={index}>
            <strong className="whitespace-pre-line">{line}</strong>
            {reason && <p className="type-secondary text-muted">{fill(t(lang, 'omakaseDecisionWhy'), { reason })}</p>}
          </li>)}
        </ol>}
        {look.pictures.map(({ width }, index) => <Picture key={index} lang={lang}
          src={omakasePicturePath(project, look.id, index)} label={`${title} · ${width}px`} />)}
        <div className="chat-actions"><button type="button" onClick={close}>{t(lang, 'close')}</button></div>
      </Sheet>, document.body)}
  </>;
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

function MoreSheet({ lang, online, text, setText, send, close, calls }: {
  lang: Language; online: boolean; text: string; setText: (text: string) => void;
  send: (body: OmakaseBodies['more']) => Promise<Answer>; close: () => void; calls: OmakaseCalls;
}) {
  const atWork = useOthersAtWork(calls, online, true);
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
        <OthersAtWork lang={lang} count={atWork} />
        {error !== null && <p className="error" role="alert">{error}</p>}
        <div className="chat-actions">
          <button type="button" disabled={busy} onClick={close}>{t(lang, 'cancel')}</button>
          <PendingButton lang={lang} pending={busy} className="primary" disabled={blocked}>{t(lang, 'omakaseStart')}</PendingButton>
        </div>
      </form>
    </Sheet>
  );
}

function RequestCard({ lang, name, ask, speaker, page, step, online, external, text, setText, send, calls }: {
  speaker: string; page: number; step: (page: number) => void; calls: OmakaseCalls;
  lang: Language; name: string; ask: OmakaseAsk; online: boolean; external: boolean; text: string; setText: (text: string) => void;
  send: <T extends Choice>(answer: T, body: OmakaseBodies[T]) => Promise<Answer>;
}) {
  const [open, setOpen] = useState<'more' | 'away' | null>(null);
  const [taking, setTaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pressed = useRef(false);
  const presentation = name && ask.report ? { lang, ask, name, report: ask.report } : null;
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
    <>
      {presentation && <Handover {...presentation} speaker={speaker} page={page} step={step} />}
      <section className="chat-card omakase-request" aria-label={t(lang, 'omakaseRequest')}>
        {presentation ? <ReportLine {...presentation} /> : <RequestFacts lang={lang} name={name} ask={ask} />}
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
          ? <MoreSheet calls={calls} lang={lang} online={online} text={text} setText={setText} send={(body) => send('more', body)} close={close} />
          : <ConfirmSheet lang={lang} title={t(lang, 'omakaseAway')} question={t(lang, 'omakaseAwayQuestion')} action={t(lang, 'omakaseAway')}
            online={online} confirm={() => send('away', { yes: true })} close={close} />, document.body)}
      </section>
    </>
  );
}

const ANSWERED = { take: 'omakaseTookOver', more: 'omakaseLeftMore', away: 'omakasePutAway' } as const satisfies Record<Choice, Key>;

/** What a room's chat shows of the omakase project: the record for the stage, the request and the line of the decisions. */
export type OmakaseParts = {
  held: ReturnType<typeof useOmakaseRecord>;
  /** `waits`: the card still wants an answer. */
  request?: { card: ReactNode; waits: boolean; page?: number; proposal?: { version: number; actions: ReactNode } };
  decisions?: ReactNode;
};

/** Lives as long as the room is open, so that an answered card stays as a line and a typed text is kept in every conversation. */
export function useOmakaseParts({ lang, project, room, source, calls, online, external, dev, home }: {
  lang: Language; project: string;
  /** null for an ordinary room, and once the owner has taken over. */
  room: OmakaseRoom | null;
  source: ReturnType<typeof createStore>['omakase']; calls: OmakaseCalls;
  online: boolean; external: boolean; dev: boolean; home: () => void;
}): OmakaseParts {
  // Read in every room: only the record tells one that was taken over from an ordinary one, which answers 404.
  const held = useOmakaseRecord(source, project, online);
  // The line that an answered card leaves stands until the room is opened anew.
  const [marked, mark] = useState(Boolean(room));
  if (room && !marked) mark(true);
  const [answered, setAnswered] = useState<{ answer: Choice; cycle: number; hours?: number } | null>(null);
  const [place, setPlace] = useState<{ cycle: number; page: number } | null>(null);
  const [text, setText] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // A POST (including a stale approval) can arrive before the corresponding room event.
  // Use it only until the subscribed record advances.
  const [reply, setReply] = useState<{ before: OmakaseRecord; current: OmakaseRecord }>();
  const record = reply && reply.before === held.record ? reply.current : held.record;
  if (!record) {
    // Without the record there is no card, and so no way to answer.
    return { held, request: (room?.step === 'asking' || room?.step === 'proposing') && held.state === 'failed' ? {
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

  const latest = record.proposals.at(-1);
  if (record.state === 'proposing' && latest) {
    const onlineHere = online && !dev;
    const remember = (data: unknown) => {
      const current = readOmakaseRecord(data);
      if (current && mounted.current) setReply({ before: held.record!, current });
      else if (mounted.current) held.retry();
    };
    async function answer<T extends ProposalChoice>(choice: T, body: OmakaseBodies[T]): Promise<Answer> {
      try {
        const data = await calls.post(omakaseAnswerPath(project, choice), body);
        if (choice === 'away') {
          if (mounted.current) home();
        } else remember(data);
        return { ok: true, data };
      } catch (failure) {
        if (failure instanceof HttpError && readOmakaseRefusal(failure.data)?.reason === 'changed') {
          remember((failure.data as { record?: unknown }).record);
        }
        return { ok: false, refusal: refusedText(lang, failure), status: failure instanceof HttpError ? failure.status : 0 };
      }
    }
    return { held, request: {
      waits: true,
      card: <Proposal calls={calls} project={project} external={external} lang={lang} online={onlineHere} proposal={latest} record={record} send={answer} />,
      proposal: { version: latest.version, actions: <ProposalActions tried={latest.questions.length > 0} calls={calls} lang={lang} external={external} online={onlineHere}
        version={latest.version} answering={record.answering} hours={record.hours} send={answer} /> },
    } };
  }

  const approved = latest?.approvedAt && latest.cycle === record.cycle && room &&
    ['building', 'checking', 'publishing', 'resting'].includes(record.state) ? latest : undefined;
  const page = place?.cycle === record.cycle ? place.page : 0;
  const speaker = record.orchestrator && namesOf(lang, record.participants).get(record.orchestrator)?.whole;
  const waits = record.state === 'asking' && Boolean(record.ask) && answered?.cycle !== record.cycle;
  // Another device can have taken over.
  const done = answered ?? (marked && record.state === 'taken' && record.ask ? { answer: 'take' as const, hours: undefined } : null);
  return {
    held,
    request: waits ? {
      waits, page: record.product.name && record.ask?.report ? page : undefined,
      card: <RequestCard calls={calls} key={record.cycle} lang={lang} name={record.product.name} ask={record.ask!} online={online && !dev} external={external}
        speaker={speaker || t(lang, 'handoverSpeaker')} page={page}
        step={(page) => setPlace({ cycle: record.cycle, page })} text={text} setText={setText} send={send} />,
    } : approved ? { waits: false, card: <div className="flex min-w-0 flex-col">
      <ApprovedProposal lang={lang} proposal={approved} />
      {record.looks.map((look) => <LookLine key={look.id} lang={lang} project={project} record={record} look={look} />)}
    </div> } : done ? {
      waits, card: <p className="chat-card omakase-request" role="status">
        {fill(t(lang, ANSWERED[done.answer]), { time: done.hours ? dayLabel(lang, done.hours) : '' })}</p>,
    } : undefined,
    decisions: room && record.decisions.length > 0 ? <DecisionsLine lang={lang} decisions={record.decisions} /> : undefined,
  };
}
