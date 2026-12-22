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

export function ReportReference({ link, lang }: { link?: string; lang: Language }) {
  if (link?.startsWith('spec/reports/')) return <span>{t(lang, 'report')} <code>{link}</code></span>;
  const href = safeLink(link);
  return href ? <a href={href}>{t(lang, 'report')}</a> : null;
}

export function Report({ summary, link, lang }: { summary?: RunSummary; link?: string; lang: Language }) {
  return (
    <section className="chat-card">
      {summary?.unavailable ? <p>{t(lang, 'candidatesUnavailable')}</p> : summary?.saved && <><p>{t(lang, 'saved')} {summary.saved.length}</p>
        <ul>{summary.saved.map(({ title }, index) => <li key={index}>{title}</li>)}</ul></>}
      {summary?.held && <p>{t(lang, 'held')} {summary.held.length}</p>}
      <ReportReference link={link} lang={lang} />
      {!summary && !link && <p>{t(lang, 'noReport')}</p>}
    </section>
  );
}
