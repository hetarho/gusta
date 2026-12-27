// The server's agent tools and its updates of them (HYPER-51): `GET /api/tools` and the `tools` events.
import type { Answer } from './accounts';

const results = ['updated', 'current', 'failed', 'not-working'] as const;
/** The server's last update of a tool. `reason` is '' when it gave none. */
export type ToolUpdate = { at: string; result: typeof results[number]; reason: string };
export type Tool = {
  tool: string; installed: boolean;
  /** The version of the lobby's copy and of the rooms' copy. null: that copy could not be read. */
  service: string | null; project: string | null;
  /** null: the newest version could not be read, and the tool is never behind. */
  newest: string | null; behind: boolean; behindSince: string | null; last: ToolUpdate | null;
};
export type ToolsState = {
  /** With 'off' the server updates no tool by itself. */
  setting: 'on' | 'off'; running: boolean;
  /** An update asked in a lobby turn waits for that turn to end. */
  waiting: boolean; tools: Tool[];
};
/** The setting a ToolsState's `setting` is the saved value of. */
export const TOOLS_UPDATE_SETTING = 'hyper-tools-update';
export type ToolsActions = { load(): void; update(): Promise<Answer> };

const text = (value: unknown) => typeof value === 'string' && value ? value : null;

function readLast(data: unknown): ToolUpdate | null {
  const { at, result, reason } = (data ?? {}) as Record<string, unknown>;
  const known = results.find((entry) => entry === result);
  return known ? { at: text(at) ?? '', result: known, reason: text(reason) ?? '' } : null;
}

function readTool(data: unknown): Tool[] {
  const { tool, installed, service, project, newest, behind, behindSince, last } = (data ?? {}) as Record<string, unknown>;
  if (typeof tool !== 'string' || !tool) return [];
  return [{
    tool, installed: installed === true, service: text(service), project: text(project), newest: text(newest),
    behind: behind === true, behindSince: text(behindSince), last: readLast(last),
  }];
}

/** Undefined for what is no state of the tools. */
export function readTools(data: unknown): ToolsState | undefined {
  const { setting, running, waiting, tools } = (data ?? {}) as Record<string, unknown>;
  if (!Array.isArray(tools)) return undefined;
  return { setting: setting === 'off' ? 'off' : 'on', running: running === true, waiting: waiting === true, tools: tools.flatMap(readTool) };
}
