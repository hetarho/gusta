// The requests of a room's Progress view (HYPER-42). They only read. Nothing here runs while the view is closed.
import {
  progressPath, readProgress, readReportPage, reportsPath, type Progress, type ReportPage,
} from '../../api/progress';
import { HttpError, type Transport } from '../../api/transport';

/** `timeout`: the server gave up on its read. `detail`: the server's own words, '' when it gave none. */
export type ReadFailure = { timeout: boolean; detail: string };
export type ProgressAnswer = { progress: Progress } | { unsupported: true } | { failure: ReadFailure };
export type ReportsAnswer = { page: ReportPage } | { failure: ReadFailure };
export type ProgressReads = {
  progress(roomId: string): Promise<ProgressAnswer>;
  reports(roomId: string, before?: string): Promise<ReportsAnswer>;
};

function failureOf(error: unknown): ReadFailure {
  const data = error instanceof HttpError ? error.data as { error?: unknown; reason?: unknown } | undefined : undefined;
  return { timeout: data?.reason === 'timeout', detail: typeof data?.error === 'string' ? data.error : '' };
}

/** `refused`: takes a mark before a request; the returned call tells the page that the session was refused. */
export function createProgressReads(transport: Transport, refused: () => () => void): ProgressReads {
  async function read<T>(path: string, parse: (data: unknown) => T | undefined) {
    const refuse = refused();
    try {
      const value = parse(await transport.get(path));
      return value === undefined ? { failure: failureOf(undefined) } : { value };
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) refuse();
      return { failure: failureOf(error), status: error instanceof HttpError ? error.status : undefined };
    }
  }
  return {
    async progress(roomId) {
      const { value, failure, status } = await read(progressPath(roomId), readProgress);
      if (value) return { progress: value };
      // A server without the route answers it as any address it does not know.
      return status === 404 ? { unsupported: true } : { failure: failure! };
    },
    async reports(roomId, before) {
      const { value, failure } = await read(reportsPath(roomId, before), readReportPage);
      return value ? { page: value } : { failure: failure! };
    },
  };
}
