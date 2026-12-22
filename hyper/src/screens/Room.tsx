import { useState, type ReactNode } from 'react';
import type { Preview } from '../api/previews';
import { Report, type ReportLoader } from '../chat/Report';
import type { RunSummary } from '../chat/reduce';
import { Previews } from '../features/previews/Previews';
import { t, type Language } from '../i18n/strings';

const views = ['chat', 'previews', 'report'] as const;

export function Room({ lang, chat, summary, roomId, requestedReport, latestReport, loadReport,
  previews, previewsFailed, online, loadPreviews }: {
  lang: Language; chat: ReactNode; summary?: RunSummary; roomId: string;
  requestedReport?: string; latestReport?: string; loadReport: ReportLoader;
  previews?: Preview[]; previewsFailed: boolean; online: boolean; loadPreviews: (roomId: string) => void;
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
      {selected === 'previews' && <Previews lang={lang} roomId={roomId} rows={previews} failed={previewsFailed}
        online={online} load={loadPreviews} />}
      {selected === 'report' && <div className="chat-scroll"><Report lang={lang} summary={summary} roomId={roomId}
        name={requestedReport ?? latestReport} load={loadReport} /></div>}
    </>
  );
}
