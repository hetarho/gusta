import { useEffect, useRef } from 'react';
import { toolName } from '../../api/accounts';
import { fill, t, usageLabel, type Language } from '../../i18n/strings';
import { SignInState } from '../accounts/SignInState';
import { levelName } from './SettingCard';
import { canSave, POLICY_LENGTH, type Sheet, type SetupInfo } from './sheet';

const sources = {
  default: 'sourceDefault', list: 'sourceList', route: 'sourceRoute', stale: 'sourceStale',
} as const;

// How the CLI reads the saved text, not the one being edited.
function Interpretation({ lang, policy }: { lang: Language; policy: SetupInfo['policy'] }) {
  const { tools, switchAt, source, warning } = policy;
  return (
    <div className="interpretation">
      <strong>{t(lang, 'interpretation')}</strong>
      <p>{t(lang, 'toolOrder')}: {tools.map(toolName).join(' → ') || t(lang, 'none')}</p>
      <p>{switchAt === null ? t(lang, 'noSwitch') : fill(t(lang, 'switchAt'), { n: switchAt })}</p>
      <p>{t(lang, 'policySource')}: {Object.hasOwn(sources, source) ? t(lang, sources[source as keyof typeof sources]) : source}</p>
      {warning && <p className="error">{warning}</p>}
    </div>
  );
}

export function SettingSheet({ lang, sheet, edit, save, close }: {
  lang: Language; sheet: Sheet;
  edit: (patch: Partial<Pick<Sheet, 'policy' | 'level' | 'global' | 'models'>>) => void;
  save: () => void; close: () => void;
}) {
  const { info, suggestion, phase } = sheet;
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => { dialog.current?.focus(); }, []);
  const title = t(lang, suggestion.key === 'yammy-level' ? 'sheetYammy' : 'sheetAgents');
  const error = sheet.error && (typeof sheet.error === 'string' ? t(lang, sheet.error) : sheet.error.text);
  const busy = phase !== 'editing';
  const mark = (level: string) => suggestion.key === 'yammy-level' && level === suggestion.value ? t(lang, 'suggested')
    : level === info?.yammyLevel ? t(lang, 'current') : '';
  return (
    <div className="sheet-backdrop" onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={dialog} className="sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        onKeyDown={(event) => { if (event.key === 'Escape') close(); }}>
        <h2>{title}</h2>
        {phase === 'saved' ? (
          <>
            <p role="status">{t(lang, 'settingSaved')}</p>
            {info && <Interpretation lang={lang} policy={info.policy} />}
            {error && <p className="error" role="alert">{error}</p>}
            <div className="chat-actions">
              <button type="button" className="primary" onClick={close}>{t(lang, 'done')}</button>
            </div>
          </>
        ) : (
          <form onSubmit={(event) => { event.preventDefault(); save(); }}>
            <label>
              {t(lang, 'policy')}
              <textarea rows={3} maxLength={POLICY_LENGTH} disabled={!info || busy} value={sheet.policy}
                onChange={({ target }) => edit({ policy: target.value.replace(/\s*[\r\n]+\s*/g, ' ').slice(0, POLICY_LENGTH) })} />
            </label>
            {info && (
              <>
                <Interpretation lang={lang} policy={info.policy} />
                <ul className="setup-tools">
                  {info.tools.map(({ tool, available, usage, usageReason, models = [], model = null }) => {
                    const figure = usageLabel(lang, { percent: usage?.percent ?? null, at: usage?.at, reason: usageReason });
                    const unavailable = !available ? 'modelNeedsSignIn' : models.length ? undefined : 'noModels';
                    const chosen = Object.hasOwn(sheet.models, tool) ? sheet.models[tool] : model;
                    return (
                      <li key={tool}>
                        <strong>{toolName(tool)}</strong>{' '}
                        <small><SignInState lang={lang} state={available ? 'in' : 'out'}
                          text={available ? undefined : t(lang, 'checkSignIn')} />{figure && ` · ${figure}`}</small>
                        <select aria-label={fill(t(lang, 'modelFor'), { tool: toolName(tool) })}
                          disabled={!!unavailable || busy} value={chosen ?? ''}
                          onChange={({ target }) => edit({ models: { ...sheet.models, [tool]: target.value || null } })}>
                          <option value="">{t(lang, 'automaticModel')}</option>
                          {models.map((name) => <option key={name} value={name}>{name}</option>)}
                        </select>
                        {unavailable && <small>{t(lang, unavailable)}</small>}
                      </li>
                    );
                  })}
                </ul>
                <fieldset>
                  <legend>{t(lang, 'yammyScope')}</legend>
                  <div className="chat-actions">
                    {info.levels.map((level) => (
                      <button type="button" key={level} aria-pressed={sheet.level === level} disabled={busy}
                        onClick={() => edit({ level })}>
                        {levelName(lang, level)}{mark(level) && <small> {mark(level)}</small>}
                      </button>
                    ))}
                  </div>
                </fieldset>
                {sheet.lobby ? <p>{t(lang, 'saveScope')}: {t(lang, 'allProjects')}</p> : (
                  <fieldset>
                    <legend>{t(lang, 'saveScope')}</legend>
                    <div className="chat-actions">
                      {([false, true] as const).map((global) => (
                        <button type="button" key={String(global)} aria-pressed={sheet.global === global} disabled={busy}
                          onClick={() => edit({ global })}>
                          {t(lang, global ? 'allProjects' : 'thisProject')}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                )}
              </>
            )}
            <p className="setup-request">{t(lang, 'requestToRun')}: {suggestion.request}</p>
            {(phase === 'loading' || phase === 'saving') && (
              <p role="status">{t(lang, phase === 'loading' ? 'checkingTools' : 'saving')}</p>
            )}
            {error && <p className="error" role="alert">{error}</p>}
            <div className="chat-actions">
              <button type="button" onClick={close}>{t(lang, 'cancel')}</button>
              <button className="primary" disabled={!canSave(sheet)}>{t(lang, 'save')}</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
