// The orchestrator's model of each conversation of the lobby and of a room (HYPER-38): the requests and what the page
// knows of them. A key names one conversation, or the stream alone with a server that has one per place.
import { isTemporary, splitKey } from '../../api/conversations';
import { HttpError, lobbyStream, roomStream, routes, type Transport } from '../../api/transport';

export type SavedModel = {
  /** null when no tool can run now. */
  tool: string | null;
  /** null is automatic: the tool's own setting. */
  model: string | null;
  models: string[];
};
export type ModelChoice = {
  /** The server's last word. Missing until it was read. */
  saved?: SavedModel;
  /** The choice on its way to the server, already shown (HYPER-35). */
  pending?: { model: string | null };
  /** Why the last choice was taken back. '' when the server gave no reason. */
  error?: string;
};

function readSaved(data: unknown): SavedModel | undefined {
  const { tool, model, models } = (data ?? {}) as Record<string, unknown>;
  if ((tool !== null && typeof tool !== 'string') || (model !== null && typeof model !== 'string') || !Array.isArray(models)) {
    return undefined;
  }
  return { tool, model, models: models.filter((entry): entry is string => typeof entry === 'string') };
}

function pathOf(stream: string, choosing = false) {
  if (stream === lobbyStream) return (choosing ? routes.chooseLobbyModel : routes.lobbyModel).path;
  const id = stream.slice(roomStream('').length);
  return (choosing ? routes.chooseRoomModel : routes.roomModel).path.replace(':id', encodeURIComponent(id));
}

export function createModelChoices(transport: Transport, page: {
  get: () => Record<string, ModelChoice>;
  set: (choices: Record<string, ModelChoice>) => void;
  /** Says later whether the pairing that asked still holds. */
  held: () => () => boolean;
  unpair: () => void;
}) {
  // The latest request of a key. An earlier answer no longer counts.
  const reads = new Map<string, symbol>();
  const writes = new Map<string, symbol>();

  function patch(key: string, change: Partial<ModelChoice>) {
    page.set({ ...page.get(), [key]: { ...page.get()[key], ...change } });
  }

  function begin(requests: Map<string, symbol>, key: string) {
    const held = page.held();
    const request = Symbol();
    requests.set(key, request);
    return () => held() && requests.get(key) === request;
  }

  async function load(key: string) {
    const { stream, id } = splitKey(key);
    // The server does not have it yet, and it would answer for another conversation.
    if (isTemporary(id)) return;
    const latest = begin(reads, key);
    try {
      const query = id === undefined ? '' : `?conversation=${encodeURIComponent(id)}`;
      const saved = readSaved(await transport.get(pathOf(stream) + query));
      if (latest() && saved) patch(key, { saved });
    } catch (error) {
      // What was read before stays. The sheet says when nothing was.
      if (latest() && error instanceof HttpError && error.status === 401) page.unpair();
    }
  }

  return {
    load,
    // An event of a conversation that was never shown says nothing yet. The history replays old ones, so the server is asked.
    changed(key: string) {
      if (reads.has(key)) void load(key);
    },
    async choose(key: string, tool: string, model: string | null) {
      const { stream, id } = splitKey(key);
      const latest = begin(writes, key);
      patch(key, { pending: { model }, error: undefined });
      try {
        const saved = readSaved(await transport.post(pathOf(stream, true), { tool, model, conversation: id }));
        if (!latest()) return;
        // A read sent before the change must not bring the earlier choice back.
        reads.set(key, Symbol());
        patch(key, { pending: undefined, ...(saved ? { saved } : {}) });
        if (!saved) void load(key);
      } catch (error) {
        if (!latest()) return;
        const refused = error instanceof HttpError ? error : undefined;
        if (refused?.status === 401) return page.unpair();
        const reason = (refused?.data as { error?: unknown } | null | undefined)?.error;
        // A refusal for another tool or a gone model comes with the present state.
        const saved = readSaved(refused?.data);
        patch(key, { pending: undefined, error: typeof reason === 'string' ? reason : '', ...(saved ? { saved } : {}) });
        // A lost request may still have been saved.
        void load(key);
      }
    },
    dismiss(key: string) {
      if (page.get()[key]?.error !== undefined) patch(key, { error: undefined });
    },
    clear() {
      reads.clear();
      writes.clear();
    },
  };
}
