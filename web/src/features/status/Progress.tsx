// The tasks left on the Progress tab (WEB-54): their count with the lanes at work and waiting, then one card a lane that
// unfolds its tasks. Every number and the order are the read's: nothing is counted or sorted here.
import { useId, useState, type ReactNode } from 'react';
import type { ProgressState, RecordLane, RoomRecord } from '../../api/progress';
import { ProgressBar } from '../../app/ProgressBar';
import { Chevron } from '../../components/Chevron';
import { fill, t, type Key, type Language } from '../../i18n/strings';

// A state is told by its word and a shape of its own, never by colour alone.
const states = {
  working: { word: 'progressWorking', shape: <path d="M12 4a8 8 0 1 0 8 8" /> },
  review: { word: 'progressReview', shape: <><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" /></> },
  waiting: { word: 'progressWaiting', shape: <circle cx="12" cy="12" r="8" /> },
  blocked: { word: 'progressBlocked', shape: <rect x="5" y="5" width="14" height="14" fill="currentColor" /> },
} satisfies Record<ProgressState, { word: Key; shape: ReactNode }>;

function State({ lang, state }: { lang: Language; state: ProgressState | null }) {
  return state && (
    <span className="inline-flex shrink-0 items-center gap-1 type-secondary" data-state={state}>
      <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
        {states[state].shape}
      </svg>
      {t(lang, states[state].word)}
    </span>
  );
}

function Lane({ lang, row: { lane, state, done, total, left, tasks }, open, press }: {
  lang: Language; row: RecordLane; open: boolean; press: () => void;
}) {
  const id = useId();
  // The card of the tasks without a lane shows the number left alone.
  const named = lane !== null;
  const share = named && done !== null && total !== null ? { done, total } : null;
  return (
    <li className="chat-card mx-0">
      <button type="button" className="block w-full space-y-1 rounded-lg text-left -outline-offset-2" aria-expanded={open}
        aria-controls={open ? id : undefined} onClick={press}>
        <span className="flex items-center gap-2">
          <strong className="min-w-0 flex-1 type-heading-3 wrap-anywhere">{lane ?? t(lang, 'progressNoLane')}</strong>
          {named && <State lang={lang} state={state} />}
          <Chevron direction={open ? 'up' : 'down'} />
        </span>
        {/* The words under the bar say the same. */}
        {share && <span className="block" aria-hidden="true"><ProgressBar label="" value={share.done} max={share.total} /></span>}
        <span className="flex justify-between gap-2 type-secondary text-muted tabular-nums">
          {share && <span>{share.done} / {share.total}</span>}
          {left !== null && <span>{fill(t(lang, 'progressLaneLeft'), { n: left })}</span>}
        </span>
      </button>
      {open && (
        <ul id={id} className="view-list">
          {tasks.map((task) => (
            <li key={task.id} className="view-row">
              <span className="view-words"><span className="task-id">{task.id}</span> {task.title}</span>
              <State lang={lang} state={task.state} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function Progress({ lang, record: { remaining, working, waiting, lanes } }: { lang: Language; record: RoomRecord }) {
  // By lane, so a card stays unfolded over the next read. It is not kept on the device.
  const [open, setOpen] = useState<ReadonlySet<string | null>>(new Set());
  const toggle = (lane: string | null) => setOpen((before) => {
    const next = new Set(before);
    if (!next.delete(lane)) next.add(lane);
    return next;
  });
  const said = (key: Key, n: number | null) => n === null ? [] : [fill(t(lang, key), { n })];
  const counts = remaining === 0 ? [t(lang, 'progressNoTask')] : remaining === null ? []
    : [...said('progressLeft', remaining), ...said('progressLanesWorking', working), ...said('progressLanesWaiting', waiting)];
  if (!counts.length && !lanes.length) return null;
  return (
    <section className="lanes mx-3 mt-3 max-w-(--measure) space-y-2">
      {counts.length > 0 && <p>{counts.join(' · ')}</p>}
      {lanes.length > 0 && (
        <ul className="space-y-2">
          {lanes.map((row) => <Lane key={row.lane ?? ''} lang={lang} row={row} open={open.has(row.lane)} press={() => toggle(row.lane)} />)}
        </ul>
      )}
    </section>
  );
}
