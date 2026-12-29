// The choices of the Yammy sheet and what the start route takes and answers (WEB-28). No I/O here.
import type { Room } from '../../api/transport';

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

/** The run that works in the room, when it works in this conversation. */
export const runIn = (room: Room | undefined, conversation: string | undefined) =>
  room?.yammy && room.yammy.conversation === conversation ? room.yammy : undefined;

// The words by which the server tells a request about a saved candidate from the start of a run (src/web-yammy.mjs).
const CANDIDATE = /\bcandidates?\b|후보/iu, CANDIDATE_ID = /\byammy[:/]\S/iu;
const CHOOSES = /\b(?:show|list|open|choose|pick|select|apply|adopt|drop|discard|compare)\b|보기|보여|목록|선택|골라|고르|고를|고른|반영|적용|채택|버려|비교|열어/iu;
const CHOICE_ALONE = /^(?:show|list|choose|pick|select|apply|adopt|choices|보기|목록|선택|반영)(?:[\s,#]+(?:all|\d+번?|[0-9a-f]{7,40}))*$/iu;
/** Whether the server starts a run for this message, in a conversation of its own: the turn of this one does not matter (WEB-28). */
export function startsRun(text: string) {
  const [command, rest = ''] = /^\/gusta-yammy(?:\s+([^]*))?$/u.exec(text.trim()) ?? [];
  return command !== undefined && !(CANDIDATE_ID.test(rest) || (CANDIDATE.test(rest) && CHOOSES.test(rest)) || CHOICE_ALONE.test(rest));
}

const STEPS = {
  looking: 'yammyLooking', planning: 'yammyPlanning', sketching: 'yammySketching', showcase: 'yammyShowcase', asking: 'yammyAsking',
} as const;
/** The words of a step. Undefined for one that a newer server names. */
export const stepText = (step: string) => Object.hasOwn(STEPS, step) ? STEPS[step as keyof typeof STEPS] : undefined;
