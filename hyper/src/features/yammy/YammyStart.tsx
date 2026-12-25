// The room's Yammy line and the sheet that takes hours, scope and an optional text.
import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import type { YammySheet } from '../../app/store';
import { fill, t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import { Toast } from '../../chat/Toast';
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

// Mounted while the sheet is open, so each opening starts from the project's saved choices, or from those of a refused run.
function Form({ lang, info, choices, error, reason, disabled, start, close }: {
  lang: Language; info: YammySetup; choices?: YammyChoices; error: string | null; reason?: string; disabled: boolean;
  start: (choices: YammyChoices) => void; close: () => void;
}) {
  const [hours, setHours] = useState(choices?.hours ?? info.hours);
  const [level, setLevel] = useState(choices?.level ?? info.level);
  const [text, setText] = useState(choices?.text ?? '');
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

/** Why no run can start now, on the button above the input box and in the room's menu. */
export const yammyReason = (lang: Language, dev: boolean, working: boolean, held?: string) =>
  dev ? t(lang, 'devBanner') : held ?? (working ? t(lang, 'yammyBusy') : undefined);

export function YammyStart({ lang, sheet, working, held, online, dev, sending, open, start, close }: {
  lang: Language; sheet: YammySheet | null; working: boolean;
  /** Why the room is held (HYPER-46). */
  held?: string; online: boolean; dev: boolean; sending: boolean;
  open: () => void; start: (choices: YammyChoices) => void; close: () => void;
}) {
  const reasonId = useId();
  const reason = yammyReason(lang, dev, working, held);
  // A press during other work tells the reason as a passing notice, and another press tells it again.
  const busy = reason !== undefined && !dev && !held;
  const [told, tell] = useState(0);
  const title = t(lang, 'yammy');
  const error = sheet?.error ? typeof sheet.error === 'string' ? t(lang, sheet.error) : sheet.error.text : null;
  const closeButton = (action: () => void) => (
    <div className="chat-actions">
      <button type="button" onClick={action}>{t(lang, 'close')}</button>
    </div>
  );

  return (
    <>
      <div className="yammy-line">
        <button type="button" className="yammy-button" aria-disabled={reason ? true : undefined}
          aria-describedby={reasonId} onClick={() => { if (!reason) open(); else if (busy) tell(told + 1); }}>
          {t(lang, 'yammyAction')}
        </button>
        {/* What a run does is told in its sheet, and why a held room starts none on its card. */}
        <span id={reasonId} className="sr-only">{reason ?? t(lang, 'yammyDescription')}</span>
      </div>
      {busy && told > 0 && <Toast key={told} lang={lang} passing>{reason}</Toast>}
      {sheet ? createPortal(
        <Sheet title={title} close={close} dismissable>
          <p className="type-secondary text-muted">{t(lang, 'yammyDescription')}</p>
          {sheet.info ? (
            <Form lang={lang} info={sheet.info} choices={sheet.choices} error={error} reason={reason}
              disabled={Boolean(reason) || !online || sending} start={start} close={close} />
          ) : (
            <>
              {error ? <p className="error" role="alert">{error}</p> : <p role="status">{t(lang, 'checkingTools')}</p>}
              {closeButton(close)}
            </>
          )}
        </Sheet>, document.body) : null}
    </>
  );
}
