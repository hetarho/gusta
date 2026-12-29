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

export function RunSummaryDetails({ summary, lang }: { summary: RunSummary; lang: Language }) {
  return (
    <>
      {summary.unavailable && <p>{t(lang, 'candidatesUnavailable')}</p>}
      {summary.saved && (!summary.unavailable || summary.saved.length > 0) && <><p>{t(lang, 'saved')} {summary.saved.length}</p>
        <ul>{summary.saved.map(({ title }, index) => <li key={index}>{title}</li>)}</ul></>}
      {summary.held && <p>{t(lang, 'held')} {summary.held.length}</p>}
      {summary.limit && <p>{t(lang, 'limitUntil')} {summary.limit}</p>}
    </>
  );
}
