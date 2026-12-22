import { t, type Language } from '../i18n/strings';

// Each language is offered under its own name.
const languages = [['en', 'English'], ['ko', '한국어']] as const;

export function Settings({ lang, secure, setLanguage }: {
  lang: Language; secure: boolean; setLanguage: (lang: Language) => void;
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
