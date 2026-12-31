import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LiveSource } from '../api/live';
import type { RecordReads } from '../api/progress';
import { linkedRoomView, linkedTopic, type ExhibitReads, type LinkedTopic } from '../api/exhibits';
import type { ReleaseReads } from '../api/releases';
import { centreIn } from '../app/reveal';
import type { ChipActions } from '../chat/format';
import { Exhibit, useExhibits, waitingCount, type ExhibitMemory, type ExhibitPicks } from '../features/exhibit/Exhibit';
import type { RecordPicks } from '../features/live/Record';
import { Status } from '../features/status/Status';
import { useOmakaseParts, type OmakaseParts } from '../features/omakase/OmakaseRequest';
import { t, type Language } from '../i18n/strings';

const views = ['chat', 'sketch', 'showcase', 'status'] as const;

export function Room({ switchPlace, headerButtons, tabbed, lang, chat, roomId, roomState,
  online, progress, picks, exhibitPicks, exhibitMemory, statusTab, keepStatusTab, showConversation, omakase }: {
  /** Where in the header the switch between the views stands. */
  switchPlace: HTMLElement | null;
  /** The buttons for a new and for the past conversations. They stand after the switch in a chat without a tab line, and
   *  in no other view (WEB-27, WEB-43). */
  headerButtons: ReactNode;
  /** The chat has a tab line, with buttons of its own. An older server has none. */
  tabbed: boolean;
  lang: Language;
  /** The chat. `link` opens the topic that an address of this room's Sketch or Showcase view names. */
  chat: (link: NonNullable<ChipActions['link']>, omakase: OmakaseParts) => ReactNode; roomId: string; roomState?: string;
  progress: RecordReads & ExhibitReads & ReleaseReads & { live: LiveSource };
  /** What the picks of the record in Status lead to (WEB-54). */
  picks: RecordPicks;
  /** What the picks of Sketch and Showcase lead to (WEB-53). */
  exhibitPicks: ExhibitPicks; online: boolean;
  /** What Sketch and Showcase showed last. It outlives this component, which a new conversation mounts again. */
  exhibitMemory: ExhibitMemory;
  /** The tab of Status that this device showed last, and what keeps the next one. */
  statusTab: () => string | null; keepStatusTab: (tab: string) => void;
  /** What the request of an omakase project and its record need (WEB-70). */
  omakase: Pick<Parameters<typeof useOmakaseParts>[0], 'room' | 'source' | 'calls' | 'external' | 'dev' | 'home'>;
  showConversation: (id: string) => Promise<string | void>;
}) {
  const [selected, select] = useState<(typeof views)[number]>('chat');
  // The topic that a link in the chat named. The switch leaves the link and shows what was shown last.
  const [linked, setLinked] = useState<LinkedTopic>();
  const link = (address: string) => {
    const destination = linkedRoomView(address, roomId);
    if (destination?.kind === 'chat' && tabbed) return () => showConversation(destination.conversation);
    if (destination?.kind === 'status') return () => {
      keepStatusTab('progress');
      select('status');
    };
    const named = linkedTopic(address, roomId);
    return named && (() => {
      setLinked(named);
      select(named.kind);
    });
  };
  const parts = useOmakaseParts({ lang, project: roomId, online, ...omakase });
  const { live } = progress;
  const exhibited = selected === 'sketch' || selected === 'showcase' ? selected : undefined;
  const first = linked && linked.kind === exhibited ? linked.topic : undefined;
  // Read with the room and not only in its views: the words of the switch carry the counts.
  const { exhibits, failure: exhibitFailure } = useExhibits(progress, roomId, roomState, online, exhibited);
  const waiting = (view: (typeof views)[number]) => (view === 'sketch' || view === 'showcase' ? waitingCount(exhibits?.[view]) : 0);
  // An external session reads Progress and Change Log and nothing of the hosted product (WEB-32).
  const product = useSyncExternalStore(live.subscribe, live.offered);
  const line = useRef<HTMLDivElement>(null);
  function reveal() {
    centreIn(line.current, line.current?.querySelector<HTMLElement>('[aria-pressed="true"]'));
  }
  const counts = `${waiting('sketch')}/${waiting('showcase')}`;
  useLayoutEffect(reveal, [selected, switchPlace, lang, counts]);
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
              {views.map((view) => (
                <button key={view} type="button" aria-pressed={selected === view} onClick={() => {
                  setLinked(undefined);
                  select(view);
                }}>
                  {t(lang, view)}
                  {waiting(view) > 0 && (
                    <span className="view-count">{waiting(view)}<span className="sr-only"> {t(lang, 'exhibitWaiting')}</span></span>
                  )}
                </button>
              ))}
            </div>
          </nav>
          {selected === 'chat' && !tabbed && headerButtons}
        </>, switchPlace)}
      {selected === 'chat' && chat(link, parts)}
      {exhibited && <Exhibit key={`${exhibited}/${first ?? ''}`} lang={lang} kind={exhibited} first={first} view={exhibits?.[exhibited]} failure={exhibitFailure}
        memory={exhibitMemory}
        picks={{
          say: (text, conversation) => {
            select('chat');
            exhibitPicks.say(text, conversation);
          },
          start: exhibitPicks.start,
        }} />}
      {selected === 'status' && <Status lang={lang} roomId={roomId} roomState={roomState} online={online} source={live}
        product={product} reads={progress} saved={statusTab} keep={keepStatusTab}
        picks={{
          proposal: picks.proposal && ((row) => {
            select('chat');
            picks.proposal!(row);
          }),
        }} />}
    </>
  );
}
