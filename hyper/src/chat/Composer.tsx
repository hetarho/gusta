import { t, type Language } from '../i18n/strings';

export function Composer({ lang, draft, disabled, error, edit, send, stop, stopDisabled }: {
  lang: Language; draft: string; disabled: boolean; error: boolean | string;
  edit: (text: string) => void; send: () => void; stop?: () => void; stopDisabled: boolean;
}) {
  return (
    <form className="composer" onSubmit={(event) => { event.preventDefault(); if (!disabled) send(); }}>
      {error && <p className="error" role="alert">{typeof error === 'string' ? error : t(lang, 'sendError')}</p>}
      <label htmlFor="draft">{t(lang, 'draft')}</label>
      <div>
        <textarea id="draft" rows={2} value={draft} onChange={(event) => edit(event.target.value)} />
        {stop ? <button className="primary" type="button" disabled={stopDisabled} onClick={stop}>{t(lang, 'stop')}</button>
          : <button className="primary" disabled={disabled || !draft.trim()}>{t(lang, 'send')}</button>}
      </div>
    </form>
  );
}
