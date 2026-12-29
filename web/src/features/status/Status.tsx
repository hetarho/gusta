// The room's Status view (WEB-54): one line of tabs over Progress, Live and the Change Log. The release record is read
// here, so it and the place in the log stay while the view is open.
import { useCallback, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { LiveSource } from '../../api/live';
import type { RecordReads } from '../../api/progress';
import type { ReleaseReads } from '../../api/releases';
import { t, type Language } from '../../i18n/strings';
import { TabRow } from '../../ui/TabRow';
import { Live } from '../live/Live';
import { RoomRecord, type RecordPicks } from '../live/Record';
import { ChangeLog, useReleases } from '../live/Releases';

const names = { progress: 'statusProgress', live: 'live', changelog: 'statusChangeLog' } as const;
type StatusTab = keyof typeof names;

export function Status({ lang, roomId, roomState, online, source, product, reads, picks, saved, keep }: {
  lang: Language; roomId: string; roomState?: string; online: boolean; source: LiveSource;
  /** false in an external session: it has no Live tab (WEB-32). */
  product: boolean;
  reads: RecordReads & ReleaseReads; picks: RecordPicks;
  /** The tab this device showed last, and what keeps the next one. */
  saved: () => string | null; keep: (tab: string) => void;
}) {
  const id = useId();
  const [chosen, setChosen] = useState(saved);
  const shown: StatusTab[] = product ? ['progress', 'live', 'changelog'] : ['progress', 'changelog'];
  const tab = shown.find((name) => name === chosen) ?? 'progress';
  const publishedAt = useSyncExternalStore(source.subscribe,
    useCallback(() => source.room(roomId)?.shown?.commit?.publishedAt, [source, roomId]));
  const releases = useReleases(reads, roomId, roomState, publishedAt, online);
  const place = useRef(0);
  return (
    <>
      <TabRow id={id} label={t(lang, 'status')} className="mx-2 mt-3 mb-1 whitespace-nowrap" chosen={tab}
        choose={(name) => {
          setChosen(name);
          keep(name);
        }}
        tabs={shown.map((name) => ({ name, text: t(lang, names[name]) }))} />
      <div key={tab} className="flex min-h-0 flex-1 flex-col" role="tabpanel" id={`${id}-view`} aria-labelledby={`${id}-${tab}`}>
        {tab === 'progress' && <RoomRecord lang={lang} roomId={roomId} roomState={roomState} online={online} reads={reads}
          picks={picks} note={product} />}
        {tab === 'live' && <Live lang={lang} roomId={roomId} online={online} source={source} releases={releases} />}
        {tab === 'changelog' && <ChangeLog lang={lang} online={online} releases={releases} place={place} />}
      </div>
    </>
  );
}
