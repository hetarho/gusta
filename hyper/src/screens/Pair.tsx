import { useState } from 'react';
import type { PairResult } from '../api/transport';
import { t, type Language } from '../i18n/strings';

export function Pair({ lang, error, busy, onPair }: {
  lang: Language; error: PairResult | null; busy: boolean; onPair: (code: string) => void;
}) {
  const [code, setCode] = useState('');
  const tries = error?.triesLeft ?? error?.remaining;
  return (
    <section className="pair-panel">
      <div className="photo photo-entry" aria-hidden="true" />
      <h1>{t(lang, 'pair')}</h1>
      <p id="pair-help">{t(lang, 'pairHint')}</p>
      <form onSubmit={(event) => { event.preventDefault(); onPair(code.trim()); }}>
        <label htmlFor="code">{t(lang, 'code')}</label>
        <input id="code" inputMode="numeric" autoComplete="one-time-code" required
          aria-describedby="pair-help" aria-invalid={error ? true : undefined}
          value={code} onChange={(event) => setCode(event.target.value)} />
        {error && (
          <p className="error" role="alert">
            {tries === 0 ? t(lang, 'noAttempts') : t(lang, 'pairError')}
            {typeof tries === 'number' && <span>{t(lang, 'attempts')}: {tries}</span>}
          </p>
        )}
        <button className="primary" disabled={busy || !code.trim()}>
          {t(lang, busy ? 'pairing' : 'pair')}
        </button>
      </form>
    </section>
  );
}
