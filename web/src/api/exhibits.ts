// The sketches and showcases of a room as the control plane reads them: `GET /api/rooms/:id/exhibits` (WEB-53).
// The read changes nothing.
import { HttpError, routes, type Transport } from './transport';

export type ExhibitKind = 'sketch' | 'showcase';
/** Everything but `name` and `address` is what the session that made it wrote. */
export type ExhibitOption = {
  name: string;
  /** Its preview address, while it is served. */
  address?: string;
  /** Whether the room may frame that address. One that it may not offers Open alone. */
  framed: boolean;
  title?: string;
  approach?: string;
  strengths: string[];
  weaknesses: string[];
  recommended: boolean;
};
export type ExhibitTopic = {
  slug: string; title: string; day: string | null;
  /** The conversation that made it. Absent where none is recorded. */
  conversation?: string;
  options: ExhibitOption[];
  /** One working screen of a branch: a showcase of one option, with nothing to choose between. */
  single?: true;
  /** The name of the option that the planning agent of a Yammy run picked, provisionally. The topic still waits. */
  pick?: string;
  /** Of a sketch whose saved wireframes the server could not open a preview for: why, on one line (WEB-6). */
  unserved?: string;
};
export type PastExhibit = {
  slug: string; title: string; day: string | null;
  /** null when it was dropped. */
  chosen: string | null;
  dropped: boolean;
  /** Of a sketch with a chosen wireframe: whether a showcase of it exists. */
  showcase?: boolean;
};
export type ExhibitView = { waiting: ExhibitTopic[]; past: PastExhibit[] };
/** A sketch that is a preview only: no topic, not counted. */
export type UnsavedSketch = {
  slug: string; address: string; day: string | null;
  /** The conversation that serves it. Absent where none is recorded. */
  conversation?: string;
};
/** `unsaved` is absent in the answer of a server that does not list them. */
export type Exhibits = { sketch: ExhibitView & { unsaved?: UnsavedSketch[] }; showcase: ExhibitView };

/** `timeout`: the server gave up on its read. `detail`: the server's own words, '' when it gave none. */
export type ExhibitFailure = { timeout: boolean; detail: string };
export type ExhibitsAnswer = { exhibits: Exhibits } | { failure: ExhibitFailure };
export type ExhibitReads = { exhibits(roomId: string): Promise<ExhibitsAnswer> };

export const exhibitsPath = (roomId: string) => routes.roomExhibits.path.replace(':id', encodeURIComponent(roomId));

export type LinkedTopic = { kind: ExhibitKind; topic: string };

/** The view and the topic that an address of the room's Sketch or Showcase view names (WEB-6, WEB-64). */
export function linkedTopic(address: string, roomId: string): LinkedTopic | undefined {
  let url: URL;
  try { url = new URL(address, window.location.href); } catch { return undefined; }
  if (url.origin !== window.location.origin || url.pathname !== `/rooms/${encodeURIComponent(roomId)}`) return undefined;
  const [kind, topic] = [url.searchParams.get('view'), url.searchParams.get('topic')];
  return (kind === 'sketch' || kind === 'showcase') && topic ? { kind, topic } : undefined;
}

