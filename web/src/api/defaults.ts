// A room's learned defaults and candidates (WEB-56, ARCH-39): the card of a conversation and the menu's sheet read and
// change them through `/api/rooms/:id/defaults`. A press is applied by the server at once, without a message.
import contract from '@contract';
import type { Answer } from './accounts';
import { readAsked, type AskedDefault } from './asked.ts';
import type { Transport } from './transport';

export { readAsked, type AskedDefault };

export type LearnedScope = 'project' | 'global';
/** `at`: the day of the confirmation, YYYY-MM-DD. */
export type LearnedDefault = { id: string; line: string; scope: LearnedScope; at: string };
/** `asked`: the conversation whose card waits for the answer. */
export type Candidate = AskedDefault & { counted: number; asked: string | null };
/** `conversations`: how many a candidate counts before it is asked about. `told`: the closed line of an answered card. */
export type LearnedStyle = { kept: { line: string; at: string } | null; waiting: { line: string; asked: string } | null };
export type LearnedList = { defaults: LearnedDefault[]; candidates: Candidate[]; conversations: number; told?: string; style?: LearnedStyle };

export type DefaultActions = {
  keepStyle: (project: string) => Promise<Answer<LearnedList>>;
  refuseStyle: (project: string) => Promise<Answer<LearnedList>>;
  removeStyle: (project: string) => Promise<Answer<LearnedList>>;
  list: (project: string) => Promise<Answer<LearnedList>>;
  confirm: (project: string, id: string, scope: LearnedScope) => Promise<Answer<LearnedList>>;
  refuse: (project: string, id: string) => Promise<Answer<LearnedList>>;
  remove: (project: string, id: string) => Promise<Answer<LearnedList>>;
};

export const defaultsPath = (project: string) => contract.routes.roomDefaults.path.replace(':id', encodeURIComponent(project));

const text = (value: unknown) => typeof value === 'string' ? value : '';
const scopes: readonly string[] = contract.learnedScopes;

export function readLearnedList(data: unknown): LearnedList | undefined {
  const { defaults, candidates, conversations, told, style } = (data ?? {}) as Record<string, unknown>;
  if (!Array.isArray(defaults) || !Array.isArray(candidates)) return undefined;
  return {
    defaults: defaults.flatMap((item) => {
      const row = readAsked(item);
      const { scope, at } = (item ?? {}) as Record<string, unknown>;
      return row && scopes.includes(scope as string) ? [{ id: row.id, line: row.line, scope: scope as LearnedScope, at: text(at) }] : [];
    }),
    candidates: candidates.flatMap((item) => {
      const row = readAsked(item);
      const { counted, asked } = (item ?? {}) as Record<string, unknown>;
      return row ? [{ ...row, counted: typeof counted === 'number' ? counted : row.days.length, asked: text(asked) || null }] : [];
    }),
    conversations: typeof conversations === 'number' ? conversations : 0,
    ...(text(told) && { told: text(told) }),
    ...(style && typeof style === 'object' ? { style: (() => {
      const value = style as Record<string, unknown>;
      const kept = value.kept as Record<string, unknown> | null;
      const waiting = value.waiting as Record<string, unknown> | null;
      return { kept: kept && text(kept.line) ? { line: text(kept.line), at: text(kept.at) } : null,
        waiting: waiting && text(waiting.line) && text(waiting.asked) ? { line: text(waiting.line), asked: text(waiting.asked) } : null };
    })() } : {}),
  };
}

/** `ask` turns a request into an answer or a refusal with the server's reason, as the store does for every route. */
export function createDefaultActions(transport: Pick<Transport, 'get' | 'post'>,
  ask: <T>(request: () => Promise<unknown>, read: (data: unknown) => T | undefined) => Promise<Answer<T>>): DefaultActions {
  const change = (project: string, body: { action: string; id?: string; scope?: LearnedScope }) =>
    ask(() => transport.post(defaultsPath(project), body), readLearnedList);
  return {
    keepStyle: (project) => change(project, { action: 'keepStyle' }),
    refuseStyle: (project) => change(project, { action: 'refuseStyle' }),
    removeStyle: (project) => change(project, { action: 'removeStyle' }),
    list: (project) => ask(() => transport.get(defaultsPath(project)), readLearnedList),
    confirm: (project, id, scope) => change(project, { action: 'confirm', id, scope }),
    refuse: (project, id) => change(project, { action: 'refuse', id }),
    remove: (project, id) => change(project, { action: 'remove', id }),
  };
}
