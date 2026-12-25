// A room's Progress view (HYPER-42): a summary of four counts, one part at a time and chips for its kinds.
// It only reads. A pick leads to a conversation or a report and answers, starts, stops and changes nothing.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  appendReports, refreshReports, type BlockedTask, type HoldReason, type Progress as Answer, type ProgressKind,
  type ProgressParked, type ProgressProposal, type ProgressSession, type ProgressTask, type ReportPage,
} from '../../api/progress';
import { Report, type ReportLoader } from '../../chat/Report';
import type { RunSummary } from '../../chat/reduce';
import { ageLabel, fill, t, type Language } from '../../i18n/strings';
import { dayLabel, timeLabel } from '../notices/day';
import { kindName } from '../rights/kinds';
import type { ProgressReads, ReadFailure } from './reads';

export const PROGRESS_VIEW = { refreshMs: 30_000 };
/** How close to the end of the rows the next reports are asked for. */
const NEAR_END = 96;

const sessionKinds = {
  loop: 'progressLoop', scout: 'progressScout', worker: 'progressWorker', reviewer: 'progressReviewer', session: 'progressSession',
} as const satisfies Record<ProgressKind, string>;
const holdReasons = {
  'checks-failed': 'holdChecksFailed', conflict: 'holdConflict', acceptance: 'holdAcceptance',
  'session-working': 'holdSessionWorking', 'session-ended': 'holdSessionEnded', 'not-started': 'holdNotStarted',
  'waiting-pr': 'holdWaitingPr', 'waiting-push': 'holdWaitingPush', unknown: 'holdUnknown',
} as const satisfies Record<HoldReason, string>;
const proposalKinds = {
  sketch: 'progressSketch', showcase: 'progressShowcase', yammy: 'progressYammy',
} as const satisfies Record<ProgressProposal['kind'], string>;
const taskGroups = [['working', 'progressWorking'], ['done', 'progressDone']] as const;

/** The parts in the order of the summary, each with its kinds. The first kind is chosen when a part opens. */
const parts = {
  choose: { name: 'progressChoose', kinds: ['holding', 'decided', 'suggest'] },
  start: { name: 'progressStart', kinds: ['ready', 'blocked'] },
  running: { name: 'progressRunning', kinds: ['sessions', 'atWork', 'landing'] },
  finished: { name: 'progressEnded', kinds: ['reports'] },
} as const;
type PartName = keyof typeof parts;
type Kind = (typeof parts)[PartName]['kinds'][number];
const partNames = Object.keys(parts) as PartName[];
const kindNames = {
  holding: 'progressHolding', decided: 'inboxDecided', suggest: 'inboxSuggest', ready: 'progressStart',
  blocked: 'progressBlocked', sessions: 'progressSessions', atWork: 'progressAtWork', landing: 'progressLanding',
  reports: 'progressReports',
} as const satisfies Record<Kind, string>;
const emptyWords = {
  holding: 'progressNothingWaiting', decided: 'progressNoDecided', suggest: 'progressNoSuggestions',
  ready: 'progressNoneReady', blocked: 'progressNoneBlocked', sessions: 'progressNothingRunning',
  atWork: 'progressNoneAtWork', landing: 'progressNothingLanding', reports: 'noReport',
} as const satisfies Record<Kind, string>;

/** What the picks of the rows do, by kind of row. A row whose pick is not given has no button. */
export type ProgressPicks = {
  /** A parked entry or one that waits for an answer. */
  entry?: (row: ProgressParked) => void;
  proposal?: (row: ProgressProposal) => void;
  task?: (row: ProgressTask) => void;
  allTasks?: (rows: ProgressTask[]) => void;
  settled?: (kind: 'decided' | 'suggest') => void;
};

const joined = (...words: (string | null | undefined | false)[]) => words.filter(Boolean).join(' · ');

function dateTime(lang: Language, at: string) {
  const day = dayLabel(lang, at, new Date());
  return day && `${day} ${timeLabel(lang, at)}`;
}

/** The time alone for today. */
function readTime(lang: Language, at: string) {
  return dayLabel(lang, at, new Date()) === t(lang, 'today') ? timeLabel(lang, at) : dateTime(lang, at);
}

