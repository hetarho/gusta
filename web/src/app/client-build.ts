import type { Attachment } from '../features/attach/image';

/** What the page hands to itself over a reload: the text being typed and its photos by key, and the view they are in. */
export type Handover = {
  view: { stream: string } | null;
  drafts: Record<string, string>;
  attachments: Record<string, Attachment[]>;
};
export type ClientBuild = ReturnType<typeof createClientBuild>;

/** Stands for the build of a server that names none: one from before servers told it. Its client takes no handover. */
export const UNNAMED_BUILD = 'unnamed';

/** Builds carrying this suffix can restore file drafts from session storage. */
export const FILE_DRAFT_BUILD_SUFFIX = ' file-drafts-v1';

const RELOADED_KEY = 'hyper:reloaded-for';
const HANDOVER_KEY = 'hyper:handover';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isAttachment = (value: unknown): value is Attachment =>
  isRecord(value) && typeof value.mediaType === 'string' && typeof value.data === 'string';

// Another build may have written it.
function readHandover(text: string | null): Handover | null {
  let value: unknown;
  try { value = JSON.parse(text ?? 'null'); } catch { return null; }
  if (!isRecord(value)) return null;
  const { view, drafts, attachments } = value;
  return {
    view: isRecord(view) && typeof view.stream === 'string' ? view as Handover['view'] : null,
    drafts: Object.fromEntries(Object.entries(isRecord(drafts) ? drafts : {})
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
    attachments: Object.fromEntries(Object.entries(isRecord(attachments) ? attachments : {})
      .map(([key, photos]) => [key, Array.isArray(photos) ? photos.filter(isAttachment) : []])),
  };
}

/**
 * The build of this client against the server's (WEB-47). `build` is null where the client was not built: nothing is
 * compared then. `storage` lives as long as the tab does. `reloaded` says that this page came by a reload.
 */
export function createClientBuild({ build, storage, reload, reloaded }: {
  build: string | null; storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined; reload: () => void; reloaded: boolean;
}) {
  // An external session's device keeps no note of a reload (WEB-31). A page that came by one just had its client from
  // the server, so the build it is told first is the one the reload was made for.
  let writes = true;
  let isFirst = true;
  let reloadedFor: string | undefined;

  function read(key: string) {
    try { return storage?.getItem(key) ?? null; } catch { return null; }
  }
  // The storage can be missing or full.
  function write(key: string, value: string) {
    try {
      storage?.setItem(key, value);
      return read(key) === value;
    } catch { return false; }
  }
  function remove(key: string) {
    try { storage?.removeItem(key); } catch { /* Nothing was written there. */ }
  }
  const forget = () => remove(HANDOVER_KEY);
  const hand = (handover: Handover) => write(HANDOVER_KEY, JSON.stringify(handover));

  return {
    known: build !== null,
    /**
     * The server's build the page is to be loaded again for: another one, and no reload was made for it. Takes every
     * answer about the session, also one that tells no build. `mayWrite` is false in an external session.
     */
    meet(server: string | undefined, mayWrite: boolean): string | undefined {
      if (isFirst && reloaded) reloadedFor = server;
      isFirst = false;
      writes = mayWrite;
      if (build === null || server === undefined) return undefined;
      if (server !== build) return (writes ? read(RELOADED_KEY) : reloadedFor) === server ? undefined : server;
      // The reload did its work. A later move to the same other build is a new one.
      if (writes) remove(RELOADED_KEY);
      reloadedFor = undefined;
      return undefined;
    },
    /** False when the device could not keep what is typed, or that this reload was made: then the page stays. */
    renew(server: string, handover?: Handover) {
      if (!writes) {
        reload();
        return true;
      }
      if (handover && !hand(handover)) return false;
      if (!write(RELOADED_KEY, server)) {
        if (handover) forget();
        return false;
      }
      reload();
      return true;
    },
    /** Replaces what was handed over: the page can still be typed in until the new one comes. */
    hand,
    handedOver: () => readHandover(read(HANDOVER_KEY)),
    forget,
  };
}
