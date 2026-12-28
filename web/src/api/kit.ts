// A project's GUSTA beside the server's, and its install or update (HYPER-46). A field that is missing or of another type
// is never trusted.
import { routes, type Room } from './transport';

const states = ['current', 'missing', 'older', 'newer'] as const;
const changes = ['idle', 'running', 'done', 'failed'] as const;

export type KitState = { state: typeof states[number]; installed: string; server: string };
/** The state that holds a room: it starts nothing new. */
export type HeldKit = KitState & { state: 'missing' | 'older' };
export type KitChange = {
  state: typeof changes[number]; action: 'install' | 'update'; from: string; to: string;
  /** `done`: the commit with GUSTA's own files, whether it was published, and the line of Git when the remote refused it. */
  commit: string; publish: string; publishDetail: string;
  /** `done`: what the land branch got when the folder is on another one, and why it did not. */
  land: string; landDetail: string;
  /** `committed` in `land`: the same as `publish` and `publishDetail`, for the land branch's own commit. */
  landPublish: string; landPublishDetail: string;
  /** `failed`: the reason in the owner's words. */
  error: string;
  /** The tool it installs GUSTA for beside what the project has. '' when it is the project's own install or update. */
  tool: string;
};
/** A conversation whose message was refused because the project has no GUSTA for its tool, and the install of it. */
export type ToolKit = { tool: string; starting?: boolean; refusal?: true | string };

const fields = (value: unknown) => (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
const text = (value: unknown) => typeof value === 'string' ? value : '';

/** The state the server tells with a room. Undefined while it is not known. */
export function kitOf(room?: Room): KitState | undefined {
  const { state, installed, server } = fields((room as { kit?: unknown } | undefined)?.kit);
  const known = states.find((entry) => entry === state);
  return known && { state: known, installed: text(installed), server: text(server) };
}

export function heldKit(room?: Room) {
  const kit = kitOf(room);
  return kit?.state === 'missing' || kit?.state === 'older' ? kit as HeldKit : undefined;
}

export function readKitChange(data: unknown): KitChange | undefined {
  const {
    state, action, from, to, commit, publish, publishDetail, land, landDetail, landPublish, landPublishDetail, error, tool,
  } = fields(data);
  const known = changes.find((entry) => entry === state);
  return known && {
    state: known, action: action === 'update' ? 'update' : 'install', from: text(from), to: text(to),
    commit: text(commit), publish: text(publish), publishDetail: text(publishDetail),
    land: text(land), landDetail: text(landDetail), landPublish: text(landPublish), landPublishDetail: text(landPublishDetail),
    error: text(error), tool: text(tool),
  };
}

/** The tool that a refused message names: the project has no GUSTA for it. */
export function lackedTool(data: unknown) {
  const { reason, tool } = fields(data);
  return reason === 'tool-kit' ? text(tool) || undefined : undefined;
}

/** The read and the press share their path. */
export const kitPath = (roomId: string) => routes.roomKit.path.replace(':id', encodeURIComponent(roomId));
