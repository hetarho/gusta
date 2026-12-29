// The room's Yammy line and the sheet that takes hours, scope and an optional text.
import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import type { YammySheet } from '../../app/store';
import { fill, t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { levelName } from '../setup/SettingCard';
import { MESSAGE_LENGTH } from '../setup/sheet';
import { hourChoices, type YammyChoices, type YammySetup } from './message';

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
        <button className="primary" disabled={disabled} aria-busy={starting || undefined}>{t(lang, starting ? 'yammyStarting' : 'yammyStart')}</button>
      </div>
    </form>
  );
}

export function YammyStart({ lang, sheet, working, held, online, dev, open, show, start, close }: {
  lang: Language; sheet: YammySheet | null;
  /** A run works in another conversation of the room. */
  working: boolean;
  /** Why the room is held (WEB-46). */
  held?: string; online: boolean; dev: boolean;
  open: () => void;
  /** Leads to the conversation of the run that works. */
  show: () => void; start: (choices: YammyChoices) => void; close: () => void;
}) {
  const reasonId = useId();
  const blocked = dev ? t(lang, 'devBanner') : held;
  // Why the button is dimmed. The way to a run at work never is.
  const reason = working ? undefined : blocked;
  const starting = Boolean(sheet?.starting);
  const error = sheet?.error ? typeof sheet.error === 'string' ? t(lang, sheet.error) : sheet.error.text : null;

  return (
    <>
      <div className="yammy-line">
        <button type="button" className="yammy-button" aria-disabled={reason ? true : undefined}
          aria-describedby={working ? undefined : reasonId} onClick={() => { if (working) show(); else if (!reason) open(); }}>
          {t(lang, working ? 'yammyOpen' : 'yammyAction')}
        </button>
        {/* What a run does is told in its sheet, and why a held room starts none on its card. */}
        {!working && <span id={reasonId} className="sr-only">{reason ?? t(lang, 'yammyDescription')}</span>}
      </div>
      {sheet && !sheet.hidden ? createPortal(
        <Sheet title={t(lang, 'yammy')} close={close} dismissable>
          <p className="type-secondary text-muted">{t(lang, 'yammyDescription')}</p>
          {sheet.info ? (
            // The run that is being started can be in the room's state before its answer: that is no reason against it.
            <Form lang={lang} info={sheet.info} choices={sheet.choices} error={error} starting={starting}
              reason={starting ? undefined : blocked ?? (working ? t(lang, 'yammyBusy') : undefined)}
              disabled={Boolean(blocked) || working || !online || starting} start={start} close={close} />
          ) : (
            <>
              {error ? <p className="error" role="alert">{error}</p> : <p role="status">{t(lang, 'checkingTools')}</p>}
              <div className="chat-actions">
                <button type="button" onClick={close}>{t(lang, 'close')}</button>
              </div>
            </>
          )}
        </Sheet>, document.body) : null}
    </>
  );
}
