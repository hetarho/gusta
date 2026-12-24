import { useState } from 'react';
import type { Answer } from '../api/accounts';
import type { PairCode } from '../app/store';
import { DomainSection, type DomainProps } from '../features/domain/DomainSection';
import { Countdown, ExternalSection, type ExternalProps } from '../features/external/ExternalSection';
import { PushSection, type PushProps } from '../features/push/PushSection';
import { t, type Language } from '../i18n/strings';

// Each language is offered under its own name.
const languages = [['en', 'English'], ['ko', '한국어']] as const;

// The code lives in this component only: leaving the screen or running out of time drops it.
type PairProps = { lang: Language; online: boolean; pairCode: () => Promise<Answer<PairCode>> };

function PairDevice({ lang, online, pairCode }: PairProps) {
  const [made, setMade] = useState<PairCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function request() {
    setBusy(true);
    setError(null);
    const answer = await pairCode();
    setBusy(false);
    if (!answer.ok) return setError(answer.refusal || t(lang, 'actionFailed'));
    setMade(answer.data);
  }

  return (
    <section className="chat-card" aria-label={t(lang, 'pairAnother')}>
      <strong>{t(lang, 'pairAnother')}</strong>
      {made && (
        <div role="status">
          <p className="font-mono text-heading tracking-widest">{made.code}</p>
          <Countdown key={made.expiresAt} expiresAt={made.expiresAt} text={t(lang, 'codeExpires')} over={() => setMade(null)} />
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

export function Settings({ lang, secure, setLanguage, online, pairCode, domain, external, notifications }: PairProps & {
  secure: boolean; setLanguage: (lang: Language) => void; domain: DomainProps; external: ExternalProps;
  /** Absent on the external page. */
  notifications?: PushProps;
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
      {notifications && <PushSection lang={lang} secure={secure} online={online} {...notifications} />}
      <PairDevice lang={lang} online={online} pairCode={pairCode} />
      <DomainSection lang={lang} online={online} {...domain} />
      <ExternalSection lang={lang} online={online} {...external} />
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
