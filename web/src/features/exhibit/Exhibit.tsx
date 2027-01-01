// A room's Sketch and Showcase views (WEB-53): one component with two kinds. It exhibits the one comparison that waits
// for a choice, one option at a time. Its picks lead to a conversation: the view chooses, starts and changes nothing.
import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import type {
  ExhibitFailure, ExhibitKind, ExhibitOption, ExhibitReads, Exhibits, ExhibitTopic, ExhibitView, PastExhibit, UnsavedSketch,
} from '../../api/exhibits';
import { DownIcon, OpenIcon } from '../../chat/icons';
import { safeLink } from '../../chat/Report';
import { Chevron } from '../../components/Chevron';
import { fill, t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { dayLabel } from '../notices/day';
import { SWIPE_DISTANCE, SWIPE_SPEED } from '../notices/NoticeCard';

export const EXHIBIT_VIEW = { refreshMs: 60_000, openingMs: 3_000, openingReads: 5 } as const;

/** What the picks lead to. Nothing is sent: the owner can change the words first. */
export type ExhibitPicks = {
  /** Words into the input box of that conversation, opened as a tab when it was closed. Without one, of the open conversation. */
  say: (text: string, conversation?: string) => void;
  /** A new conversation with a request in its input box. Absent where no work may start. */
  start?: (text: string) => void;
};

/** What the views of one room showed last, kept while the room is open and nowhere else. The two kinds share nothing. */
export type ExhibitMemory = Record<ExhibitKind, { topic?: string; options: ReadonlyMap<string, string> }>;
export const newExhibitMemory = (): ExhibitMemory => ({ sketch: { options: new Map() }, showcase: { options: new Map() } });

type Shown = { exhibits?: Exhibits; failure?: ExhibitFailure };

/** A sketch that the server has not opened yet: no reason why it could not, and no address on any option. */
const isOpening = (kind: ExhibitKind, { unserved, options }: ExhibitTopic) =>
  kind === 'sketch' && !unserved && options.length > 0 && !options.some(({ address }) => address);

/**
 * What was read of one room: on opening it, when `roomState` changes, and every `refreshMs` while a view is open
 * (`view`). While the Sketch view waits for a sketch that is opening, it also reads `openingReads` times in quick turns.
 */
export function useExhibits(reads: ExhibitReads, roomId: string, roomState: string | undefined, online: boolean, view?: ExhibitKind) {
  const open = view !== undefined;
  const [shown, setShown] = useState<Shown>({});
  // Reads are numbered: an older answer never replaces a newer one.
  const asked = useRef(0);
  const read = useCallback(() => {
    const request = ++asked.current;
    return reads.exhibits(roomId).then((answer) => {
      if (request !== asked.current) return;
      // A failed read keeps what was shown.
      setShown((before) => 'failure' in answer ? { ...before, failure: answer.failure } : { exhibits: answer.exhibits });
    });
  }, [reads, roomId]);
  useEffect(() => {
    if (!online) return;
    read();
    if (!open) return;
    const timer = setInterval(read, EXHIBIT_VIEW.refreshMs);
    return () => clearInterval(timer);
  }, [online, open, read, roomState]);
  const opening = online && view === 'sketch' && Boolean(shown.exhibits?.sketch.waiting.some((topic) => isOpening('sketch', topic)));
  useEffect(() => {
    if (!opening) return;
    let left: number = EXHIBIT_VIEW.openingReads;
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    // Each one waits for the answer before it: a slow read is not overtaken. A failed one counts.
    const next = () => {
      timer = setTimeout(() => void read().then(() => { if (!over && --left > 0) next(); }), EXHIBIT_VIEW.openingMs);
    };
    next();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [opening, read, roomState]);
  return shown;
}

const words = {
  sketch: {
    kind: 'sketch', empty: 'exhibitNoSketch', hint: 'exhibitNoSketchHint', start: 'exhibitStartSketch', request: 'requestSketch',
  },
  showcase: {
    kind: 'showcase', empty: 'exhibitNoShowcase', hint: 'exhibitNoShowcaseHint', start: 'exhibitStartShowcase',
    request: 'requestShowcase',
  },
} as const satisfies Record<ExhibitKind, Record<string, string>>;

const optionLabel = ({ name, title }: ExhibitOption) => (title ? `${name} · ${title}` : name);

function Points({ label, rows }: { label: string; rows: string[] }) {
  return rows.length > 0 && (
    <div className="exhibit-points">
      <span className="group-name">{label}</span>
      <ul>{rows.map((row) => <li key={row}>{row}</li>)}</ul>
    </div>
  );
}

/** The button to the neighbouring option. At an end it does nothing and stays focusable, so it keeps the focus. */
function Step({ lang, way, end, onPress }: { lang: Language; way: 'previous' | 'next'; end: boolean; onPress: () => void }) {
  return (
    <button type="button" className="exhibit-step" data-way={way} aria-disabled={end} onClick={onPress}
      aria-label={t(lang, way === 'previous' ? 'exhibitPrevious' : 'exhibitNext')}><DownIcon /></button>
  );
}

// Android Chrome gives the phone's Back key to the frame that has the focus, not to the client (WEB-66). A preview that
// loads another page has lost what was typed into it, so the focus comes back then, and also before the frame goes. It
// takes a focus of the client's own: a `blur` of the frame leaves the frame the focused one.
function takeFocusBack(frame: HTMLIFrameElement) {
  if (document.activeElement === frame) frame.closest<HTMLElement>('.exhibit')?.focus({ preventScroll: true });
}
const releaseOnLeave = (frame: HTMLIFrameElement | null) => () => { if (frame) takeFocusBack(frame); };
const loadedFrames = new WeakSet<HTMLIFrameElement>();
function releaseOnNewPage({ currentTarget }: SyntheticEvent<HTMLIFrameElement>) {
  if (loadedFrames.has(currentTarget)) takeFocusBack(currentTarget);
  loadedFrames.add(currentTarget);
}

function Topic({ lang, kind, topic, picks, seen, see, place, choose }: {
  lang: Language; kind: ExhibitKind; topic: ExhibitTopic; picks: ExhibitPicks;
  /** The name of the option that was shown last. One that is gone gives way to the first. */
  seen?: string; see: (option: string) => void;
  /** Where several topics wait: which one this is, and what opens the list of them. */
  place?: string; choose: () => void;
}) {
  const { options, single } = topic;
  const index = Math.max(0, options.findIndex(({ name }) => name === seen));
  const option = options[index];
  // What is shown is kept by its name, also before a press: options that come or go do not change the picture.
  useEffect(() => { if (option && option.name !== seen) see(option.name); }, [option?.name, seen]);
  const count = !single && option && `${index + 1} / ${options.length}`;
  const head = place ? (
    <h3 className="exhibit-switch">
      <button type="button" aria-haspopup="dialog" onClick={choose}>
        <span className="exhibit-place">{place}</span>
        <span className="exhibit-switch-title">{topic.title}</span>
        {count && <span className="exhibit-place">{fill(t(lang, 'exhibitOptionAt'), { at: count })}</span>}
        <Chevron direction="down" />
      </button>
    </h3>
  ) : option && (
    <div className="exhibit-head">
      <h3>{topic.title}</h3>
      {count && <span className="type-secondary text-muted">{count}</span>}
    </div>
  );
  if (!option) return <>{head}<p className="chat-card" role="status">{t(lang, 'exhibitNoOptions')}</p></>;
  const href = safeLink(option.address);
  // An address the room may not frame offers Open alone (WEB-53).
  const openOnly = Boolean(href) && !option.framed;
  const named = { kind: t(lang, words[kind].kind), title: topic.title, slug: topic.slug, option: optionLabel(option) };
  const move = (way: -1 | 1) => see(options[Math.max(0, Math.min(options.length - 1, index + way))]!.name);
  // What stands in place of the picture. The server's reason belongs to an option without an address.
  const absent = () => {
    if (topic.unserved && !option.address) return topic.unserved;
    if (isOpening(kind, topic)) return t(lang, 'exhibitOpening');
    // Without an address on any option nothing was ever served to open again.
    return t(lang, options.some((other) => other.address) ? 'exhibitNotServedAsk' : 'exhibitNotServed');
  };
  return (
    <>
      {head}
      {/* The frame is a page of its own, so the gesture is taken on the band around it (WEB-37). An address the room
          may not frame has no band: its words and Open stand alone. */}
      {!openOnly && <motion.div className="exhibit-band" data-option={option.name} onPanEnd={(event, { offset, velocity }) => {
        const to = offset.x < 0 ? -1 : 1;
        const sideways = Math.abs(offset.x) > Math.abs(offset.y);
        const far = offset.x * to >= SWIPE_DISTANCE || velocity.x * to >= SWIPE_SPEED;
        // A swipe to the left brings the next one.
        if (sideways && far && event.type !== 'pointercancel') move(to === -1 ? 1 : -1);
      }}>
        {href
          // Its own origin, never the room's: no top navigation, and a popup stays in the sandbox.
          ? <iframe key={href} ref={releaseOnLeave} onLoad={releaseOnNewPage} className="exhibit-frame" src={href}
            title={optionLabel(option)}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups" referrerPolicy="no-referrer" />
          : <p className="exhibit-frame exhibit-unserved wrap-anywhere">{absent()}</p>}
      </motion.div>}
      {!single && options.length > 1 && (
        <div className="exhibit-turn">
          <Step lang={lang} way="previous" end={index === 0} onPress={() => move(-1)} />
          <div className="exhibit-marks" role="group" aria-label={t(lang, 'exhibitOptions')}>
            {options.map((other, at) => (
              <button key={other.name} type="button" aria-pressed={at === index} aria-label={optionLabel(other)}
                onClick={() => see(other.name)} />
            ))}
          </div>
          <Step lang={lang} way="next" end={index === options.length - 1} onPress={() => move(1)} />
        </div>
      )}
      <div className="exhibit-words">
        <p>
          <strong>{optionLabel(option)}</strong>
          {option.recommended && <span className="exhibit-recommended">{t(lang, 'exhibitRecommended')}</span>}
          {/* A mark of its own, dashed for provisional: the topic still waits for the owner (WEB-53). */}
          {topic.pick === option.name && (
            <span className="exhibit-picked ml-2 rounded-full border border-dashed border-accent px-2 type-secondary">
              {t(lang, 'exhibitAgentPick')}
            </span>
          )}
        </p>
        {option.approach && <p className="type-secondary">{option.approach}</p>}
        <Points label={t(lang, 'exhibitStrengths')} rows={option.strengths} />
        <Points label={t(lang, 'exhibitWeaknesses')} rows={option.weaknesses} />
      </div>
      <div className="chat-actions exhibit-picks">
        {!openOnly && (
          <>
            {/* A branch's working screen is one option: there is nothing to choose between. */}
            {!single && (
              <button type="button" className="primary" onClick={() => picks.say(fill(t(lang, 'requestExhibitChoose'), named), topic.conversation)}>
                {t(lang, 'exhibitChoose')}
              </button>
            )}
            <button type="button" onClick={() => picks.say(fill(t(lang, 'requestExhibitChange'), named), topic.conversation)}>
              {t(lang, 'exhibitChange')}
            </button>
          </>
        )}
        {href && (
          <a className="open-link" href={href} target="_blank" rel="noopener noreferrer"
            aria-label={`${t(lang, 'exhibitOpen')}: ${optionLabel(option)}`}>{t(lang, 'exhibitOpen')}<OpenIcon /></a>
        )}
      </div>
    </>
  );
}

function PastWords({ lang, row }: { lang: Language; row: PastExhibit }) {
  return (
    <div className="view-words">
      <strong>{row.title}</strong>
      <p className="type-secondary text-muted">
        {[row.day, row.chosen ?? (row.dropped ? t(lang, 'exhibitDropped') : null)].filter(Boolean).join(' · ')}
      </p>
    </div>
  );
}

/** The past sketches. Showcase has no such line: a name without its pictures tells nothing (WEB-53). */
function Past({ lang, rows, start }: { lang: Language; rows: PastExhibit[]; start?: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!rows.length) return null;
  return (
    <section className="exhibit-past">
      <button type="button" className="exhibit-foot" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t(lang, 'exhibitPastSketches')} {rows.length}
        <Chevron direction={open ? 'up' : 'down'} />
      </button>
      {open && (
        <ul className="view-list chat-card">
          {rows.map((row) => (
            <li key={row.slug}>
              <div className="view-row">
                <PastWords lang={lang} row={row} />
                {/* A chosen wireframe that no working variants were made of yet. */}
                {start && row.chosen && row.showcase === false && (
                  <div className="chat-actions shrink-0">
                    <button type="button" onClick={() => start(fill(t(lang, 'requestShowcaseThis'),
                      { title: row.title, slug: row.slug, option: row.chosen! }))}>{t(lang, 'exhibitShowcaseThis')}</button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A sketch whose preview is open without a saved record: a notice, neither framed nor counted. */
function Unsaved({ lang, sketch, picks: { say, start } }: { lang: Language; sketch: UnsavedSketch; picks: ExhibitPicks }) {
  const { slug, address, conversation } = sketch;
  const href = safeLink(address);
  const request = fill(t(lang, 'requestSketchSave'), { slug });
  return (
    <section className="chat-card exhibit-unsaved mx-0 shrink-0 border-dashed border-accent" aria-label={slug}>
      <p><strong>{slug}</strong><span className="exhibit-recommended">{t(lang, 'exhibitPreviewOnly')}</span></p>
      <p className="type-secondary text-muted">{t(lang, 'exhibitUnsaved')}</p>
      <p className="font-mono type-code break-all">{address}</p>
      <div className="chat-actions">
        {href && (
          <a className="open-link" href={href} target="_blank" rel="noopener noreferrer"
            aria-label={`${t(lang, 'exhibitOpen')}: ${slug}`}>{t(lang, 'exhibitOpen')}<OpenIcon /></a>
        )}
        {/* Saving is work: where none may start, the notice offers Open alone (WEB-46). */}
        {start && (
          <button type="button" onClick={() => (conversation ? say(request, conversation) : start(request))}>
            {t(lang, 'exhibitToConversation')}
          </button>
        )}
      </div>
    </section>
  );
}

const topicDay = (lang: Language, day: string | null) => (day ? dayLabel(lang, `${day}T00:00`, new Date()) : '');

/** The topics that wait, each with its whole title. A press hangs one and closes the sheet. */
function TopicSheet({ lang, waiting, shown, hang, close }: {
  lang: Language; waiting: ExhibitTopic[]; shown?: string; hang: (slug: string) => void; close: () => void;
}) {
  return (
    <Sheet title={t(lang, 'exhibitTopics')} close={close} dismissable>
      <ul className="view-list exhibit-topics">
        {waiting.map(({ slug, title, day, options, pick }) => {
          const picked = options.find(({ name }) => name === pick);
          const about = [topicDay(lang, day), fill(t(lang, 'exhibitOptionCount'), { count: options.length }), slug === shown && t(lang, 'exhibitShown')];
          return (
            <li key={slug}>
              <button type="button" className="view-row" aria-current={slug === shown ? 'true' : undefined} onClick={() => hang(slug)}>
                <span className="view-words">
                  <strong className="block">{title}</strong>
                  <span className="block type-secondary text-muted">{about.filter(Boolean).join(' · ')}</span>
                  {picked && (
                    <span className="mt-1 inline-block rounded-xl border border-dashed border-accent px-2 type-secondary">
                      {fill(t(lang, 'exhibitPickNamed'), { option: optionLabel(picked) })}
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="chat-actions">
        <button type="button" onClick={close}>{t(lang, 'close')}</button>
      </div>
    </Sheet>
  );
}

/** How many topics of a view wait for a choice. */
export const waitingCount = (view?: ExhibitView) => view?.waiting.length ?? 0;

export function Exhibit({ lang, kind, first, view, failure, picks, memory }: {
  memory: ExhibitMemory;
  /** The topic that a link named. One that no longer waits is never replaced by another that does. */
  first?: string;
  lang: Language; kind: ExhibitKind; view?: ExhibitView & { unsaved?: UnsavedSketch[] }; failure?: ExhibitFailure; picks: ExhibitPicks;
}) {
  const [slug, setSlug] = useState(first ?? memory[kind].topic);
  const [seen, setSeen] = useState(memory[kind].options);
  const [choosing, setChoosing] = useState(false);
  const section = useRef<HTMLElement>(null);
  const waiting = view?.waiting ?? [];
  // The one that was shown last, or else the newest. One that was chosen meanwhile gives way to the newest again.
  const named = waiting.find((other) => other.slug === slug);
  const lost = Boolean(view) && first !== undefined && slug === first && !named;
  const settled = lost ? view!.past.find((row) => row.slug === first) : undefined;
  // A linked sketch that is not saved yet has its notice above: it is not gone.
  const unsaved = lost && !settled && Boolean(view!.unsaved?.some((sketch) => sketch.slug === first));
  const topic = named ?? (lost ? undefined : waiting[0]);
  // What hangs stays when a newer topic comes. A link without a waiting topic leaves what was shown before it.
  useEffect(() => {
    if (!topic) return;
    memory[kind].topic = topic.slug;
    setSlug(topic.slug);
  }, [topic?.slug]);
  const see = (of: string, option: string) => setSeen((before) => memory[kind].options = new Map(before).set(of, option));
  const hang = (to: string) => {
    setSlug(to);
    setChoosing(false);
  };
  // The button of a link's notice leaves with the notice: the focus goes on to the title.
  const fromNotice = useRef(false);
  useEffect(() => {
    if (!topic || !fromNotice.current) return;
    fromNotice.current = false;
    section.current?.querySelector<HTMLElement>('.exhibit-switch button')?.focus({ preventScroll: true });
  }, [topic?.slug]);
  const { start } = picks;
  return (
    <div className="chat-scroll exhibit outline-none" data-kind={kind} tabIndex={-1}>
      {failure && (
        <p className="chat-card error" role="alert">
          {failure.timeout ? t(lang, 'exhibitTimeout') : failure.detail || t(lang, 'exhibitError')}
        </p>
      )}
      {!view && !failure && <p className="chat-card" role="status">{t(lang, 'loading')}</p>}
      {kind === 'sketch' && view?.unsaved?.map((sketch) => <Unsaved key={sketch.slug} lang={lang} sketch={sketch} picks={picks} />)}
      {lost && !unsaved && (
        <section className="chat-card mx-0 shrink-0" role="status">
          <p>{fill(t(lang, settled ? 'exhibitLinkPast' : 'exhibitLinkGone'), { kind: t(lang, words[kind].kind) })}</p>
          {settled && <PastWords lang={lang} row={settled} />}
        </section>
      )}
      {lost && waiting.length > 0 && (
        <button type="button" className="exhibit-several" aria-haspopup={waiting.length > 1 ? 'dialog' : undefined} onClick={() => {
          fromNotice.current = true;
          if (waiting.length > 1) setChoosing(true);
          else hang(waiting[0]!.slug);
        }}>
          {waiting.length === 1 ? t(lang, 'exhibitOneWaits') : fill(t(lang, 'exhibitSeveral'), { count: waiting.length })}
          <Chevron direction="right" />
        </button>
      )}
      {topic && (
        <section ref={section} className="exhibit-topic" aria-label={topic.title}>
          <Topic lang={lang} kind={kind} topic={topic} picks={picks} seen={seen.get(topic.slug)} see={(option) => see(topic.slug, option)}
            choose={() => setChoosing(true)}
            place={waiting.length > 1 ? [fill(t(lang, 'exhibitPlace'), { at: waiting.indexOf(topic) + 1, count: waiting.length }),
              topicDay(lang, topic.day)].filter(Boolean).join(' · ') : undefined} />
        </section>
      )}
      {choosing && waiting.length > 0 && createPortal(
        <TopicSheet lang={lang} waiting={waiting} shown={topic?.slug} hang={hang} close={() => setChoosing(false)} />, document.body)}
      {view && !waiting.length && !(kind === 'sketch' && view.unsaved?.length) && (
        <section className="empty-talk exhibit-empty">
          <div className="exhibit-frame" aria-hidden="true" />
          <p className="empty-line">{t(lang, words[kind].empty)}</p>
          <p>{t(lang, words[kind].hint)}</p>
          {start && (
            <button type="button" className="primary" onClick={() => start(t(lang, words[kind].request))}>
              {t(lang, words[kind].start)}
            </button>
          )}
        </section>
      )}
      {view && kind === 'sketch' && <Past lang={lang} rows={view.past} start={start} />}
    </div>
  );
}
