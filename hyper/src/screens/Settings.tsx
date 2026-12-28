import { useId, useState } from 'react';
import type { Answer } from '../api/accounts';
import type { SettingActions } from '../api/settings';
import { THEMES, type Theme } from '../api/theme';
import type { PairCode, SettingsTab } from '../app/store';
import { DomainSection, type DomainProps } from '../features/domain/DomainSection';
import { Countdown, ExternalSection, type ExternalProps } from '../features/external/ExternalSection';
import { PushSection, type PushProps } from '../features/push/PushSection';
import { ToolsSection, type ToolsProps } from '../features/tools/ToolsSection';
import { ProjectSettings } from '../features/settings/ProjectSettings';
import { t, type Key, type Language } from '../i18n/strings';
import { TabRow } from '../ui/TabRow';

// Each language is offered under its own name.
const languages = [['en', 'English'], ['ko', '한국어']] as const;

const tabNames: Record<SettingsTab, Key> = { screen: 'settingsScreen', gusta: 'settingsGusta', connection: 'settingsConnection' };

// The code lives in this component only: leaving the tab or the screen, or running out of time drops it.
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
          <p className="type-number">{made.code}</p>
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

type ThemeProps = {
  current: Theme; pending: boolean; error: true | string | null; choose: (theme: Theme) => void;
};

// Each sample draws itself in its own theme: theme.css sets the roles on it.
function ThemeSection({ lang, online, current, pending, error, choose }: ThemeProps & { lang: Language; online: boolean }) {
  return (
    <section className="chat-card" aria-label={t(lang, 'theme')}>
      <strong>{t(lang, 'theme')}</strong>
      <div className="chat-actions theme-samples">
        {THEMES.names.map((name) => (
          <button type="button" key={name} className="theme-sample" data-theme={name} aria-pressed={current === name}
            aria-busy={pending && current === name} disabled={!online || pending} onClick={() => choose(name)}>
            <span className="theme-swatch" aria-hidden="true"><span /><span /><span /></span>
            <span className="theme-name">
              {t(lang, `theme_${name}` as 'theme_walnut')}
              {current === name && <span className="theme-mark" aria-hidden="true">✓</span>}
            </span>
          </button>
        ))}
      </div>
      {error !== null && <p className="error" role="alert">{error === true ? t(lang, 'actionFailed') : error}</p>}
    </section>
  );
}

export function Settings({ lang, secure, setLanguage, online, pairCode, domain, external, notifications, theme, gusta, tools,
  openOn = 'screen', connectionAsked = 0 }: PairProps & {
  secure: boolean; setLanguage: (lang: Language) => void; domain: DomainProps; external: ExternalProps;
  /** Absent on the external page. */
  notifications?: PushProps;
  /** Absent on the external page, which shows the chosen theme and picks none. */
  theme?: ThemeProps;
  /** The GUSTA settings of every project. Absent on the external page. */
  gusta?: { actions: SettingActions; openSetting: (key: string) => void };
  /** The agent tools and their updates. Absent on the external page. */
  tools?: ToolsProps;
  /** The tab to open on, for a link that leads to one part. */
  openOn?: SettingsTab;
  /** Grows with each press that leads to the Connection tab while Settings is open. */
  connectionAsked?: number;
}) {
  const id = useId();
  const [chosen, setChosen] = useState(openOn);
  const [answered, setAnswered] = useState(connectionAsked);
  if (answered !== connectionAsked) {
    setAnswered(connectionAsked);
    // Back at 0 the view is a new one that nothing led to.
    if (connectionAsked > 0) setChosen('connection');
  }
  // A tab without a part is not drawn.
  const shown: SettingsTab[] = gusta || tools ? ['screen', 'gusta', 'connection'] : ['screen', 'connection'];
  const tab = shown.includes(chosen) ? chosen : 'screen';
  return (
    <>
      <TabRow id={id} label={t(lang, 'settings')} className="mx-2 mt-3 mb-1" chosen={tab} choose={setChosen}
        tabs={shown.map((name) => ({ name, text: t(lang, tabNames[name]) }))} />
      {/* Each tab starts at its top. */}
      <div key={tab} className="chat-scroll" role="tabpanel" id={`${id}-view`} aria-labelledby={`${id}-${tab}`}>
        {tab === 'screen' && (
          <>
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
            {theme && <ThemeSection lang={lang} online={online} {...theme} />}
            {notifications && <PushSection lang={lang} secure={secure} online={online} {...notifications} />}
            <section className="chat-card" aria-label={t(lang, 'install')}>
              <strong>{t(lang, 'install')}</strong>
              <p>{t(lang, secure ? 'installHint' : 'installNeedsHttps')}</p>
            </section>
            <section className="chat-card" aria-label={t(lang, 'voiceMode')}>
              <strong>{t(lang, 'voiceMode')}</strong>
              <p>{t(lang, 'voiceNotice')}</p>
            </section>
          </>
        )}
        {tab === 'gusta' && (
          <>
            {gusta && (
              <section className="chat-card" aria-label={t(lang, 'gustaSettings')}>
                <strong>{t(lang, 'gustaSettings')}</strong>
                <ProjectSettings lang={lang} online={online} {...gusta} />
              </section>
            )}
            {tools && <ToolsSection lang={lang} online={online} {...tools} />}
          </>
        )}
        {tab === 'connection' && (
          <>
            <PairDevice lang={lang} online={online} pairCode={pairCode} />
            <DomainSection lang={lang} online={online} {...domain} />
            <ExternalSection lang={lang} online={online} {...external} />
          </>
        )}
      </div>
    </>
  );
}
