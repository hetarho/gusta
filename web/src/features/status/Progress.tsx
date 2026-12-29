// The tasks that no session holds, on the Progress tab (WEB-54): their count with how many can start now, then one card a
// lane that unfolds its tasks. Every number and the order are the read's: nothing is counted or sorted here.
import { useId, useState, type ReactNode } from 'react';
import type { ProgressState, RecordLane, RecordTask, RoomRecord } from '../../api/progress';
import { Chevron } from '../../components/Chevron';
import { fill, t, type Key, type Language } from '../../i18n/strings';

// A state is told by its words and a shape of its own, never by colour alone.
const states = {
  ready: { words: 'progressReady', shape: <path d="M12 4a8 8 0 1 0 8 8" /> },
  files: { words: 'progressFiles', shape: <><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" /></> },
  waiting: { words: 'progressWaiting', shape: <circle cx="12" cy="12" r="8" /> },
  blocked: { words: 'progressBlocked', shape: <rect x="5" y="5" width="14" height="14" fill="currentColor" /> },
} satisfies Record<ProgressState, { words: Key; shape: ReactNode }>;

function State({ lang, task: { state, tag } }: { lang: Language; task: RecordTask }) {
  return state && (
    <span className="flex items-center gap-1 type-secondary" data-state={state}>
      <svg className="shrink-0" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
        {states[state].shape}
      </svg>
      <span className="min-w-0">{state === 'files' && tag ? fill(t(lang, 'progressFilesOf'), { tag }) : t(lang, states[state].words)}</span>
    </span>
  );
}

/** The two counts of the tab and of a lane. One that the read did not give is left out. */
const countsOf = (lang: Language, { free, ready }: { free: number | null; ready: number | null }) => [
  ...free === null ? [] : [fill(t(lang, 'progressFree'), { n: free })],
  ...ready === null ? [] : [fill(t(lang, 'progressCanStart'), { n: ready })],
].join(' · ');

/** The lines above the cards. */
function linesOf(lang: Language, record: RoomRecord) {
  const { remaining, free } = record;
  if (remaining === 0) return [t(lang, 'progressNoTask')];
  const counts = countsOf(lang, record);
  return [...counts ? [counts] : [], ...free === 0 && remaining !== null ? [t(lang, 'progressAllHeld')] : []];
}

/** Whether the read gave anything of the tasks to show. */
export const showsProgress = (lang: Language, record: RoomRecord) => record.lanes.length > 0 || linesOf(lang, record).length > 0;

function Lane({ lang, row, open, press }: { lang: Language; row: RecordLane; open: boolean; press: () => void }) {
  const id = useId();
  return (
    <li className="chat-card mx-0">
      <button type="button" className="block w-full space-y-1 rounded-lg text-left -outline-offset-2" aria-expanded={open}
        aria-controls={open ? id : undefined} onClick={press}>
        <span className="flex items-center gap-2">
          <strong className="min-w-0 flex-1 type-heading-3 wrap-anywhere">{row.lane ?? t(lang, 'progressNoLane')}</strong>
          <Chevron direction={open ? 'up' : 'down'} />
        </span>
        <span className="block type-secondary text-muted tabular-nums">{countsOf(lang, row)}</span>
      </button>
      {open && (
        <ul id={id} className="view-list">
          {row.tasks.map((task) => (
            <li key={task.id} className="view-row">
              <div className="view-words">
                <span className="block"><span className="task-id">{task.id}</span> {task.title}</span>
                <State lang={lang} task={task} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function Progress({ lang, record }: { lang: Language; record: RoomRecord }) {
  // By lane, so a card stays unfolded over the next read. It is not kept on the device.
  const [open, setOpen] = useState<ReadonlySet<string | null>>(new Set());
  const toggle = (lane: string | null) => setOpen((before) => {
    const next = new Set(before);
    if (!next.delete(lane)) next.add(lane);
    return next;
  });
  if (!showsProgress(lang, record)) return null;
  return (
    <section className="lanes mx-3 mt-3 max-w-(--measure) space-y-2">
      {linesOf(lang, record).map((line) => <p key={line}>{line}</p>)}
      {record.lanes.length > 0 && (
        <ul className="space-y-2">
          {record.lanes.map((row) => <Lane key={row.lane ?? ''} lang={lang} row={row} open={open.has(row.lane)} press={() => toggle(row.lane)} />)}
        </ul>
      )}
    </section>
  );
}
