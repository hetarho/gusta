// The choices of the Yammy sheet and what the start route takes and answers (WEB-28). No I/O here.
// @ts-expect-error The server's plain module, which imports nothing.
import { startsRun as startsTypedRun } from '../../../../src/yammy-command.mjs';
import type { Room, YammyNow } from '../../api/transport';

export const YAMMY_HOURS = [1, 2, 4, 8];
/** How long the sheet waits for the room's `setup` reply before it says that none came. */
export const SETUP_WAIT_MS = 60_000;

export type YammyChoices = { hours: number; level: string; text: string };
/** What the sheet takes from a `setup` reply: the scopes, and the project's saved scope and hours. */
export type YammySetup = { levels: string[]; level: string; hours: number };

/** A server that does not report the hours gets the first choice. */
export function savedHours(result: unknown) {
  const hours = Number((result as { yammyHours?: unknown } | null | undefined)?.yammyHours);
  return hours > 0 ? hours : YAMMY_HOURS[0]!;
}

/** The sheet of an external session, which reads no setting: every scope, the narrowest and shortest chosen. */
export const EXTERNAL_YAMMY: YammySetup = {
  levels: ['performance', 'quality', 'design', 'ux', 'product'], level: 'performance', hours: YAMMY_HOURS[0]!,
};

export function readYammySetup(result: unknown): YammySetup | undefined {
  const { levels, yammyLevel } = (result ?? {}) as { levels?: unknown; yammyLevel?: unknown };
  if (!Array.isArray(levels) || !levels.length || !levels.every((level) => typeof level === 'string')
    || typeof yammyLevel !== 'string') return undefined;
  return { levels, level: yammyLevel, hours: savedHours(result) };
}

export const hourChoices = (saved: number) => [...new Set([...YAMMY_HOURS, saved])].sort((a, b) => a - b);

/** What the start route takes. An empty text states no focus. */
export function startBody({ hours, level, text }: YammyChoices) {
  const focus = text.trim();
  return { hours, level, ...(focus ? { text: focus } : {}) };
}

const REFUSALS = { held: 'yammyHeld', working: 'yammyBusy', quota: 'yammyQuota' } as const;
/** The client's words for a refused start. Undefined: the server's own reason is shown. */
export function startRefusal(data: unknown) {
  const reason = (data as { reason?: unknown } | null | undefined)?.reason;
  return typeof reason === 'string' && Object.hasOwn(REFUSALS, reason) ? REFUSALS[reason as keyof typeof REFUSALS] : undefined;
}

/** The runs that work in the room. A server without `yammyRuns` names one at most, in `yammy`. */
export const runsOf = (room: Room | undefined): YammyNow[] => room?.yammyRuns ?? (room?.yammy ? [room.yammy] : []);

/** The run of the room that works in this conversation. */
export const runIn = (room: Room | undefined, conversation: string | undefined) =>
  runsOf(room).find((run) => run.conversation === conversation);

/** Whether the server starts a run for this message, in a conversation of its own: the turn of this one does not matter (WEB-28). */
export const startsRun = (text: string): boolean => startsTypedRun(text.trim());

const STEPS = {
  looking: 'yammyLooking', planning: 'yammyPlanning', sketching: 'yammySketching', showcase: 'yammyShowcase', asking: 'yammyAsking',
} as const;
/** The words of a step. Undefined for one that a newer server names. */
export const stepText = (step: string) => Object.hasOwn(STEPS, step) ? STEPS[step as keyof typeof STEPS] : undefined;
