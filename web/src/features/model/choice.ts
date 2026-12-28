// The orchestrator's tool and model of each conversation of the lobby and of a room (HYPER-38): the requests and what
// the page knows of them. A key names one conversation, or the stream alone with a server that has one per place.
import { isTemporary, splitKey } from '../../api/conversations';
import { HttpError, lobbyStream, roomStream, routes, type Transport } from '../../api/transport';

export type ToolState = {
  tool: string;
  available: boolean;
  /** Why it cannot run here, one of the contract's toolReasons. */
  reason: string | null;
  /** In a room: whether the project has GUSTA for the tool (HYPER-46). Missing with a server that does not say. */
  kit?: boolean;
};
export type SavedModel = {
  /** The tool of the conversation, the chosen one at once. null when no tool can run now. */
  tool: string | null;
  /** The tool the owner chose. null is automatic. */
  choice: string | null;
  /** Missing with a server that offers no choice of tool. */
  tools?: ToolState[];
  /** null is automatic: the tool's own setting. */
  model: string | null;
  models: string[];
  /** What is shown for a model, with its version. A model without a name stands as it is. */
  names?: Record<string, string>;
  /** The model of the last turn since the server started, and what is shown for it. */
  ran?: { model: string; name: string };
};
export type ModelChoice = {
  /** The server's last word. Missing until it was read. */
  saved?: SavedModel;
  /** The choice on its way to the server, already shown (HYPER-35). Without a model it is one of the tool. */
  pending?: { tool: string | null; model?: string | null };
  /** Why the last choice was taken back. '' when the server gave no reason. */
  error?: string;
};

function readTools(tools: unknown[]): ToolState[] {
  return tools.flatMap((entry) => {
    const { tool, available, reason, kit } = (entry ?? {}) as Record<string, unknown>;
    if (typeof tool !== 'string') return [];
    return [{ tool, available: available === true, reason: typeof reason === 'string' ? reason : null,
      ...(typeof kit === 'boolean' ? { kit } : {}) }];
  });
}

function readNames(names: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(names ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

function readRan(ran: unknown): SavedModel['ran'] {
  const { model, name } = (ran ?? {}) as Record<string, unknown>;
  return typeof model === 'string' && typeof name === 'string' ? { model, name } : undefined;
}

function readSaved(data: unknown): SavedModel | undefined {
  const { tool, model, models, choice, tools, names, ran } = (data ?? {}) as Record<string, unknown>;
  if ((tool !== null && typeof tool !== 'string') || (model !== null && typeof model !== 'string') || !Array.isArray(models)) {
    return undefined;
  }
  const chosen = (choice as { tool?: unknown } | null | undefined)?.tool;
  return {
    tool, model, models: models.filter((entry): entry is string => typeof entry === 'string'),
    choice: typeof chosen === 'string' ? chosen : null,
    ...(Array.isArray(tools) ? { tools: readTools(tools) } : {}),
    names: readNames(names),
    ran: readRan(ran),
  };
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
    /** Without a model the choice is of the tool, and null is automatic. A model is chosen for the tool that runs. */
    async choose(key: string, tool: string | null, model?: string | null) {
      const { stream, id } = splitKey(key);
      const latest = begin(writes, key);
      patch(key, { pending: { tool, model }, error: undefined });
      const change = model === undefined ? { choice: { tool } } : { tool, model };
      try {
        const saved = readSaved(await transport.post(pathOf(stream, true), { ...change, conversation: id }));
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
