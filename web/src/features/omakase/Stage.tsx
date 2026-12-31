// The stage of an omakase project's discussion (WEB-69): one speaker in the light, one sentence large, the ideas below.
// Every text of it was written by a session or the owner and is drawn as plain text.
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toolName } from '../../api/accounts';
import {
  mergeOmakaseRecord, readOmakaseRecord, type OmakaseIdea, type OmakaseMessage, type OmakaseParticipant, type OmakaseRecord,
} from '../../api/omakase';
import { roomStream } from '../../api/transport';
import type { createStore } from '../../app/store';
import { DownIcon } from '../../chat/icons';
import { Chevron } from '../../components/Chevron';
import { fill, t, type Key, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';

type Source = ReturnType<typeof createStore>['omakase'];
/** `none`: the room has no record, or a server that keeps none. */
type Held = { record?: OmakaseRecord; state: 'reading' | 'ready' | 'failed' | 'none' };
const NOTHING: Held = { state: 'reading' };

/** The record of a room's omakase project, kept up by its events. Without a `project` nothing is read. */
export function useOmakaseRecord(source: Source, project: string | undefined, online: boolean) {
  const [held, setHeld] = useState<Held & { project?: string }>(NOTHING);
  const kept = useRef<{ project?: string; record?: OmakaseRecord }>({});
  const readAgain = useRef(() => {});

  useEffect(() => {
    if (!project) return;
    if (kept.current.project !== project) kept.current = { project };
    let live = true, reading = false, asked = false;
    const take = (state: Held['state'], record = kept.current.record) => {
      kept.current = { project, record };
      setHeld({ project, record, state });
    };
    async function read() {
      asked = true;
      if (reading || !online) return;
      reading = true;
      while (live && asked) {
        asked = false;
        const answer = await source.read(project!);
        if (!live) return;
        if (answer.ok) take('ready', answer.data);
        else take(answer.status === 404 ? 'none' : 'failed');
      }
      reading = false;
    }
    readAgain.current = () => void read();
    const stop = source.listen((stream, data) => {
      if (stream !== roomStream(project)) return;
      const changed = readOmakaseRecord(data);
      if (!changed) return;
      const { record } = kept.current;
      // What was asked before this event may answer without it.
      if (reading || !record) return void read();
      const merged = mergeOmakaseRecord(record, changed);
      take('ready', merged);
      // An event leaves out the text of an earlier message: one that this page missed is read.
      if (merged.messages.some(({ text }) => !text)) void read();
    });
    void read();
    return () => {
      live = false;
      stop();
    };
  }, [source, project, online]);

  const own: Held = held.project === project ? held : NOTHING;
  return { ...own, retry: () => readAgain.current() };
}

const ROUNDS = { ideas: 'stageIdeas', objections: 'stageObjections', revision: 'stageRevision', vote: 'stageVote' } as const satisfies Record<string, Key>;
/** The place after the last message, where the settled product stands. */
const END = 'end';

/** The name of a participant, and its model where another one is of the same tool. An external session is told a number alone. */
export function namesOf(lang: Language, participants: OmakaseParticipant[]) {
  return new Map(participants.map(({ id, number, tool, model }) => {
    const numbered = fill(t(lang, 'stageParticipant'), { n: number });
    if (!tool) return [id, { name: numbered, model: null, whole: numbered }];
    const twin = participants.some((other) => other.id !== id && other.tool === tool);
    const beside = twin ? model ?? numbered : null;
    return [id, { name: toolName(tool), model: beside, whole: [toolName(tool), beside].filter(Boolean).join(' ') }];
  }));
}

/** One seat for each place, with who sits there: the one that spoke, else the one that took the place last. */
function seatsOf(participants: OmakaseParticipant[], speaker: string | null) {
  const before = (one: OmakaseParticipant): OmakaseParticipant[] => {
    const earlier = participants.find(({ id }) => id === one.replaces && id !== one.id);
    return earlier && participants.indexOf(earlier) < participants.indexOf(one) ? [one, ...before(earlier)] : [one];
  };
  return participants.filter(({ id }) => !participants.some(({ replaces }) => replaces === id))
    .map((last) => before(last).find(({ id }) => id === speaker) ?? last);
}

/** The ideas on the table at a message: those of its discussion that were named by then. A second discussion begins anew. */
function ideasAt({ messages, ideas }: OmakaseRecord, at: number) {
  let from = 0;
  messages.slice(0, at + 1).forEach(({ round }, index) => { if (index && round === 'ideas' && messages[index - 1]!.round !== 'ideas') from = index; });
  const placeOf = (message: string) => messages.findIndex(({ id }) => id === message);
  return ideas.filter(({ message }) => { const place = placeOf(message); return place < 0 || (place >= from && place <= at); })
    .map((idea) => ({ ...idea, points: messages[at]?.points[idea.id] ?? 0,
      withdrawn: idea.withdrawn && placeOf(idea.withdrawn.message) >= from && placeOf(idea.withdrawn.message) <= at ? idea.withdrawn : null,
      rejected: idea.rejected && placeOf(idea.rejected.message) >= from && placeOf(idea.rejected.message) <= at ? idea.rejected : null }));
}

function Ideas({ lang, ideas, voted }: { lang: Language; ideas: OmakaseIdea[]; voted: boolean }) {
  const most = Math.max(1, ...ideas.filter(({ withdrawn, barred, rejected }) => !withdrawn && !barred && !rejected).map(({ points }) => points));
  return (
    <section className="stage-table" aria-label={t(lang, 'stageTable')}>
      <p className="stage-note">{t(lang, 'stageTable')}</p>
      <ul>
        {ideas.map(({ id, name, points, barred, withdrawn, rejected }) => {
          const out = Boolean(withdrawn) || barred || Boolean(rejected);
          return (
            <li key={id} data-out={out || undefined} data-first={(voted && !out && points === most) || undefined}>
              {out ? <s>{name}</s> : <span>{name}</span>}
              {out ? <span className="stage-why">{[withdrawn && t(lang, 'stageWithdrawn'), withdrawn ? withdrawn.reason : barred ? t(lang, 'stageBarred') : rejected && t(lang, rejected.reason === 'common' ? 'stageRejectedCommon' : 'stageRejectedLate')].filter(Boolean).join(' · ')}</span>
                : voted && <span className="stage-points">{fill(t(lang, 'stagePoints'), { n: points })}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Transcript({ lang, record, names, close }: {
  lang: Language; record: OmakaseRecord; names: ReturnType<typeof namesOf>; close: () => void;
}) {
  const ideaName = (id: string) => record.ideas.find((idea) => idea.id === id)?.name ?? id;
  return createPortal(
    <Sheet title={t(lang, 'stageDiscussion')} close={close} dismissable>
      <div className="stage-transcript">
        {record.messages.map(({ id, round, participant, line, text, objections }) => (
          <article key={id}>
            <p className="stage-note">{names.get(participant)?.whole} · {t(lang, ROUNDS[round])}</p>
            <strong>{line}</strong>
            {text && <p className="stage-text">{text}</p>}
            {objections.length > 0 && <ul>
              {objections.map((one, index) => <li key={index}><strong>{ideaName(one.idea)}</strong> {one.text}</li>)}
            </ul>}
          </article>
        ))}
      </div>
      <div className="chat-actions"><button type="button" onClick={close}>{t(lang, 'close')}</button></div>
    </Sheet>, document.body);
}

function StepButton({ lang, way, off, press }: { lang: Language; way: 'previous' | 'next'; off: boolean; press: () => void }) {
  return (
    <button type="button" className="exhibit-step" data-way={way} aria-disabled={off} onClick={() => { if (!off) press(); }}
      aria-label={t(lang, way === 'previous' ? 'stagePrevious' : 'stageNext')}><DownIcon /></button>
  );
}

function Scene({ lang, record, whole }: { lang: Language; record: OmakaseRecord; whole: boolean }) {
  const { messages, participants, orchestrator, product, advice } = record;
  // The place the owner stepped to. null: the newest, which is followed.
  const [stepped, step] = useState<string | null>(null);
  const [reading, read] = useState(false);
  const places = [...messages.map(({ id }) => id), ...(product.name ? [END] : [])];
  const newest = places.length - 1;
  const found = stepped === null ? -1 : places.indexOf(stepped);
  const at = found < 0 ? newest : found;
  const go = (to: number) => step(to >= newest ? null : places[to]!);
  const message: OmakaseMessage | undefined = messages[at];
  const ended = places[at] === END;
  const speaker = ended ? orchestrator : message?.participant ?? null;
  const names = namesOf(lang, participants);
  const said = Math.min(at, messages.length - 1);
  const ideas = ideasAt(record, said);
  // Below a conversation that went on, only what was said while the discussion ran.
  const heard = whole ? advice : advice.filter((one) => one.at <= (messages.at(-1)?.at ?? ''));

  return (
    <>
      <ul className="stage-seats" aria-label={t(lang, 'stageSeats')} data-lit={speaker ? true : undefined}>
        {seatsOf(participants, speaker).map(({ id }) => {
          const { name, model } = names.get(id)!;
          return (
            <li key={id} className="stage-seat" aria-current={id === speaker || undefined}>
              <i aria-hidden="true">{Array.from(name)[0]}</i>
              <span>{name}</span>
              {model && <small>{model}</small>}
            </li>
          );
        })}
      </ul>
      <p className="stage-round">{t(lang, ended ? 'stageDecided' : ROUNDS[message?.round ?? 'ideas'])}</p>
      {/* The region stays and its content changes, so that a new message is told once, with who wrote it. */}
      <div className="stage-said" aria-live="polite" aria-atomic="true">
        {ended ? (
          <div className="stage-line type-display" key={END}>
            <strong>{product.name}</strong>
            {product.purpose && <p className="stage-purpose">{product.purpose}</p>}
            {orchestrator && names.has(orchestrator) && (
              <p className="stage-note">{fill(t(lang, 'stageOrchestrator'), { name: names.get(orchestrator)!.whole })}</p>
            )}
          </div>
        ) : message ? (
          <p className="stage-line type-display" key={message.id}><span className="sr-only">{names.get(message.participant)?.whole}: </span>{message.line}</p>
        ) : <p className="stage-note">{t(lang, 'stageBefore')}</p>}
      </div>
      {newest > 0 && (
        <div className="stage-steps">
          <StepButton lang={lang} way="previous" off={at === 0} press={() => go(at - 1)} />
          <span className="stage-note tabular-nums">{at + 1} / {places.length}</span>
          <StepButton lang={lang} way="next" off={at === newest} press={() => go(at + 1)} />
          <button type="button" className="stage-newest" aria-disabled={at === newest} onClick={() => step(null)}>{t(lang, 'stageNewest')}</button>
        </div>
      )}
      {ideas.length > 0 && <Ideas lang={lang} ideas={ideas} voted={messages[said]?.round === 'vote'} />}
      {heard.map(({ id, text, readAt }) => (
        <article className="message owner-message" aria-label={t(lang, 'you')} key={id}>
          <p className="stage-text">{text}</p>
          {readAt && <div className="passed-mark">{t(lang, 'passedRead')}</div>}
        </article>
      ))}
      {messages.length > 0 && (
        <button type="button" className="stage-whole" aria-haspopup="dialog" onClick={() => read(true)}>
          {t(lang, 'stageWhole')}<Chevron direction="right" />
        </button>
      )}
      {reading && <Transcript lang={lang} record={record} names={names} close={() => read(false)} />}
    </>
  );
}

/**
 * The stage in the conversation of the discussion. `whole`: it stands in place of the messages. Otherwise it is a closed part above them,
 * which opens with a press.
 */
export function Stage({ lang, held, whole, opened }: {
  lang: Language; held: ReturnType<typeof useOmakaseRecord>; whole: boolean;
  /** The part above the messages was opened or closed. */
  opened: () => void;
}) {
  const [open, setOpen] = useState(false);
  const part = useId();
  const { record, state, retry } = held;
  if (whole) {
    return (
      <section className="omakase-stage" data-whole aria-label={t(lang, 'stageDiscussion')}>
        {record ? <Scene lang={lang} record={record} whole /> : state === 'reading' && <p className="stage-note" role="status">{t(lang, 'loading')}</p>}
        {state === 'failed' && (
          <div className="stage-failed">
            <p className="error" role="alert">{t(lang, 'stageError')}</p>
            <div className="chat-actions"><button type="button" onClick={retry}>{t(lang, 'retry')}</button></div>
          </div>
        )}
      </section>
    );
  }
  if (!record?.messages.length) return null;
  return (
    <section className="stage-part" aria-label={t(lang, 'stageDiscussion')}>
      <button type="button" className="stage-open" aria-expanded={open} aria-controls={open ? part : undefined}
        onClick={() => { setOpen(!open); opened(); }}>
        <span>{[t(lang, 'stageDiscussion'), record.product.name].filter(Boolean).join(' · ')}</span>
        <Chevron direction={open ? 'up' : 'down'} />
      </button>
      {open && <div className="omakase-stage" id={part}><Scene lang={lang} record={record} whole={false} /></div>}
    </section>
  );
}
