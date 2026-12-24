// A room's Progress view (HYPER-42): what waits for the owner, what runs, the tasks, the landing and the reports.
// It only reads. A row leads to a conversation or a report and answers, starts, stops and changes nothing.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  appendReports, refreshReports, type HoldReason, type Progress as Answer, type ProgressKind, type ProgressSession,
  type ProgressTask, type ReportPage,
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
const taskGroups = [['working', 'progressWorking'], ['done', 'progressDone'], ['left', 'progressLeft']] as const;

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

function Part({ title, count, empty, children }: {
  title: string; count?: number | string; empty?: string; children?: ReactNode;
}) {
  return (
    <section className="chat-card progress-part" aria-label={title}>
      <h2 className="flex items-baseline justify-between gap-2 font-semibold">
        <span>{title}</span><span className="progress-count text-muted">{count}</span>
      </h2>
      {empty ? <p className="text-muted">{empty}</p> : children}
    </section>
  );
}

const Rows = ({ children }: { children: ReactNode }) => <ul className="list-none space-y-1 pl-0">{children}</ul>;

/** A row that leads somewhere is a button. */
function Row({ press, children }: { press?: () => void; children: ReactNode }) {
  const style = 'progress-row block w-full rounded-lg px-2 py-1.5 text-left';
  return (
    <li>
      {press ? <button type="button" className={`${style} -outline-offset-2 hover:bg-raised`} onClick={press}>{children}</button>
        : <div className={style}>{children}</div>}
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

function TaskRow({ task }: { task: ProgressTask }) {
  return <Row><span className="font-semibold">{task.id}</span> {task.title}</Row>;
}

function Parts({ lang, data, openConversation }: {
  lang: Language; data: Answer; openConversation: (id: string) => void;
}) {
  const { waiting: { questions, rights, parked }, running, tasks, landing } = data;
  const waiting = questions.length + rights.length + parked.length;
  const taskCount = tasks.working.length + tasks.done.length + tasks.left.length;
  return (
    <>
      <Part title={t(lang, 'progressWaiting')} count={waiting}
        empty={waiting ? undefined : t(lang, 'progressNothingWaiting')}>
        <Rows>
          {questions.map((row) => (
            <Row key={`question/${row.conversation}`} press={() => openConversation(row.conversation)}>
              <span className="block font-semibold">{row.title || t(lang, 'newConversation')}</span>
              <Muted>{joined(fill(t(lang, 'progressQuestions'), { n: row.count }), row.work, dateTime(lang, row.at))}</Muted>
            </Row>
          ))}
          {rights.map((row) => {
            const { conversation } = row;
            return (
              <Row key={`rights/${row.id}`} press={conversation ? () => openConversation(conversation) : undefined}>
                <span className="block font-semibold">{joined(t(lang, 'rightsRequest'), kindName(lang, row.kind))}</span>
                <span className="block">{row.reason}</span>
                <Muted>{dateTime(lang, row.at)}</Muted>
              </Row>
            );
          })}
          {parked.map((row) => (
            <Row key={`parked/${row.id}/${row.text}`}>
              <span className="block">{row.text}</span>
              <Muted>{joined(t(lang, 'progressParked'), row.date, row.refs.join(' '))}</Muted>
            </Row>
          ))}
        </Rows>
      </Part>
      <Part title={t(lang, 'progressRunning')} count={running.length}
        empty={running.length ? undefined : t(lang, 'progressNothingRunning')}>
        <Rows>{running.map((row, index) => <Session key={index} lang={lang} row={row} />)}</Rows>
      </Part>
      <Part title={t(lang, 'progressTasks')} count={taskCount} empty={taskCount ? undefined : t(lang, 'progressNoTasks')}>
        {taskGroups.map(([group, label]) => tasks[group].length > 0 && (
          <div key={group}>
            <h3 className="text-muted">{t(lang, label)} {tasks[group].length}</h3>
            <Rows>{tasks[group].map((task) => <TaskRow key={task.id} task={task} />)}</Rows>
          </div>
        ))}
      </Part>
      <Part title={t(lang, 'progressLanding')} count={landing.count}
        empty={landing.count || landing.running || landing.holds.length ? undefined : t(lang, 'progressNothingLanding')}>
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
      </Part>
    </>
  );
}

export function Progress({ lang, roomId, roomState, online, reads, report, openReport, openConversation,
  loadReport, latestReport, summary }: {
  lang: Language; roomId: string; roomState?: string; online: boolean; reads: ProgressReads;
  /** The report that is open. */
  report?: string; openReport: (name?: string) => void; openConversation: (id: string) => void;
  loadReport: ReportLoader;
  /** Shown, with the run's summary, when the server has no progress route. */
  latestReport?: string; summary?: RunSummary;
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

  // The rows are where they were left when an opened report is closed.
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = place.current; }, [reading]);

  function loadNear() {
    const box = list.current;
    // A failed page waits for its button.
    if (!box || !online || !settled || listed.more || !page?.next) return;
    if (box.scrollHeight - box.clientHeight - box.scrollTop <= NEAR_END) void more();
  }

  // A page that does not fill the list brings no scroll event.
  useEffect(loadNear, [reading, settled, online, page?.next]);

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
          <Parts lang={lang} data={progress} openConversation={openConversation} />
        </>
      )}
      {settled && (
        <Part title={t(lang, 'progressReports')} count={page && `${page.reports.length}${page.next ? '+' : ''}`}
          empty={page && !page.reports.length ? t(lang, 'noReport') : undefined}>
          {!page && !listed.failure && online && <p role="status">{t(lang, 'reportLoading')}</p>}
          <Rows>
            {page?.reports.map((row) => (
              <Row key={row.name} press={() => openReport(row.name)}>
                <span className="block font-semibold">{row.title}</span>
                <Muted>{dateTime(lang, row.at)}</Muted>
                <span className="line-clamp-3">{row.summary}</span>
              </Row>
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
        </Part>
      )}
    </div>
  );
}
