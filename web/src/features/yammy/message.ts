// The choices of the Yammy sheet and what the start route takes and answers (WEB-28). No I/O here.
// @ts-expect-error The server's plain module, which imports nothing.
import { startsRun as startsTypedRun } from '../../../../src/yammy-command.mjs';
import type { Room, YammyNow, YammyProposalState } from '../../api/transport';
import { fill, t, type Language } from '../../i18n/strings';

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

const REFUSALS = {
  held: 'yammyHeld', working: 'yammyBusy', quota: 'yammyQuota',
} as const;
/** The client's words for a refused start. Undefined: the server's own reason is shown. */
export function startRefusal(data: unknown) {
  const reason = (data as { reason?: unknown } | null | undefined)?.reason;
  return typeof reason === 'string' && Object.hasOwn(REFUSALS, reason) ? REFUSALS[reason as keyof typeof REFUSALS] : undefined;
}

/** The run of the room with its proposals. A server without `proposals` has one, which works. */
export function runOf(room: Room | undefined): Required<YammyNow> | undefined {
  const run = room?.yammy;
  if (!run) return undefined;
  const { conversation, proposals = [{ conversation, number: 1, title: null, state: 'working' as const }] } = run;
  return { ...run, focus: run.focus ?? null, proposals };
}

/** The run of the room, for the conversation of its proposal that works. Between two proposals none does. */
export function runIn(room: Room | undefined, conversation: string | undefined) {
  const run = runOf(room);
  return run && run.step !== 'next' && run.proposals.some((one) => one.state === 'working' && one.conversation === conversation)
    ? run : undefined;
}

/** Whether the server starts a run for this message, in a conversation of its own: the turn of this one does not matter (WEB-28). */
export const startsRun = (text: string): boolean => startsTypedRun(text.trim());

const STEPS = {
  looking: 'yammyLooking', planning: 'yammyPlanning', sketching: 'yammySketching', showcase: 'yammyShowcase', asking: 'yammyAsking',
} as const;
/** The words of a step. Undefined for one that a newer server names. */
export const stepText = (step: string) => Object.hasOwn(STEPS, step) ? STEPS[step as keyof typeof STEPS] : undefined;

const PROPOSAL_STATES = {
  waiting: 'yammyStateWaiting', taken: 'yammyStateTaken', stopped: 'yammyStateStopped',
} as const;
/** The words of a proposal's state in the sheet: the step while it works, else its ended state. */
export const proposalStateText = (state: YammyProposalState, step: string) =>
  state === 'working' ? stepText(step) ?? 'working' : PROPOSAL_STATES[state];

/** Whole minutes left until `deadline`, rounded down. Undefined once it passed or cannot be read. */
export function timeLeft(lang: Language, deadline: string, now = Date.now()): string | undefined {
  const ms = Date.parse(deadline) - now;
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  const total = Math.floor(ms / 60_000);
  if (total < 1) return t(lang, 'yammyUnderMinute');
  const hours = Math.floor(total / 60), minutes = total % 60;
  const time = lang === 'ko'
    ? [hours && `${hours}시간`, minutes && `${minutes}분`].filter(Boolean).join(' ')
    : [hours && `${hours}h`, minutes && `${minutes}m`].filter(Boolean).join(' ');
  return fill(t(lang, 'yammyTimeLeft'), { time });
}