type Shown = { progress?: Answer; unsupported?: boolean; failure?: ReadFailure };
type Listed = { page?: ReportPage; failure?: ReadFailure; more?: 'loading' | ReadFailure };

/** What was read of one room, read again when `roomState` changes and every `refreshMs` while the view is open. */
function useProgress(reads: ProgressReads, roomId: string, roomState: string | undefined, online: boolean) {
  const [shown, setShown] = useState<Shown>({});
  const [listed, setListed] = useState<Listed>({});
  // Reads are numbered: an older answer never replaces a newer one.
  const asked = useRef(0);
  const taken = useRef({ progress: 0, reports: 0 });
  const paging = useRef(false);

  const read = useCallback(() => {
    const request = ++asked.current;
    const newest = (part: keyof typeof taken.current) => {
      if (request < taken.current[part]) return false;
      taken.current[part] = request;
      return true;
    };
    void reads.progress(roomId).then((answer) => {
      if (!newest('progress')) return;
      setShown((before) => 'failure' in answer ? { ...before, failure: answer.failure }
        : 'progress' in answer ? { progress: answer.progress } : { unsupported: true });
    });
    void reads.reports(roomId).then((answer) => {
      if (!newest('reports')) return;
      setListed((before) => 'failure' in answer ? { ...before, failure: answer.failure }
        : { more: before.more, page: refreshReports(before.page, answer.page) });
    });
  }, [reads, roomId]);

  useEffect(() => {
    if (!online) return;
    read();
    const timer = setInterval(read, PROGRESS_VIEW.refreshMs);
    return () => clearInterval(timer);
  }, [online, read, roomState]);

  const next = listed.page?.next;
  async function more() {
    if (!next || paging.current) return;
    paging.current = true;
    setListed((before) => ({ ...before, more: 'loading' }));
    const answer = await reads.reports(roomId, next);
    paging.current = false;
    setListed((before) => 'failure' in answer ? { ...before, more: answer.failure } : {
      ...before, more: undefined,
      // A first page that was read meanwhile can have replaced the rows this one follows.
      page: before.page?.next === next ? appendReports(before.page, answer.page) : before.page,
    });
  }

  return { shown, listed, read, more };
}

const Rows = ({ children }: { children: ReactNode }) => <ul className="list-none space-y-1 pl-0">{children}</ul>;
const rowStyle = 'progress-row rounded-lg px-2 py-1.5';

/** A row with its one button at the right. Without a pick it has none. */
function Row({ action, press, children }: { action?: string; press?: () => void; children: ReactNode }) {
  const id = useId();
  return (
    <li className={`${rowStyle} flex items-center gap-2`}>
      <div id={id} className="min-w-0 flex-1">{children}</div>
      {press && (
        <div className="chat-actions shrink-0">
          <button type="button" aria-describedby={id} onClick={press}>{action}</button>
        </div>
      )}
    </li>
  );
}

const Muted = ({ children }: { children: ReactNode }) => children ? <span className="block text-muted">{children}</span> : null;

function Session({ lang, row }: { lang: Language; row: ProgressSession }) {
  const now = Date.now();
  const started = ageLabel(lang, row.startedAt ?? undefined, now), seen = ageLabel(lang, row.seenAt ?? undefined, now);
  return (
    <Row>
      <span className="block font-semibold">{joined(t(lang, sessionKinds[row.kind]), row.tag)}</span>
      <span className="block">{joined(row.task, row.question)}</span>
      <Muted>{joined(row.tool, row.model)}</Muted>
      <Muted>{joined(started && fill(t(lang, 'progressStarted'), { age: started }),
        seen && fill(t(lang, 'progressSeen'), { age: seen }))}</Muted>
    </Row>
  );
}

function TaskWords({ task }: { task: ProgressTask }) {
  return <><span className="font-semibold">{task.id}</span> {task.title}</>;
}

