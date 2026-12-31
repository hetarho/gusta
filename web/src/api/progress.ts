// What Progress shows of a room (WEB-54): `GET /api/rooms/:id/progress` answers the tasks that no session holds by
// lane, the proposals without a choice and the sessions at work, and `GET /api/rooms/:id/reports` its reports. A field that is missing
// or of another type is never trusted: the value is left out, or the row without what names it. They only read.
import { HttpError, routes, type Transport } from './transport';

// The words of the contract's progressKinds.
const kinds = ['loop', 'scout', 'worker', 'reviewer', 'session'] as const;

export type SessionKind = typeof kinds[number];
// The words of the contract's ProgressState. `waiting`: for another task.
const states = ['ready', 'files', 'waiting', 'blocked'] as const;
export type ProgressState = typeof states[number];
/** `tag`: the session whose files the task waits for, in the state `files`. */
export type RecordTask = { id: string; title: string; state: ProgressState | null; tag: string | null };
/** A null `lane` holds the tasks without one. A null `ready` is a count that the read did not give. */
export type RecordLane = { lane: string | null; free: number; ready: number | null; tasks: RecordTask[] };
/** A Yammy candidate without a choice. */
export type RecordProposal = { id: string; title: string };
export type RecordSession = {
  kind: SessionKind; tag: string | null; task: string | null; question: string | null; tool: string | null;
  model: string | null; startedAt: string | null; seenAt: string | null; reserved: number | null; finished: number | null;
};
export type RoomRecord = {
  remaining: number | null; free: number | null; ready: number | null; lanes: RecordLane[];
  proposals: RecordProposal[]; sessions: RecordSession[];
};
export type ReportRow = { name: string; title: string; at: string; summary: string };
/** `count`: every report of the room, null from a server that does not say. */
export type ReportPage = { count: number | null; reports: ReportRow[]; next: string | null };
export const workPhases = ['implementation', 'review', 'integration', 'verification', 'waiting', 'search'] as const;
export type WorkRow = {
  conversation: string | null; title: string | null; finished: number | null; total: number | null;
  phase: typeof workPhases[number] | null; startedAt: string | null;
};

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined;
const rows = <T>(value: unknown, read: (row: Fields) => T | undefined): T[] => Array.isArray(value)
  ? value.flatMap((entry) => { const row = fields(entry); return (row && read(row)) ?? []; }) : [];
const text = (value: unknown) => typeof value === 'string' ? value : '';
const optional = (value: unknown) => typeof value === 'string' && value ? value : null;
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const count = (value: unknown) => isCount(value) ? value : null;
const state = (value: unknown) => states.find((name) => name === value) ?? null;

export function readRecord(data: unknown): RoomRecord | undefined {
  const answer = fields(data);
  const running = fields(answer?.running);
  if (!answer || !running) return undefined;
  return {
    remaining: count(answer.remaining), free: count(answer.free), ready: count(answer.ready),
    // The order is the server's: the screen sorts nothing. A lane without `free` is an older server's, which lists the
    // tasks that sessions hold too.
    lanes: rows(answer.lanes, (row) => (row.lane === null || optional(row.lane)) && isCount(row.free) ? {
      lane: optional(row.lane), free: row.free, ready: count(row.ready),
      tasks: rows(row.tasks, (task) => text(task.id)
        ? { id: text(task.id), title: text(task.title), state: state(task.state), tag: optional(task.tag) } : undefined),
    } : undefined),
    // A sketch and a comparison stand in their own views (WEB-53).
    proposals: rows(answer.proposals, ({ kind, id, title }) => kind === 'yammy' && text(id)
      ? { id: text(id), title: text(title) || text(id) } : undefined),
    sessions: rows(running.sessions, (row) => ({
      kind: kinds.find((kind) => kind === row.kind) ?? 'session', tag: optional(row.tag), task: optional(row.task),
      question: optional(row.question), tool: optional(row.tool), model: optional(row.model),
      startedAt: optional(row.startedAt), seenAt: optional(row.seenAt), reserved: count(row.reserved), finished: count(row.finished),
    })),
  };
}

