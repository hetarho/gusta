// One setting: its name, what it does, its key and the control that changes it (WEB-44).
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import type { SettingRow as Row, SettingValue } from '../../api/settings';
import { fill, settingName, t, type Key, type Language } from '../../i18n/strings';
import { levelName } from '../setup/SettingCard';

/** What happens to the press on this row. `value` is what it shows until the server answers. */
export type Press =
  | { state: 'saving'; value: SettingValue | null }
  | { state: 'saved' }
  /** `reason` is the server's, or '' when it gave none. */
  | { state: 'refused'; reason: string };

const named: Record<string, Key> = { true: 'settingOn', false: 'settingOff', '?': 'settingUndecided' };
/** A stored interval, `off`, hours (6h) or days (3d), in words. */
function intervalName(lang: Language, value: string) {
  if (value === 'off') return t(lang, 'intervalOff');
  const [, count, unit] = /^(\d+)([hd])$/.exec(value) ?? [];
  if (!count) return value;
  const one = count === '1';
  return fill(t(lang, unit === 'h' ? (one ? 'intervalHour' : 'intervalHours') : one ? 'intervalDay' : 'intervalDays'), { count });
}

export function valueName(lang: Language, row: Row, value: SettingValue) {
  const shown = String(value);
  if (row.key === 'yammy-level') return levelName(lang, shown);
  if (row.key === 'yammy-interval') return intervalName(lang, shown);
  return Object.hasOwn(named, shown) ? t(lang, named[shown]) : shown;
}

export function SettingRow({ lang, row, project, online, press, save, openSetting }: {
  lang: Language; row: Row;
  /** The row is a project's, not of the settings for every project. */
  project: boolean;
  online: boolean;
  press?: Press;
  /** `value` null removes the own value. */
  save: (value: SettingValue | null, confirmed: boolean) => void;
  openSetting: (key: string) => void;
}) {
  const nameId = useId();
  const saving = press?.state === 'saving' ? press : undefined;
  const value = saving ? saving.value ?? row.inherited : row.value;
  const own = saving ? saving.value !== null : row.own;
  const disabled = !online || Boolean(saving);
  const name = settingName(lang, row.key) ?? row.key;
  // The change that waits for the owner's yes.
  const [asking, setAsking] = useState<{ value: SettingValue | null } | null>(null);
  // The field beside buttons holds only a value that none of them stands for.
  const fieldText = (shown: SettingValue) => row.field && row.values?.includes(String(shown)) ? '' : String(shown);
  const [draft, setDraft] = useState(() => fieldText(row.value));
  // A saved value fills the field. A refused one leaves it with the old value.
  useEffect(() => { setDraft(fieldText(row.value)); }, [row.value, press?.state === 'refused']);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (asking) cancel.current?.focus(); }, [asking]);

  function change(next: SettingValue | null) {
    if (row.confirm && String(next ?? row.inherited) !== row.quiet) setAsking({ value: next });
    else {
      setAsking(null);
      save(next, false);
    }
  }
  function drop() {
    setAsking(null);
    setDraft(fieldText(row.value));
  }

  const entry = (
    <form className="setting-field" onSubmit={(event) => {
      event.preventDefault();
      if (draft.trim() && draft.trim() !== String(value)) change(draft.trim());
    }}>
      <input type="text" aria-labelledby={nameId} value={saving ? fieldText(value) : draft} disabled={disabled}
        placeholder={row.field ? t(lang, 'settingOtherValue') : undefined}
        autoCapitalize="none" autoCorrect="off" spellCheck={false}
        onChange={({ target }) => { setDraft(target.value); setAsking(null); }} />
      <div className="chat-actions">
        <button type="submit" disabled={disabled || !draft.trim() || draft.trim() === String(value)}>{t(lang, 'save')}</button>
      </div>
    </form>
  );

  const editable = !row.lobbyOnly;
  return (
    <li className="setting-row" data-key={row.key}>
      <div className="setting-head">
        <strong id={nameId} className="type-heading-3">{name}</strong>
        <code>{row.key}</code>
      </div>
      {row.about && (
        <p className="setting-line">
          {row.about[lang].split('\n').map((line, index) => <Fragment key={index}>{index > 0 && <br />}{line}</Fragment>)}
        </p>
      )}
      {!editable ? (
        <p className="setting-value">{valueName(lang, row, value)}</p>
      ) : row.kind === 'choice' ? (
        <>
          <div className="chat-actions setting-choices" role="group" aria-labelledby={nameId}>
            {row.values?.map((option) => (
              <button type="button" key={option} aria-pressed={String(value) === option} disabled={disabled}
                aria-busy={(saving && String(value) === option) || undefined}
                onClick={() => {
                  if (String(value) === option) return;
                  // A typed value gives way to the pressed one.
                  if (row.field) setDraft(fieldText(row.value));
                  change(option);
                }}>
                {valueName(lang, row, option)}
              </button>
            ))}
          </div>
          {row.field && entry}
        </>
      ) : row.kind === 'switch' ? (
        <button type="button" role="switch" className="switch" aria-labelledby={nameId}
          aria-checked={String(value) === 'true'} disabled={disabled}
          onClick={() => change(String(value) !== 'true')}>
          <span className="switch-track" aria-hidden="true" />
          <span aria-hidden="true">{valueName(lang, row, value)}</span>
        </button>
      ) : row.kind === 'sheet' ? (
        <div className="setting-field">
          <p className="setting-value">{valueName(lang, row, value)}</p>
          <div className="chat-actions">
            <button type="button" aria-label={fill(t(lang, 'settingChangeNamed'), { name })} disabled={disabled}
              onClick={() => openSetting(row.key)}>{t(lang, 'settingChange')}</button>
          </div>
        </div>
      ) : entry}
      {row.lobbyOnly ? <p className="setting-note">{t(lang, 'settingLobbyOnly')}</p>
        : !own && <p className="setting-note">{t(lang, project ? 'settingInherited' : 'settingDefault')}</p>}
      {editable && own && (
        <div className="chat-actions">
          <button type="button" className="setting-back" disabled={disabled} onClick={() => change(null)}>
            {fill(t(lang, project ? 'settingUseEvery' : 'settingUseDefault'), { value: valueName(lang, row, row.inherited) })}
          </button>
        </div>
      )}
      {asking && (
        <div className="setting-confirm" role="group" aria-label={t(lang, 'settingConfirm')}>
          <p>{row.confirm}</p>
          <p>{name} → {valueName(lang, row, asking.value ?? row.inherited)}</p>
          <div className="chat-actions">
            <button ref={cancel} type="button" onClick={drop}>{t(lang, 'cancel')}</button>
            <button type="button" className="primary" disabled={disabled}
              onClick={() => { setAsking(null); save(asking.value, true); }}>{t(lang, 'settingYes')}</button>
          </div>
        </div>
      )}
      {press && (press.state === 'refused'
        ? <p className="error" role="alert">{press.reason || t(lang, 'actionFailed')}</p>
        : <p className="setting-status" role="status">{t(lang, press.state === 'saving' ? 'saving' : 'settingRowSaved')}</p>)}
    </li>
  );
}