/** A blocked task names what blocks it (HYPER-42): the tasks not landed, the entries, the session or its own mark. */
function Blocked({ lang, task, entries }: { lang: Language; task: BlockedTask; entries: ProgressParked[] }) {
  return (
    <Row>
      <TaskWords task={task} />
      <Muted>{task.tasks.length > 0 && fill(t(lang, 'progressAfter'), { tasks: task.tasks.join(', ') })}</Muted>
      {task.entries.map((id) => (
        <span key={id} className="line-clamp-2 text-muted">
          {joined(t(lang, 'progressParked'), entries.find((entry) => entry.id === id)?.text ?? id)}
        </span>
      ))}
      <Muted>{task.session && fill(t(lang, 'progressHeldBy'), { tag: task.session })}</Muted>
      <Muted>{task.marked && joined(t(lang, 'progressMarked'), task.reason)}</Muted>
    </Row>
  );
}

const countsOf = ({ holding, inbox, running, tasks, landing }: Answer): Record<Exclude<Kind, 'reports'>, number> => ({
  holding, decided: inbox.decided, suggest: inbox.suggest, ready: tasks.ready.length, blocked: tasks.blocked.length,
  sessions: running.length, atWork: tasks.working.length + tasks.done.length, landing: landing.count,
});

/**
 * The first part that has a row, else the first one. Undefined while only the reports can say so and they are not read.
 */
function openingPart(data: Answer, page: ReportPage | undefined, reportsFailed: boolean): PartName | undefined {
  const { waiting: { questions, rights, parked, entries }, proposals, inbox, running, tasks, landing } = data;
  if ([questions, rights, parked, entries, proposals].some((list) => list.length) || inbox.decided || inbox.suggest) {
    return 'choose';
  }
  if (tasks.ready.length || tasks.blocked.length) return 'start';
  if (running.length || tasks.working.length || tasks.done.length
    || landing.count || landing.running || landing.holds.length) return 'running';
  if (page) return page.reports.length ? 'finished' : 'choose';
  return reportsFailed ? 'choose' : undefined;
}

/** The rows of one kind, or nothing when it has none. */
function kindRows(kind: Exclude<Kind, 'reports'>, { lang, data, picks, openConversation }: {
  lang: Language; data: Answer; picks: ProgressPicks; openConversation: (id: string) => void;
}): ReactNode {
  const { waiting: { questions, rights, parked, entries }, proposals, inbox, running, tasks, landing } = data;
  const { entry, proposal, task, allTasks, settled } = picks;
  const listed = (rows: ReactNode[]) => rows.length ? <Rows>{rows}</Rows> : null;
  const entryRow = (row: ProgressParked, label: 'progressParked' | 'progressAsks') => (
    <Row key={`${label}/${row.id}/${row.text}`} action={t(lang, 'inboxAnswer')} press={entry && (() => entry(row))}>
      <span className="block">{row.text}</span>
      <Muted>{joined(t(lang, label), row.date, row.refs.join(' '))}</Muted>
    </Row>
  );
  switch (kind) {
    case 'holding':
      return listed([
        ...questions.map((row) => (
          <Row key={`question/${row.conversation}`} action={t(lang, 'inboxAnswer')}
            press={() => openConversation(row.conversation)}>
            <span className="block font-semibold">{row.title || t(lang, 'newConversation')}</span>
            <Muted>{joined(fill(t(lang, 'progressQuestions'), { n: row.count }), row.work, dateTime(lang, row.at))}</Muted>
          </Row>
        )),
        ...rights.map((row) => {
          const { conversation } = row;
          return (
            <Row key={`rights/${row.id}`} action={t(lang, 'progressOpen')}
              press={conversation ? () => openConversation(conversation) : undefined}>
              <span className="block font-semibold">{joined(t(lang, 'rightsRequest'), kindName(lang, row.kind))}</span>
              <span className="block">{row.reason}</span>
              <Muted>{dateTime(lang, row.at)}</Muted>
            </Row>
          );
        }),
        ...parked.map((row) => entryRow(row, 'progressParked')),
        ...entries.map((row) => entryRow(row, 'progressAsks')),
        ...proposals.map((row) => (
          <Row key={`proposal/${row.id}`} action={t(lang, 'progressPick')} press={proposal && (() => proposal(row))}>
            <span className="block font-semibold">{row.title}</span>
            <Muted>{t(lang, proposalKinds[row.kind])}</Muted>
          </Row>
        )),
      ]);
    case 'decided':
    case 'suggest':
      return listed(inbox[kind] ? [(
        <Row key={kind} action={t(lang, 'progressOpenInbox')} press={settled && (() => settled(kind))}>
          {fill(t(lang, kind === 'decided' ? 'progressDecidedInInbox' : 'progressSuggestInInbox'), { n: inbox[kind] })}
        </Row>
      )] : []);
    case 'ready':
      return tasks.ready.length ? (
        <>
          {allTasks && (
            <div className="chat-actions justify-end">
              <button type="button" onClick={() => allTasks(tasks.ready)}>{t(lang, 'progressStartAll')}</button>
            </div>
          )}
          <Rows>
            {tasks.ready.map((row) => (
              <Row key={row.id} action={t(lang, 'progressBegin')} press={task && (() => task(row))}>
                <TaskWords task={row} />
              </Row>
            ))}
          </Rows>
        </>
      ) : null;
    case 'blocked':
      return listed(tasks.blocked.map((row) => (
        <Blocked key={row.id} lang={lang} task={row} entries={[...parked, ...entries]} />
      )));
    case 'sessions':
      return listed(running.map((row, index) => <Session key={index} lang={lang} row={row} />));
    case 'atWork':
      return tasks.working.length + tasks.done.length ? taskGroups.map(([group, label]) => tasks[group].length > 0 && (
        <div key={group}>
          <h3 className="text-muted">{t(lang, label)} {tasks[group].length}</h3>
          <Rows>{tasks[group].map((row) => <Row key={row.id}><TaskWords task={row} /></Row>)}</Rows>
        </div>
      )) : null;
    case 'landing':
      return landing.count || landing.running || landing.holds.length ? (
        <>
          {landing.count > 0 && <p>{fill(t(lang, 'progressFinished'), { n: landing.count })}</p>}
          {landing.running && (
            <p>{joined(t(lang, landing.running === 'check' ? 'progressChecking' : 'progressLandingNow'), landing.tag)}</p>
          )}
          <Rows>
            {landing.holds.map((hold, index) => (
              <Row key={index}>
                <span className="block">{joined(t(lang, holdReasons[hold.reason]), hold.tag)}</span>
                <Muted>{hold.detail}</Muted>
              </Row>
            ))}
          </Rows>
        </>
      ) : null;
  }
}