export function readReportPage(data: unknown): ReportPage | undefined {
  const answer = fields(data);
  if (!answer || !Array.isArray(answer.reports)) return undefined;
  return {
    count: count(answer.count),
    reports: rows(answer.reports, ({ name, title, at, summary }) => text(name)
      ? { name: text(name), title: text(title) || text(name), at: text(at), summary: text(summary) } : undefined),
    next: optional(answer.next),
  };
}

/** A malformed row is not work; null fields are valid when the server does not know them. */
export function readWork(data: unknown): WorkRow[] | undefined {
  const answer = fields(data);
  if (!answer || !Array.isArray(answer.work)) return undefined;
  const nullableText = (value: unknown) => value === null || typeof value === 'string';
  const nullableCount = (value: unknown) => value === null || isCount(value);
  return rows(answer.work, (row) => {
    if (!nullableText(row.conversation) || !nullableText(row.title) || !nullableText(row.startedAt)
      || !nullableCount(row.finished) || !nullableCount(row.total)
      || !(row.phase === null || workPhases.some((phase) => phase === row.phase))) return undefined;
    return row as WorkRow;
  });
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
  return older.length ? { ...first, reports: [...first.reports, ...older], next: shown.next } : first;
}

export function appendReports(shown: ReportPage, page: ReportPage): ReportPage {
  const names = new Set(shown.reports.map(({ name }) => name));
  return { ...shown, reports: [...shown.reports, ...page.reports.filter(({ name }) => !names.has(name))], next: page.next };
}

const roomPath = (path: string, roomId: string) => path.replace(':id', encodeURIComponent(roomId));
export const progressPath = (roomId: string) => roomPath(routes.roomProgress.path, roomId);
export const workPath = (roomId: string) => roomPath(routes.roomWork.path, roomId);
export const reportsPath = (roomId: string, before?: string) =>
  roomPath(routes.roomReports.path, roomId) + (before === undefined ? '' : `?before=${encodeURIComponent(before)}`);

/** `timeout`: the server gave up on its read. `detail`: the server's own words, '' when it gave none. */
export type ReadFailure = { timeout: boolean; detail: string };
/** `absent`: the server has no such route or no such room, so there is nothing to list. */
export type RecordAnswer = { record: RoomRecord } | { absent: true } | { failure: ReadFailure };
export type ReportsAnswer = { page: ReportPage } | { absent: true } | { failure: ReadFailure };
export type WorkAnswer = { work: WorkRow[] } | { absent: true } | { failure: ReadFailure };
export type RecordReads = {
  progress(roomId: string): Promise<RecordAnswer>;
  reports(roomId: string, before?: string): Promise<ReportsAnswer>;
};
export type WorkRead = (roomId: string) => Promise<WorkAnswer>;

function failureOf(error: unknown): ReadFailure {
  const data = error instanceof HttpError ? error.data as { error?: unknown; reason?: unknown } | undefined : undefined;
  return { timeout: data?.reason === 'timeout', detail: typeof data?.error === 'string' ? data.error : '' };
}

/** `refused`: takes a mark before a request; the returned call tells the page that the session was refused. */
export function createRecordReads(transport: Transport, refused: () => () => void): RecordReads & { work: WorkRead } {
  async function read<T>(path: string, parse: (data: unknown) => T | undefined) {
    const refuse = refused();
    try {
      const value = parse(await transport.get(path));
      return value === undefined ? { failure: failureOf(undefined) } : { value };
    } catch (error) {
      if (!(error instanceof HttpError)) return { failure: failureOf(error) };
      if (error.status === 401) refuse();
      return error.status === 404 ? { absent: true as const } : { failure: failureOf(error) };
    }
  }
  return {
    async progress(roomId) {
      const { value, ...rest } = await read(progressPath(roomId), readRecord);
      return value ? { record: value } : rest as RecordAnswer;
    },
    async reports(roomId, before) {
      const { value, ...rest } = await read(reportsPath(roomId, before), readReportPage);
      return value ? { page: value } : rest as ReportsAnswer;
    },
    async work(roomId) {
      const { value, ...rest } = await read(workPath(roomId), readWork);
      return value ? { work: value } : rest as WorkAnswer;
    },
  };
}
