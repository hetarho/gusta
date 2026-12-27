import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LiveSource } from '../api/live';
import type { ExhibitReads } from '../api/exhibits';
import type { ReportLoader } from '../chat/Report';
import type { RunSummary } from '../chat/reduce';
import { Live } from '../features/live/Live';
import { Exhibit, useExhibits, waitingCount, type ExhibitPicks } from '../features/exhibit/Exhibit';
import { Progress, type ProgressPicks } from '../features/progress/Progress';
import type { ProgressReads } from '../features/progress/reads';
import { t, type Language } from '../i18n/strings';

// Progress stays in the switch until Live takes its record over.
const views = ['chat', 'sketch', 'showcase', 'progress', 'live'] as const;

export function Room({ switchPlace, newConversation, tabbed, lang, chat, summary, roomId, roomState, requestedReport, latestReport, loadReport,
  online, progress, picks, exhibitPicks, openConversation }: {
  /** Where in the header the switch between the views stands. */
  switchPlace: HTMLElement | null;
  /** The button for a new conversation. It stands after the switch in each view that has no tab line (HYPER-27). */
  newConversation: ReactNode;
  /** The chat has a tab line, with a button of its own. An older server has none. */
  tabbed: boolean;
  lang: Language; chat: ReactNode; summary?: RunSummary; roomId: string; roomState?: string;
  requestedReport?: string; latestReport?: string; loadReport: ReportLoader;
  progress: ProgressReads & ExhibitReads & { live: LiveSource }; picks: ProgressPicks; openConversation: (id: string) => void;
  /** What the picks of Sketch and Showcase lead to (HYPER-53). */
  exhibitPicks: ExhibitPicks; online: boolean;
}) {
  const [selected, select] = useState<(typeof views)[number]>(requestedReport ? 'progress' : 'chat');
  const [report, openReport] = useState(requestedReport);
  const { live } = progress;
  const exhibited = selected === 'sketch' || selected === 'showcase';
  // Read with the room and not only in its views: the words of the switch carry the counts.
  const { exhibits, failure: exhibitFailure } = useExhibits(progress, roomId, roomState, online, exhibited);
  const waiting = (view: (typeof views)[number]) => (view === 'sketch' || view === 'showcase' ? waitingCount(exhibits?.[view]) : 0);
  const liveOffered = useSyncExternalStore(live.subscribe, live.offered);
  const line = useRef<HTMLDivElement>(null);
  // Only the switch scrolls: `scrollIntoView` would also move the view that slides in around it.
  function reveal() {
    const row = line.current;
    const view = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (row && view) row.scrollLeft = Math.max(0, view.offsetLeft - (row.clientWidth - view.offsetWidth) / 2);
  }
  const counts = `${waiting('sketch')}/${waiting('showcase')}`;
  useLayoutEffect(reveal, [selected, switchPlace, lang, liveOffered, counts]);
  // The screen was turned or the window resized.
  useEffect(() => {
    const row = line.current;
    if (!row || !('ResizeObserver' in window)) return;
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    return () => observer.disconnect();
  }, [switchPlace]);
  return (
    <>
      {switchPlace && createPortal(
        <>
          <nav className="room-tabs" aria-label={t(lang, 'roomViews')}>
            <div ref={line} className="room-tabs-line">
              {views.filter((view) => view !== 'live' || liveOffered).map((view) => (
                <button key={view} type="button" aria-pressed={selected === view} onClick={() => select(view)}>
                  {t(lang, view)}
                  {waiting(view) > 0 && (
                    <span className="view-count">{waiting(view)}<span className="sr-only"> {t(lang, 'exhibitWaiting')}</span></span>
                  )}
                </button>
              ))}
            </div>
          </nav>
          {(selected !== 'chat' || !tabbed) && newConversation}
        </>, switchPlace)}
      {selected === 'chat' && chat}
      {exhibited && <Exhibit key={selected} lang={lang} kind={selected} view={exhibits?.[selected]} failure={exhibitFailure}
        picks={{
          say: (text, conversation) => {
            select('chat');
            exhibitPicks.say(text, conversation);
          },
          start: exhibitPicks.start,
        }} />}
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
