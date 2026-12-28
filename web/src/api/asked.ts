// The candidate an answer asks about (HYPER-56). This module imports nothing, so the reducer of a conversation that reads
// it stays loadable without the bundler.

/** `days` are those of the counted conversations, YYYY-MM-DD. */
export type AskedDefault = { id: string; line: string; days: string[] };

export function readAsked(data: unknown): AskedDefault | undefined {
  const { id, line, days } = (data ?? {}) as Record<string, unknown>;
  if (typeof id !== 'string' || !id || typeof line !== 'string' || !line) return undefined;
  return { id, line, days: Array.isArray(days) ? days.filter((day): day is string => typeof day === 'string') : [] };
}
