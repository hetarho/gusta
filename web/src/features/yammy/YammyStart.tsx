// The room's Yammy line and the sheet that lists working runs and starts another (WEB-28).
import { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import type { YammyNow } from '../../api/transport';
import type { YammySheet } from '../../app/store';
import { Chevron } from '../../components/Chevron';
import { fill, t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { levelName } from '../setup/SettingCard';
import { MESSAGE_LENGTH } from '../setup/sheet';
import { hourChoices, MAX_YAMMY_RUNS, stepText, timeLeft, type YammyChoices, type YammySetup } from './message';

// The whole line presses, not only the round mark.
const CHOICE = 'flex min-h-(--size-target) items-center gap-2 space-y-0';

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

// Mounted while the sheet is open with runs, refreshing the remaining time every minute.
function RunRows({ lang, runs, titleOf, pick }: {
  lang: Language; runs: YammyNow[]; titleOf: (conversation: string) => string | undefined; pick: (conversation: string) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return (
    <ul className="yammy-runs">
      {runs.map((run) => {
        const focus = run.focus?.trim() || titleOf(run.conversation)?.trim() || t(lang, 'yammyNoFocus');
        const step = stepText(run.step);
        const detail = [step && t(lang, step), timeLeft(lang, run.deadline, now)].filter(Boolean).join(' · ');
        return (
          <li key={run.conversation}>
            <button type="button" className="menu-row" onClick={() => pick(run.conversation)}>
              <span className="menu-text">
                <span className="yammy-run-focus">{focus}</span>
                {detail && <span className="menu-reason">{detail}</span>}
              </span>
              <Chevron direction="right" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// Mounted while the sheet is open, so each opening starts from the project's saved choices, or from those of a refused run.
function Form({ lang, info, choices, error, reason, starting, disabled, requireFocus, start, close }: {
  lang: Language; info: YammySetup; choices?: YammyChoices; error: string | null; reason?: string; starting: boolean; disabled: boolean;
  requireFocus: boolean; start: (choices: YammyChoices) => void; close: () => void;
}) {
  const [hours, setHours] = useState(choices?.hours ?? info.hours);
  const [level, setLevel] = useState(choices?.level ?? info.level);
  const [text, setText] = useState(choices?.text ?? '');
  const startDisabled = disabled || (requireFocus && !text.trim());
  return (
    <form onSubmit={(event) => { event.preventDefault(); if (!startDisabled) start({ hours, level, text }); }}>
      <Choices legend={t(lang, 'yammyHours')} options={hourChoices(info.hours)} value={hours} pick={setHours}
        name={(option) => fill(t(lang, 'yammyHoursChoice'), { hours: option })} />
      <Choices legend={t(lang, 'yammyScope')} options={info.levels} value={level} pick={setLevel}
        name={(option) => levelName(lang, option)} />
      <label>
        {t(lang, requireFocus ? 'yammyFocusRequired' : 'yammyFocus')}
        <textarea rows={3} maxLength={MESSAGE_LENGTH} placeholder={t(lang, 'yammyFocusPlaceholder')} value={text}
          onChange={({ target }) => setText(target.value.slice(0, MESSAGE_LENGTH))} />
      </label>
      {reason && !error && <p role="status">{reason}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="chat-actions">
        <button type="button" onClick={close}>{t(lang, 'cancel')}</button>
        <button className="primary" disabled={startDisabled} aria-busy={starting || undefined}>
          {t(lang, starting ? 'yammyStarting' : 'yammyStart')}
        </button>
      </div>
    </form>
  );
}

export function YammyStart({ lang, sheet, runs, titleOf, held, online, dev, open, show, start, close }: {
  lang: Language; sheet: YammySheet | null;
  /** The runs that work in the room. */
  runs: YammyNow[];
  /** Gives the title of a conversation from the room's place in the store. */
  titleOf: (conversation: string) => string | undefined;
  /** Why the room is held (WEB-46). */
  held?: string; online: boolean; dev: boolean;
  open: () => void;
  /** Leads to the conversation of a working run. */
  show: (conversation: string) => void; start: (choices: YammyChoices) => void; close: () => void;
}) {
  const reasonId = useId();
  const working = runs.length > 0;
  const blocked = dev ? t(lang, 'devBanner') : held;
  // Why the button is dimmed. The way to a run at work never is.
  const reason = working ? undefined : blocked;
  const starting = Boolean(sheet?.starting);
  // The run that is being started can appear in the room before the start answers: keep the form and rows steady until then.
  const [frozenRuns, setFrozenRuns] = useState(runs);
  if (!starting && frozenRuns !== runs) setFrozenRuns(runs);
  const shownRuns = starting ? frozenRuns : runs;
  const error = sheet?.error ? typeof sheet.error === 'string' ? t(lang, sheet.error) : sheet.error.text : null;

  return (
    <>
      <div className="yammy-line">
        <button type="button" className="yammy-button" aria-disabled={reason ? true : undefined}
          aria-describedby={working ? undefined : reasonId} onClick={() => { if (!reason) open(); }}>
          {working ? <>{fill(t(lang, 'yammyCount'), { n: runs.length })}<Chevron direction="right" /></> : t(lang, 'yammyAction')}
        </button>
        {/* What a run does is told in its sheet, and why a held room starts none on its card. */}
        {!working && <span id={reasonId} className="sr-only">{reason ?? t(lang, 'yammyDescription')}</span>}
      </div>
      {sheet && !sheet.hidden ? createPortal(
        <Sheet title={t(lang, 'yammy')} close={close} dismissable>
          {shownRuns.length === 0 ? (
            <p className="type-secondary text-muted">{t(lang, 'yammyDescription')}</p>
          ) : (
            <RunRows lang={lang} runs={shownRuns} titleOf={titleOf} pick={(conversation) => { close(); show(conversation); }} />
          )}
          {shownRuns.length >= MAX_YAMMY_RUNS ? (
            <>
              <p className="type-secondary text-muted" role="status">{blocked ?? t(lang, 'yammyBusy')}</p>
              <div className="chat-actions">
                <button type="button" onClick={close}>{t(lang, 'close')}</button>
              </div>
            </>
          ) : (
            <>
              {shownRuns.length > 0 && !dev && <h3 className="yammy-heading">{t(lang, 'yammyStartAnother')}</h3>}
              {dev ? (
                <>
                  <p className="type-secondary text-muted" role="status">{blocked}</p>
                  <div className="chat-actions">
                    <button type="button" onClick={close}>{t(lang, 'close')}</button>
                  </div>
                </>
              ) : sheet.info ? (
                <Form lang={lang} info={sheet.info} choices={sheet.choices} error={error} starting={starting}
                  requireFocus={shownRuns.length > 0}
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
        </Sheet>, document.body) : null}
    </>
  );
}
