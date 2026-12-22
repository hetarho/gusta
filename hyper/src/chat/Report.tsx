import type { RunSummary } from './reduce';
import { t, type Language } from '../i18n/strings';

export function safeLink(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value, window.location.href);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
  } catch { /* Invalid address. */ }
  return undefined;
}

export function Report({ summary, link, lang }: { summary?: RunSummary; link?: string; lang: Language }) {
  const href = safeLink(link);
  return (
    <section className="chat-card">
      {summary?.unavailable ? <p>{t(lang, 'candidatesUnavailable')}</p> : summary?.saved && <><p>{t(lang, 'saved')} {summary.saved.length}</p>
        <ul>{summary.saved.map(({ title }, index) => <li key={index}>{title}</li>)}</ul></>}
      {summary?.held && <p>{t(lang, 'held')} {summary.held.length}</p>}
      {href && <a href={href}>{t(lang, 'report')}</a>}
      {!summary && !href && <p>{t(lang, 'noReport')}</p>}
    </section>
  );
}