export function Progress({ lang, roomId, roomState, online, reads, report, openReport, openConversation,
  loadReport, latestReport, summary, picks = {} }: {
  lang: Language; roomId: string; roomState?: string; online: boolean; reads: ProgressReads;
  /** The report that is open. */
  report?: string; openReport: (name?: string) => void; openConversation: (id: string) => void;
  loadReport: ReportLoader;
  /** Shown, with the run's summary, when the server has no progress route. */
  latestReport?: string; summary?: RunSummary;
  picks?: ProgressPicks;
}) {
  const { shown: { progress, unsupported, failure: progressFailure }, listed, read, more } =
    useProgress(reads, roomId, roomState, online);
  const list = useRef<HTMLDivElement>(null);
  const place = useRef(0);
  const reading = Boolean(report || unsupported);
  // The reports follow the other parts: before those are there, nothing is near the end of the list.
  const settled = Boolean(progress || progressFailure);
  const failure = progressFailure ?? listed.failure;
  const { page } = listed;
  // What the owner chose stays while the view is read again. A link to a report leads back to the reports.
  const [chosen, choose] = useState<{ part?: PartName; kind?: Kind }>(() => report ? { part: 'finished' } : {});
  const opening = progress && !chosen.part ? openingPart(progress, page, Boolean(listed.failure)) : undefined;
  // Once opened, a later read does not move the view to another part.
  if (opening) choose({ part: opening });
  // Without any progress only the reports can be shown.
  const part = progress ? chosen.part ?? opening : settled ? 'finished' : undefined;
  const kind = part && (chosen.kind ?? parts[part].kinds[0]);
  const counts = progress && countsOf(progress);
  const reportCount = page && `${page.reports.length}${page.next ? '+' : ''}`;
  const countOf = (which: Kind) => which === 'reports' ? reportCount : counts?.[which];

  // The rows are where they were left when an opened report is closed.
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = place.current; }, [reading]);

  function loadNear() {
    const box = list.current;
    // A failed page waits for its button.
    if (!box || part !== 'finished' || !online || !settled || listed.more || !page?.next) return;
    if (box.scrollHeight - box.clientHeight - box.scrollTop <= NEAR_END) void more();
  }

  // A page that does not fill the list brings no scroll event.
  useEffect(loadNear, [reading, settled, online, page?.next, part]);

  if (reading) {
    return (
      <div key="report" className="chat-scroll">
        {!unsupported && (
          <div className="chat-actions px-3 pt-2">
            <button type="button" onClick={() => openReport(undefined)}>{t(lang, 'progressBack')}</button>
          </div>
        )}
        <Report lang={lang} summary={unsupported ? summary : undefined} roomId={roomId} name={report ?? latestReport}
          load={loadReport} />
      </div>
    );
  }

  return (
    <div key="rows" ref={list} className="chat-scroll" onScroll={({ currentTarget }) => {
      place.current = currentTarget.scrollTop;
      loadNear();
    }}>
      {!online && <p className="chat-card" role="status">{t(lang, 'progressLost')}</p>}
      {failure && (
        <div className="chat-card">
          <p className="error" role="alert">
            {failure.timeout ? t(lang, 'progressTimeout') : failure.detail || t(lang, 'progressError')}
          </p>
          {online && <div className="chat-actions"><button type="button" onClick={read}>{t(lang, 'retry')}</button></div>}
        </div>
      )}
      {!settled && online && <p className="chat-card" role="status">{t(lang, 'progressLoading')}</p>}
      {progress && (
        <>
          <p className="progress-read mx-3 mt-2 text-small text-muted">
            {fill(t(lang, 'progressReadAt'), { time: readTime(lang, progress.at) })}
          </p>
          <div className="chat-actions progress-summary px-3 pt-2" role="group" aria-label={t(lang, 'progressSummary')}>
            {partNames.map((name) => (
              <button key={name} type="button" aria-pressed={name === part} onClick={() => choose({ part: name })}>
                <span>{t(lang, parts[name].name)}</span>{' '}
                <span className="progress-count font-semibold">{countOf(parts[name].kinds[0]) ?? '–'}</span>
              </button>
            ))}
          </div>
          {part && (
            <div className="chat-actions setting-choices px-3 pt-2" role="group" aria-label={t(lang, 'progressKinds')}>
              {parts[part].kinds.map((which) => (
                <button key={which} type="button" aria-pressed={which === kind} onClick={() => choose({ part, kind: which })}>
                  {[t(lang, kindNames[which]), countOf(which)].filter((word) => word !== undefined).join(' ')}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {part && kind && (
        <section className="chat-card progress-part" aria-label={t(lang, parts[part].name)}>
          {kind === 'reports' ? (
            <>
              {!page && !listed.failure && online && <p role="status">{t(lang, 'reportLoading')}</p>}
              {page && !page.reports.length && <p className="text-muted">{t(lang, emptyWords.reports)}</p>}
              <Rows>
                {page?.reports.map((row) => (
                  <li key={row.name}>
                    <button type="button" className={`${rowStyle} block w-full text-left -outline-offset-2 hover:bg-raised`}
                      onClick={() => {
                        choose({ part: 'finished' });
                        openReport(row.name);
                      }}>
                      <span className="block font-semibold">{row.title}</span>
                      <Muted>{dateTime(lang, row.at)}</Muted>
                      <span className="line-clamp-3">{row.summary}</span>
                    </button>
                  </li>
                ))}
              </Rows>
              {listed.more === 'loading' && <p role="status">{t(lang, 'loading')}</p>}
              {listed.more && listed.more !== 'loading' && (
                <>
                  <p className="error" role="alert">{listed.more.detail || t(lang, 'progressError')}</p>
                  <div className="chat-actions">
                    <button type="button" disabled={!online} onClick={() => void more()}>{t(lang, 'retry')}</button>
                  </div>
                </>
              )}
            </>
          ) : progress && (kindRows(kind, { lang, data: progress, picks, openConversation })
            ?? <p className="text-muted">{t(lang, emptyWords[kind])}</p>)}
        </section>
      )}
      {progress && !part && online && <p className="chat-card" role="status">{t(lang, 'reportLoading')}</p>}
    </div>
  );
}
