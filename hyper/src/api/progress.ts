// A room's progress and reports (HYPER-42): `GET /api/rooms/:id/progress` and `GET /api/rooms/:id/reports`. A field that
// is missing or of another type is never trusted: the value is left out, or the row without what names it.
import { routes } from './transport';

// The words of the contract's progressKinds and landingHolds.
const kinds = ['loop', 'scout', 'worker', 'reviewer', 'session'] as const;
const holdReasons = ['checks-failed', 'conflict', 'acceptance', 'session-working', 'session-ended', 'not-started',
  'waiting-pr', 'waiting-push', 'unknown'] as const;

export type ProgressKind = typeof kinds[number];
export type HoldReason = typeof holdReasons[number];
export type ProgressQuestion = { conversation: string; title: string; at: string; count: number; work: string | null };
export type ProgressRights = { id: string; conversation: string | null; kind: string; reason: string; at: string };
export type ProgressParked = { id: string; date: string; refs: string[]; text: string };
export type ProgressSession = {
  kind: ProgressKind; tag: string | null; task: string | null; question: string | null; tool: string | null;
  model: string | null; startedAt: string | null; seenAt: string | null;
};
export type ProgressTask = { id: string; title: string | null };
export type LandingHold = { reason: HoldReason; tag: string | null; detail: string | null };
export type Progress = {
  at: string;
  waiting: { questions: ProgressQuestion[]; rights: ProgressRights[]; parked: ProgressParked[] };
  running: ProgressSession[];
  tasks: { working: ProgressTask[]; done: ProgressTask[]; left: ProgressTask[] };
  landing: { count: number; running: 'check' | 'landing' | null; tag: string | null; holds: LandingHold[] };
};
export type ReportRow = { name: string; title: string; at: string; summary: string };
export type ReportPage = { reports: ReportRow[]; next: string | null };

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined;
const rows = <T>(value: unknown, read: (row: Fields) => T | undefined): T[] => Array.isArray(value)
  ? value.flatMap((entry) => { const row = fields(entry); return (row && read(row)) ?? []; }) : [];
const text = (value: unknown) => typeof value === 'string' ? value : '';
const optional = (value: unknown) => typeof value === 'string' && value ? value : null;

const task = ({ id, title }: Fields): ProgressTask | undefined =>
  text(id) ? { id: text(id), title: optional(title) } : undefined;

export function readProgress(data: unknown): Progress | undefined {
  const answer = fields(data);
  const [waiting, running, tasks, landing] = ['waiting', 'running', 'tasks', 'landing'].map((key) => fields(answer?.[key]));
  if (!answer || !waiting || !running || !tasks || !landing) return undefined;
  return {
    at: text(answer.at),
    waiting: {
      questions: rows(waiting.questions, ({ conversation, title, at, count, work }) => text(conversation) ? {
        conversation: text(conversation), title: text(title), at: text(at),
        count: typeof count === 'number' && count > 0 ? count : 1, work: optional(work),
      } : undefined),
      rights: rows(waiting.rights, ({ id, conversation, kind, reason, at }) => text(id) ? {
        id: text(id), conversation: optional(conversation), kind: text(kind), reason: text(reason), at: text(at),
      } : undefined),
      parked: rows(waiting.parked, ({ id, date, refs, text: words }) => text(words) ? {
        id: text(id), date: text(date), text: text(words),
        refs: Array.isArray(refs) ? refs.filter((ref): ref is string => typeof ref === 'string') : [],
      } : undefined),
    },
    running: rows(running.sessions, (row) => ({
      kind: kinds.find((kind) => kind === row.kind) ?? 'session', tag: optional(row.tag), task: optional(row.task),
      question: optional(row.question), tool: optional(row.tool), model: optional(row.model),
      startedAt: optional(row.startedAt), seenAt: optional(row.seenAt),
    })),
    tasks: { working: rows(tasks.working, task), done: rows(tasks.done, task), left: rows(tasks.left, task) },
    landing: {
      count: typeof landing.count === 'number' && landing.count > 0 ? landing.count : 0,
      running: landing.running === 'check' || landing.running === 'landing' ? landing.running : null,
      tag: optional(landing.tag),
      holds: rows(landing.holds, ({ reason, tag, detail }) => ({
        reason: holdReasons.find((known) => known === reason) ?? 'unknown', tag: optional(tag), detail: optional(detail),
      })),
    },
  };
}

export function readReportPage(data: unknown): ReportPage | undefined {
  const answer = fields(data);
  if (!answer || !Array.isArray(answer.reports)) return undefined;
  return {
    reports: rows(answer.reports, ({ name, title, at, summary }) => text(name)
      ? { name: text(name), title: text(title) || text(name), at: text(at), summary: text(summary) } : undefined),
    next: optional(answer.next),
  };
}

/**
 * A newly read first page over the rows that are shown. The older rows that were loaded stay, with their cursor. When the
 * page shares no report with them, reports can lie between the two: the page stands alone.
 */
export function refreshReports(shown: ReportPage | undefined, first: ReportPage): ReportPage {
  const last = first.reports.at(-1);
  if (!shown || !first.next || !last) return first;
  const names = new Set(first.reports.map(({ name }) => name));
  if (!shown.reports.some(({ name }) => names.has(name))) return first;
  // The order of the server's cursor.
  const cursor = ({ at, name }: ReportRow) => `${at}~${name}`;
  const older = shown.reports.filter((row) => !names.has(row.name) && cursor(row) < cursor(last));
  return older.length ? { reports: [...first.reports, ...older], next: shown.next } : first;
}

export function appendReports(shown: ReportPage, page: ReportPage): ReportPage {
  const names = new Set(shown.reports.map(({ name }) => name));
  return { reports: [...shown.reports, ...page.reports.filter(({ name }) => !names.has(name))], next: page.next };
}

const roomPath = (path: string, roomId: string) => path.replace(':id', encodeURIComponent(roomId));
export const progressPath = (roomId: string) => roomPath(routes.roomProgress.path, roomId);
export const reportsPath = (roomId: string, before?: string) =>
  roomPath(routes.roomReports.path, roomId) + (before === undefined ? '' : `?before=${encodeURIComponent(before)}`);