/** A conversation or Progress address in this room. */
export function linkedRoomView(address: string, roomId: string): { kind: 'chat'; conversation: string } | { kind: 'status' } | undefined {
  let url: URL;
  try { url = new URL(address, window.location.href); } catch { return undefined; }
  if (url.origin !== window.location.origin || url.pathname !== `/rooms/${encodeURIComponent(roomId)}`) return undefined;
  const view = url.searchParams.get('view');
  const conversation = url.searchParams.get('conversation');
  if (view === 'chat' && conversation) return { kind: 'chat', conversation };
  if (view === 'status' && url.searchParams.get('tab') === 'progress') return { kind: 'status' };
  return undefined;
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const texts = (value: unknown) => (Array.isArray(value) ? value.filter(isText) : []);
const textOr = <T>(value: unknown, other: T) => (isText(value) ? value : other);
const rows = <T>(value: unknown, read: (row: Record<string, unknown>) => T | undefined) =>
  (Array.isArray(value) ? value : []).flatMap((row) => (row && typeof row === 'object' ? read(row) ?? [] : []));

/**
 * Whether `address` is under one of `frames`, the sources the server lets its pages frame: `scheme://*.host[:port]`,
 * every label under a host of the preview channel.
 */
export function underFrameSource(address: string, frames: string[]): boolean {
  let url: URL;
  try { url = new URL(address); } catch { return false; }
  return frames.some((source) => {
    const [, scheme, host, port = ''] = /^(https?):\/\/\*\.([^:/*]+)(?::(\d+))?$/.exec(source) ?? [];
    return Boolean(host) && url.protocol === `${scheme}:` && url.port === port && url.hostname.endsWith(`.${host}`);
  });
}

const option = (frames: string[]) => (row: Record<string, unknown>): ExhibitOption | undefined => {
  if (!isText(row.name)) return undefined;
  return {
    name: row.name, strengths: texts(row.strengths), weaknesses: texts(row.weaknesses), recommended: row.recommended === true,
    framed: isText(row.address) && underFrameSource(row.address, frames),
    ...(isText(row.address) && { address: row.address }), ...(isText(row.title) && { title: row.title }),
    ...(isText(row.approach) && { approach: row.approach }),
  };
};

const topic = (frames: string[]) => (row: Record<string, unknown>): ExhibitTopic | undefined => {
  if (!isText(row.slug)) return undefined;
  return {
    slug: row.slug, title: textOr(row.title, row.slug), day: textOr(row.day, null), options: rows(row.options, option(frames)),
    ...(isText(row.conversation) && { conversation: row.conversation }), ...(row.single === true && { single: true as const }),
    ...(isText(row.pick) && { pick: row.pick }), ...(isText(row.unserved) && { unserved: row.unserved }),
  };
};

function past(row: Record<string, unknown>): PastExhibit | undefined {
  if (!isText(row.slug)) return undefined;
  return {
    slug: row.slug, title: textOr(row.title, row.slug), day: textOr(row.day, null), chosen: textOr(row.chosen, null),
    dropped: row.dropped === true, ...(typeof row.showcase === 'boolean' && { showcase: row.showcase }),
  };
}

function unsavedSketch(row: Record<string, unknown>): UnsavedSketch | undefined {
  if (!isText(row.slug) || !isText(row.address)) return undefined;
  return { slug: row.slug, address: row.address, day: textOr(row.day, null), ...(isText(row.conversation) && { conversation: row.conversation }) };
}

function view(value: unknown, frames: string[]): ExhibitView | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { waiting, past: chosen } = value as Record<string, unknown>;
  return { waiting: rows(waiting, topic(frames)), past: rows(chosen, past) };
}

/** undefined = not the server's answer. An answer that names no frame source frames nothing. */
export function readExhibits(data: unknown): Exhibits | undefined {
  const { sketch, showcase, frames } = (data ?? {}) as Record<string, unknown>;
  const sources = texts(frames);
  const [sketches, showcases] = [view(sketch, sources), view(showcase, sources)];
  if (!sketches || !showcases) return undefined;
  const { unsaved } = sketch as Record<string, unknown>;
  return { sketch: { ...sketches, ...(Array.isArray(unsaved) && { unsaved: rows(unsaved, unsavedSketch) }) }, showcase: showcases };
}

/** `refused`: takes a mark before a request; the returned call tells the page that the session was refused. */
export function createExhibitReads(transport: Transport, refused: () => () => void): ExhibitReads {
  return {
    async exhibits(roomId) {
      const refuse = refused();
      try {
        const exhibits = readExhibits(await transport.get(exhibitsPath(roomId)));
        return exhibits ? { exhibits } : { failure: { timeout: false, detail: '' } };
      } catch (error) {
        if (error instanceof HttpError && error.status === 401) refuse();
        const data = error instanceof HttpError ? error.data as { error?: unknown; reason?: unknown } | undefined : undefined;
        return { failure: { timeout: data?.reason === 'timeout', detail: typeof data?.error === 'string' ? data.error : '' } };
      }
    },
  };
}
