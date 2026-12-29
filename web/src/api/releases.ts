// The release line and record of a room (WEB-55): `GET /api/rooms/:id/releases` answers the newest release, the one that
// is published when it is another, what waits and one page of the releases. A field that is missing or of another type is
// never trusted. It only reads.
import { HttpError, routes, type Transport } from './transport';

/** `date`: YYMMDD. */
export type ReleaseName = { name: string; date: string };
/** `task`: T###, null for code that landed without a task. */
export type ReleaseEntry = { task: string | null; text: string };
export type Release = ReleaseName & { entries: ReleaseEntry[] };
export type ReleaseRecord = {
  /** null before the first release. */
  newest: ReleaseName | null;
  /** The release the hosted product is at, when that is not the newest. */
  published: ReleaseName | null;
  /** When the hosted version this answer was read for was published. null without one, or from a server that does not tell it. */
  publishedAt: string | null;
  waiting: ReleaseEntry[];
  /** Newest first, as far as they were read. */
  releases: Release[];
  /** What asks for the releases after these. null at the end. */
  next: string | null;
};

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined;
const text = (value: unknown) => typeof value === 'string' ? value : '';
const rows = <T>(value: unknown, read: (row: Fields) => T | undefined): T[] => Array.isArray(value)
  ? value.flatMap((entry) => { const row = fields(entry); return (row && read(row)) ?? []; }) : [];

function named(value: unknown): ReleaseName | null {
  const row = fields(value);
  return row && text(row.name) ? { name: text(row.name), date: text(row.date) } : null;
}
const entries = (value: unknown) => rows<ReleaseEntry>(value, (row) =>
  text(row.text) ? { task: text(row.task) || null, text: text(row.text) } : undefined);

/** 'none': the project has no release record. undefined: not an answer. */
export function readReleases(data: unknown): ReleaseRecord | 'none' | undefined {
  const answer = fields(data);
  if (!answer || typeof answer.record !== 'boolean') return undefined;
  if (!answer.record) return 'none';
  return {
    newest: named(answer.newest), published: named(answer.published), publishedAt: text(answer.publishedAt) || null,
    waiting: entries(answer.waiting),
    releases: rows(answer.releases, (row) => { const name = named(row); return name ? { ...name, entries: entries(row.entries) } : undefined; }),
    next: text(answer.next) || null,
  };
}

/**
 * A newly read first page over the record that is shown: the line and the waiting entries are the new ones. The older
 * releases that were loaded stay with their cursor while the page ends on one of them.
 */
export function refreshReleases(shown: ReleaseRecord | undefined, first: ReleaseRecord): ReleaseRecord {
  const last = first.releases.at(-1);
  const at = last && first.next ? shown?.releases.findIndex(({ name }) => name === last.name) ?? -1 : -1;
  const older = at < 0 ? [] : shown!.releases.slice(at + 1);
  return older.length ? { ...first, releases: [...first.releases, ...older], next: shown!.next } : first;
}

export function appendReleases(shown: ReleaseRecord, page: ReleaseRecord): ReleaseRecord {
  const names = new Set(shown.releases.map(({ name }) => name));
  return { ...shown, releases: [...shown.releases, ...page.releases.filter(({ name }) => !names.has(name))], next: page.next };
}

export const releasesPath = (roomId: string, before?: string) =>
  routes.roomReleases.path.replace(':id', encodeURIComponent(roomId)) + (before === undefined ? '' : `?before=${encodeURIComponent(before)}`);

/** `absent`: no record, no such room, or a server without the route: there is no line. */
export type ReleasesAnswer = { record: ReleaseRecord } | { absent: true } | { failure: { detail: string } };
export type ReleaseReads = { releases(roomId: string, before?: string): Promise<ReleasesAnswer> };

/** `refused`: takes a mark before a request; the returned call tells the page that the session was refused. */
export function createReleaseReads(transport: Transport, refused: () => () => void): ReleaseReads {
  return {
    async releases(roomId, before) {
      const refuse = refused();
      try {
        const record = readReleases(await transport.get(releasesPath(roomId, before)));
        return record === 'none' ? { absent: true } : record ? { record } : { failure: { detail: '' } };
      } catch (error) {
        if (!(error instanceof HttpError)) return { failure: { detail: '' } };
        if (error.status === 401) refuse();
        if (error.status === 404) return { absent: true };
        const said = (error.data as { error?: unknown } | undefined)?.error;
        return { failure: { detail: typeof said === 'string' ? said : '' } };
      }
    },
  };
}
