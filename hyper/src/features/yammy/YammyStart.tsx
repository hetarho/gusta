// The room header's Yammy button and the sheet that takes hours, scope and an optional text (HYPER-28).
import { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import type { YammySheet } from '../../app/store';
import { fill, t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { levelName } from '../setup/SettingCard';
import { hourChoices, textLimit, type YammyChoices, type YammySetup } from './message';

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

// Mounted while the sheet is open, so each opening starts from the project's saved choices.
function Form({ lang, info, error, reason, disabled, start, close }: {
  lang: Language; info: YammySetup; error: string | null; reason: string | null; disabled: boolean;
  start: (choices: YammyChoices) => void; close: () => void;
}) {
  const [hours, setHours] = useState(info.hours);
  const [level, setLevel] = useState(info.level);
  const [text, setText] = useState('');
  const limit = textLimit(info);
  return (
    <form onSubmit={(event) => { event.preventDefault(); if (!disabled) start({ hours, level, text }); }}>
      <Choices legend={t(lang, 'yammyHours')} options={hourChoices(info.hours)} value={hours} pick={setHours}
        name={(option) => fill(t(lang, 'yammyHoursChoice'), { hours: option })} />
      <Choices legend={t(lang, 'yammyScope')} options={info.levels} value={level} pick={setLevel}
        name={(option) => levelName(lang, option)} />
      <label>
        {t(lang, 'yammyFocus')}
        <textarea rows={3} maxLength={limit} placeholder={t(lang, 'yammyFocusPlaceholder')} value={text}
          onChange={({ target }) => setText(target.value.slice(0, limit))} />
      </label>
      {reason && <p role="status">{reason}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="chat-actions">
        <button type="button" onClick={close}>{t(lang, 'cancel')}</button>
        <button className="primary" disabled={disabled}>{t(lang, 'yammyStart')}</button>
      </div>
    </form>
  );
}

export function YammyStart({ lang, sheet, working, online, dev, sending, open, start, close }: {
  lang: Language; sheet: YammySheet | null; working: boolean; online: boolean; dev: boolean; sending: boolean;
  open: () => void; start: (choices: YammyChoices) => void; close: () => void;
}) {
  // A press on the dimmed button asks for its reason, not for the sheet.
  const [asked, setAsked] = useState(false);
  const reasonId = useId();
  const reason = dev ? t(lang, 'devBanner') : working ? t(lang, 'yammyBusy') : null;
  const title = t(lang, 'yammy');
  useEffect(() => { if (!reason) setAsked(false); }, [reason]);
  const error = sheet?.error ? typeof sheet.error === 'string' ? t(lang, sheet.error) : sheet.error.text : null;
  const closeButton = (action: () => void) => (
    <div className="chat-actions">
      <button type="button" onClick={action}>{t(lang, 'close')}</button>
    </div>
  );

  return (
    <>
      {/* aria-disabled, not disabled: a phone has no hover, so a press has to give the reason. */}
      {/* The heading's own buttons are square: this one is as wide as its word. */}
      <button type="button" className="w-auto shrink-0 px-2 text-small aria-disabled:opacity-45"
        aria-disabled={reason ? true : undefined} aria-describedby={reason ? reasonId : undefined}
        onClick={() => reason ? setAsked(true) : open()}>
        {title}
      </button>
      {reason && <span id={reasonId} hidden>{reason}</span>}
      {/* Outside the header, whose rules for its buttons and lines would restyle the sheet. */}
      {sheet ? createPortal(
        <Sheet title={title} close={close} dismissable>
          {sheet.info ? (
            <Form lang={lang} info={sheet.info} error={error} reason={reason}
              disabled={Boolean(reason) || !online || sending} start={start} close={close} />
          ) : (
            <>
              {error ? <p className="error" role="alert">{error}</p> : <p role="status">{t(lang, 'checkingTools')}</p>}
              {closeButton(close)}
            </>
          )}
        </Sheet>, document.body) : asked && reason && createPortal(
        <Sheet title={title} close={() => setAsked(false)} dismissable>
          <p>{reason}</p>
          {closeButton(() => setAsked(false))}
        </Sheet>, document.body)}
    </>
  );
}
