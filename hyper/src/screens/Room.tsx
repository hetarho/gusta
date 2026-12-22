import { useState, type ReactNode } from 'react';
import { Report, type ReportLoader } from '../chat/Report';
import type { RunSummary } from '../chat/reduce';
import { t, type Language } from '../i18n/strings';

const views = ['chat', 'previews', 'report'] as const;

export function Room({ lang, chat, summary, roomId, requestedReport, latestReport, loadReport }: {
  lang: Language; chat: ReactNode; summary?: RunSummary; roomId: string;
  requestedReport?: string; latestReport?: string; loadReport: ReportLoader;
}) {
  const [selected, select] = useState<(typeof views)[number]>(requestedReport ? 'report' : 'chat');
  return (
    <>
      <nav className="room-tabs" aria-label={t(lang, 'roomViews')}>
        {views.map((view) => <button key={view} aria-pressed={selected === view} onClick={() => select(view)}>
          {t(lang, view)}
        </button>)}
      </nav>
      {selected === 'chat' && chat}
      {selected === 'previews' && <div className="chat-scroll"><p className="chat-card">{t(lang, 'noPreviews')}</p></div>}
      {selected === 'report' && <div className="chat-scroll"><Report lang={lang} summary={summary} roomId={roomId}
        name={requestedReport ?? latestReport} load={loadReport} /></div>}
    </>
  );
}
