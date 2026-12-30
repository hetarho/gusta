// The room's Yammy line and the sheet that lists the proposals of a working run or starts one (WEB-28).
import { useId, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { YammyNow } from '../../api/transport';
import type { YammySheet } from '../../app/store';
import { Chevron } from '../../components/Chevron';
import { fill, t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { levelName } from '../setup/SettingCard';
import { MESSAGE_LENGTH } from '../setup/sheet';
import { hourChoices, proposalStateText, timeLeft, type YammyChoices, type YammySetup } from './message';

// The whole line presses, not only the round mark.
const CHOICE = 'flex min-h-(--size-target) items-center gap-2 space-y-0';

// One minute timer shared by the band and the sheet while a run works.
const minuteListeners = new Set<() => void>();
let minuteTimer: ReturnType<typeof setInterval> | undefined;
let minuteTick = 0;
const noopSubscribe = () => () => {};

function subscribeMinute(listener: () => void) {
  minuteListeners.add(listener);
  if (!minuteTimer) {
    minuteTimer = setInterval(() => {
      minuteTick++;
      for (const notify of minuteListeners) notify();
    }, 60_000);
  }
  return () => {
    minuteListeners.delete(listener);
    if (minuteListeners.size === 0 && minuteTimer) {
      clearInterval(minuteTimer);
      minuteTimer = undefined;
    }
  };
}

/** Refreshes every minute while `active`, sharing one timer across the band and the sheet. */
export function useMinute(active: boolean) {
  useSyncExternalStore(active ? subscribeMinute : noopSubscribe, () => minuteTick);
  return Date.now();
}

function Choices<T extends string | number>({ legend, options, value, name, pick }: {
  legend: string; options: T[]; value: T; name: (option: T) => string; pick: (option: T) => void;
}) {
  const group = useId();
  return (
    <fieldset>
      <legend>{legend}</legend>
      <div className="flex flex-wrap gap-x-4">
        {options.map((option) => (
          <label key={option} className={CHOICE}>
            <input type="radio" className="min-h-0 shrink-0 accent-accent" name={group} value={option}
              checked={option === value} onChange={() => pick(option)} />
            <span>{name(option)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// Mounted while the sheet is open with a working run, refreshing the remaining time every minute.
function RunRows({ lang, run, titleOf, pick }: {
  lang: Language; run: Required<YammyNow>; titleOf: (conversation: string) => string | undefined; pick: (conversation: string) => void;
}) {
  const now = useMinute(true);
  const summary = [timeLeft(lang, run.deadline, now), t(lang, 'yammySequence')].filter(Boolean).join(' · ');
  return (
    <>
      <p className="type-secondary text-muted">{summary}</p>
      <ul className="yammy-runs">
        {run.proposals.map((proposal) => {
          const title = proposal.title?.trim() || titleOf(proposal.conversation)?.trim() || t(lang, 'yammyLooking');
          const state = t(lang, proposalStateText(proposal.state, run.step));
          return (
            <li key={proposal.conversation}>
              <button type="button" className="menu-row" onClick={() => pick(proposal.conversation)}>
                {proposal.state === 'working' && <span className="status-spinner" aria-hidden="true" />}
                <span className="menu-text">
                  <span className="yammy-run-focus">{`${proposal.number} · ${title}`}</span>
                  <span className="menu-reason">{state}</span>
                </span>
                <Chevron direction="right" />
              </button>
            </li>
          );
        })}
      </ul>
      {run.step === 'next' && (
        <p className="yammy-next type-secondary text-muted" role="status">
          <span className="status-spinner" aria-hidden="true" />
          <span>{t(lang, 'yammyNext')}</span>
        </p>
      )}
    </>
  );
}

// Mounted while the sheet is open, so each opening starts from the project's saved choices, or from those of a refused run.
function Form({ lang, info, choices, error, reason, starting, disabled, start, close }: {
  lang: Language; info: YammySetup; choices?: YammyChoices; error: string | null; reason?: string; starting: boolean; disabled: boolean;
  start: (choices: YammyChoices) => void; close: () => void;
}) {
  const [hours, setHours] = useState(choices?.hours ?? info.hours);
  const [level, setLevel] = useState(choices?.level ?? info.level);
  const [text, setText] = useState(choices?.text ?? '');
  return (
    <form onSubmit={(event) => { event.preventDefault(); if (!disabled) start({ hours, level, text }); }}>
      <Choices legend={t(lang, 'yammyHours')} options={hourChoices(info.hours)} value={hours} pick={setHours}
        name={(option) => fill(t(lang, 'yammyHoursChoice'), { hours: option })} />
      <Choices legend={t(lang, 'yammyScope')} options={info.levels} value={level} pick={setLevel}
        name={(option) => levelName(lang, option)} />
      <label>
        {t(lang, 'yammyFocus')}
        <textarea rows={3} maxLength={MESSAGE_LENGTH} placeholder={t(lang, 'yammyFocusPlaceholder')} value={text}
          onChange={({ target }) => setText(target.value.slice(0, MESSAGE_LENGTH))} />
      </label>
      {reason && !error && <p role="status">{reason}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="chat-actions">
        <button type="button" onClick={close}>{t(lang, 'cancel')}</button>
        <button className="primary" disabled={disabled} aria-busy={starting || undefined}>
          {t(lang, starting ? 'yammyStarting' : 'yammyStart')}
        </button>
      </div>
    </form>
  );
}

/** The Yammy button in the room's line above the input box (WEB-28). */
export function YammyStart({ lang, run, held, dev, open }: {
  lang: Language;
  /** The run that works in the room. */
  run?: Required<YammyNow>;
  /** Why the room is held (WEB-46). */
  held?: string; dev: boolean;
  open: () => void;
}) {
  const reasonId = useId();
  const working = Boolean(run);
  const blocked = dev ? t(lang, 'devBanner') : held;
  // Why the button is dimmed. The way to a run at work never is.
  const reason = working ? undefined : blocked;
  const label = run ? t(lang, run.step === 'next' ? 'yammyPreparingNext' : 'yammyWorking') : t(lang, 'yammyAction');

  return (
    <div className="yammy-line">
      <button type="button" className="yammy-button" aria-disabled={reason ? true : undefined}
        aria-describedby={working ? undefined : reasonId} onClick={() => { if (!reason) open(); }}>
        {working ? <>{label}<Chevron direction="right" /></> : label}
      </button>
      {/* What a run does is told in its sheet, and why a held room starts none on its card. */}
      {!working && <span id={reasonId} className="sr-only">{reason ?? t(lang, 'yammyDescription')}</span>}
    </div>
  );
}

/** The Yammy sheet: lists the working run's proposals or starts a new run (WEB-28). */
export function YammyDialog({ lang, sheet, run, titleOf, held, online, dev, stoppingAll, stopError, show, start, stopAll, close }: {
  lang: Language; sheet: YammySheet | null;
  /** The run that works in the room. */
  run?: Required<YammyNow>;
  /** Gives the title of a conversation from the room's place in the store. */
  titleOf: (conversation: string) => string | undefined;
  /** Why the room is held (WEB-46). */
  held?: string; online: boolean; dev: boolean;
  stoppingAll: boolean; stopError?: string;
  /** Leads to the conversation of a proposal. */
  show: (conversation: string) => void; start: (choices: YammyChoices) => void;
  stopAll: () => void; close: () => void;
}) {
  if (!sheet || sheet.hidden) return null;
  const blocked = dev ? t(lang, 'devBanner') : held;
  const starting = Boolean(sheet.starting);
  const showRun = Boolean(run && !starting);
  const error = sheet.error ? typeof sheet.error === 'string' ? t(lang, sheet.error) : sheet.error.text : null;

  return createPortal(
    <Sheet title={t(lang, 'yammy')} close={close} dismissable>
      {showRun && run ? (
        <>
          <RunRows lang={lang} run={run} titleOf={titleOf} pick={(conversation) => { close(); show(conversation); }} />
          {dev && <p className="type-secondary text-muted" role="status">{t(lang, 'devBanner')}</p>}
          {stopError && <p className="error" role="alert">{stopError}</p>}
          <div className="chat-actions">
            <button type="button" onClick={close}>{t(lang, 'close')}</button>
            <button type="button" disabled={dev || !online || stoppingAll} onClick={stopAll}>{t(lang, 'yammyStopAll')}</button>
          </div>
        </>
      ) : (
        <>
          <p className="type-secondary text-muted">{t(lang, 'yammyDescription')}</p>
          {dev ? (
            <>
              <p className="type-secondary text-muted" role="status">{blocked}</p>
              <div className="chat-actions">
                <button type="button" onClick={close}>{t(lang, 'close')}</button>
              </div>
            </>
          ) : sheet.info ? (
            <Form lang={lang} info={sheet.info} choices={sheet.choices} error={error} starting={starting}
              reason={starting ? undefined : blocked}
              disabled={Boolean(blocked) || !online || starting} start={start} close={close} />
          ) : (
            <>
              {error ? <p className="error" role="alert">{error}</p> : <p role="status">{t(lang, 'checkingTools')}</p>}
              <div className="chat-actions">
                <button type="button" onClick={close}>{t(lang, 'close')}</button>
              </div>
            </>
          )}
        </>
      )}
    </Sheet>, document.body);
}
