import { useEffect, useState } from 'react';
import type { Answer } from '../api/accounts';
import type { PairCode } from '../app/store';
import { DomainSection, type DomainProps } from '../features/domain/DomainSection';
import { fill, t, type Language } from '../i18n/strings';

// Each language is offered under its own name.
const languages = [['en', 'English'], ['ko', '한국어']] as const;

const MINUTE = 60_000;

// The code lives in this component only: leaving the screen or running out of time drops it.
type PairProps = { lang: Language; online: boolean; pairCode: () => Promise<Answer<PairCode>> };

function PairDevice({ lang, online, pairCode }: PairProps) {
  const [made, setMade] = useState<PairCode | null>(null);
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const left = made ? Date.parse(made.expiresAt) - now : 0;

  useEffect(() => {
    if (!made) return;
    const tick = () => {
      if (Date.now() >= Date.parse(made.expiresAt)) setMade(null);
      else setNow(Date.now());
    };
    // Again when the shown minute runs out, and on return: a hidden page's timers run late.
    const timer = setTimeout(tick, Math.max(0, left % MINUTE || Math.min(left, MINUTE)));
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [made, left]);

  async function request() {
    setBusy(true);
    setError(null);
    const answer = await pairCode();
    setBusy(false);
    if (!answer.ok) return setError(answer.refusal || t(lang, 'actionFailed'));
    setNow(Date.now());
    setMade(answer.data);
  }

  return (
    <section className="chat-card" aria-label={t(lang, 'pairAnother')}>
      <strong>{t(lang, 'pairAnother')}</strong>
      {made && left > 0 && (
        <div role="status">
          <p className="font-mono text-heading tracking-widest">{made.code}</p>
          <p>{fill(t(lang, 'codeExpires'), { n: Math.ceil(left / MINUTE) })}</p>
        </div>
      )}
      {error !== null && <p className="error" role="alert">{error}</p>}
      <div className="chat-actions">
        <button type="button" className="primary" disabled={!online || busy} onClick={() => void request()}>
          {t(lang, 'getCode')}
        </button>
      </div>
    </section>
  );
}

export function Settings({ lang, secure, setLanguage, online, pairCode, domain }: PairProps & {
  secure: boolean; setLanguage: (lang: Language) => void; domain: DomainProps;
}) {
  return (
    <div className="chat-scroll">
      <section className="chat-card" aria-label={t(lang, 'language')}>
        <strong>{t(lang, 'language')}</strong>
        <div className="chat-actions">
          {languages.map(([code, name]) => (
            <button type="button" key={code} lang={code} aria-pressed={lang === code} onClick={() => setLanguage(code)}>
              {name}
            </button>
          ))}
        </div>
      </section>
      <PairDevice lang={lang} online={online} pairCode={pairCode} />
      <DomainSection lang={lang} online={online} {...domain} />
      <section className="chat-card" aria-label={t(lang, 'install')}>
        <strong>{t(lang, 'install')}</strong>
        <p>{t(lang, secure ? 'installHint' : 'installNeedsHttps')}</p>
      </section>
      <section className="chat-card" aria-label={t(lang, 'voiceMode')}>
        <strong>{t(lang, 'voiceMode')}</strong>
        <p>{t(lang, 'voiceNotice')}</p>
      </section>
    </div>
  );
}
