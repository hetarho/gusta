import { toolName } from '../../api/accounts';
import type { SettingSuggestion } from '../../chat/reduce';
import { t, type Language } from '../../i18n/strings';

const levelKeys = {
  performance: 'levelPerformance', quality: 'levelQuality', design: 'levelDesign', ux: 'levelUx', product: 'levelProduct',
} as const;

export const levelName = (lang: Language, level: string) =>
  Object.hasOwn(levelKeys, level) ? t(lang, levelKeys[level as keyof typeof levelKeys]) : level;

// A tool list reads as tool names, any other policy as its own text.
function policyName(value: string) {
  const list = value.split(',').map((tool) => tool.trim());
  return list.every((tool) => toolName(tool) !== tool) ? list.map(toolName).join(', ') : value;
}

export function SettingCard({ lang, suggestion, keep, open }: {
  lang: Language; suggestion: SettingSuggestion; keep: () => void; open: () => void;
}) {
  const { key, value, current, why } = suggestion;
  const name = (text: string) => key === 'yammy-level' ? levelName(lang, text) : policyName(text);
  return (
    <section className="chat-card" aria-label={t(lang, 'suggestedSetting')}>
      <strong>{t(lang, 'suggestedSetting')}</strong>
      <p>
        {t(lang, key === 'agents' ? 'aiTools' : 'yammyScope')}{' '}
        <span className="code-chip">{name(current)}</span> → <span className="code-chip">{name(value)}</span>
      </p>
      <p>{why}</p>
      <div className="chat-actions">
        <button type="button" className="primary" onClick={open}>{t(lang, 'changeAndRun')}</button>
        <button type="button" onClick={keep}>{t(lang, 'keepSetting')}</button>
      </div>
    </section>
  );
}
