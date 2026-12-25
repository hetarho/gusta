import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LiveSource } from '../api/live';
import type { Preview } from '../api/previews';
import type { ReportLoader } from '../chat/Report';
import type { RunSummary } from '../chat/reduce';
import { Live } from '../features/live/Live';
import { Previews } from '../features/previews/Previews';
import { Progress, type ProgressPicks } from '../features/progress/Progress';
import type { ProgressReads } from '../features/progress/reads';
import { t, type Language } from '../i18n/strings';

const views = ['chat', 'previews', 'progress', 'live'] as const;

export function Room({ switchPlace, lang, chat, summary, roomId, roomState, requestedReport, latestReport, loadReport,
  previews, previewsFailed, online, loadPreviews, progress, picks, openConversation }: {
  /** Where in the header the switch between the views stands. */
  switchPlace: HTMLElement | null;
  lang: Language; chat: ReactNode; summary?: RunSummary; roomId: string; roomState?: string;
  requestedReport?: string; latestReport?: string; loadReport: ReportLoader;
  progress: ProgressReads & { live: LiveSource }; picks: ProgressPicks; openConversation: (id: string) => void;
  previews?: Preview[]; previewsFailed: boolean; online: boolean; loadPreviews: (roomId: string) => void;
}) {
  const [selected, select] = useState<(typeof views)[number]>(requestedReport ? 'progress' : 'chat');
  const [report, openReport] = useState(requestedReport);
  const { live } = progress;
  const liveOffered = useSyncExternalStore(live.subscribe, live.offered);
  return (
    <>
      {switchPlace && createPortal(
        <nav className="room-tabs" aria-label={t(lang, 'roomViews')}>
          {views.filter((view) => view !== 'live' || liveOffered).map((view) => (
            <button key={view} type="button" aria-pressed={selected === view} onClick={() => select(view)}>
              <span className="truncate">{t(lang, view)}</span>
            </button>
          ))}
        </nav>, switchPlace)}
      {selected === 'chat' && chat}
      {selected === 'previews' && <Previews lang={lang} roomId={roomId} rows={previews} failed={previewsFailed}
        online={online} load={loadPreviews} />}
      {selected === 'progress' && <Progress lang={lang} roomId={roomId} roomState={roomState} online={online}
        reads={progress} report={report} openReport={openReport} loadReport={loadReport} latestReport={latestReport}
        summary={summary} picks={picks} openConversation={(id) => {
          select('chat');
          openConversation(id);
        }} />}
      {selected === 'live' && liveOffered && <Live lang={lang} roomId={roomId} online={online} source={live} />}
    </>
  );
}
