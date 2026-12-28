import { useEffect, useState } from 'react';
import type { ReportResult } from '../api/reports';
import { EmptyView } from '../ui/EmptyView';
import { formatText } from './format';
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

export type ReportLoader = (roomId: string, name: string) => Promise<ReportResult>;

function ReportContent({ lang, roomId, name, load }: {
  lang: Language; roomId: string; name: string; load: ReportLoader;
}) {
  const [result, setResult] = useState<ReportResult>();
  useEffect(() => {
    let current = true;
    void load(roomId, name).then((response) => { if (current) setResult(response); });
    return () => { current = false; };
  }, [load, roomId, name]);

  if (!result) return <p role="status">{t(lang, 'reportLoading')}</p>;
  if (!('file' in result)) return <p className="error" role="alert">{result.error || t(lang, 'reportError')}</p>;
  return <article className="message"><h2 className="report-name">{result.file.name}</h2>{formatText(result.file.text)}</article>;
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

export function Report({ summary, roomId, name, load, lang }: {
  summary?: RunSummary; roomId: string; name?: string; load: ReportLoader; lang: Language;
}) {
  if (!summary && !name) return <EmptyView line={t(lang, 'noReport')} hint={t(lang, 'noReportHint')} />;
  return (
    <section className="chat-card">
      {summary && <RunSummaryDetails summary={summary} lang={lang} />}
      {name && <ReportContent key={name} roomId={roomId} name={name} lang={lang} load={load} />}
    </section>
  );
}
