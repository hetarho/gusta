// The orchestrator's model of the lobby and of each room (HYPER-38): the requests and what the page knows of them.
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
  // The latest request of a stream. An earlier answer no longer counts.
  const reads = new Map<string, symbol>();
  const writes = new Map<string, symbol>();

  function patch(stream: string, change: Partial<ModelChoice>) {
    page.set({ ...page.get(), [stream]: { ...page.get()[stream], ...change } });
  }

  function begin(requests: Map<string, symbol>, stream: string) {
    const held = page.held();
    const request = Symbol();
    requests.set(stream, request);
    return () => held() && requests.get(stream) === request;
  }

  async function load(stream: string) {
    const latest = begin(reads, stream);
    try {
      const saved = readSaved(await transport.get(pathOf(stream)));
      if (latest() && saved) patch(stream, { saved });
    } catch (error) {
      // What was read before stays. The sheet says when nothing was.
      if (latest() && error instanceof HttpError && error.status === 401) page.unpair();
    }
  }

  return {
    load,
    // An event of a stream that was never opened says nothing yet. The history replays old ones, so the server is asked.
    changed(stream: string) {
      if (reads.has(stream)) void load(stream);
    },
    async choose(stream: string, tool: string, model: string | null) {
      const latest = begin(writes, stream);
      patch(stream, { pending: { model }, error: undefined });
      try {
        const saved = readSaved(await transport.post(pathOf(stream, true), { tool, model }));
        if (!latest()) return;
        // A read sent before the change must not bring the earlier choice back.
        reads.set(stream, Symbol());
        patch(stream, { pending: undefined, ...(saved ? { saved } : {}) });
        if (!saved) void load(stream);
      } catch (error) {
        if (!latest()) return;
        const refused = error instanceof HttpError ? error : undefined;
        if (refused?.status === 401) return page.unpair();
        const reason = (refused?.data as { error?: unknown } | null | undefined)?.error;
        // A refusal for another tool or a gone model comes with the present state.
        const saved = readSaved(refused?.data);
        patch(stream, { pending: undefined, error: typeof reason === 'string' ? reason : '', ...(saved ? { saved } : {}) });
        // A lost request may still have been saved.
        void load(stream);
      }
    },
    dismiss(stream: string) {
      if (page.get()[stream]?.error !== undefined) patch(stream, { error: undefined });
    },
    clear() {
      reads.clear();
      writes.clear();
    },
  };
}
