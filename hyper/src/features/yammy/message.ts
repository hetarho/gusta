// The Yammy button's choices and the message it sends (HYPER-28). No I/O here.
import { MESSAGE_LENGTH } from '../setup/sheet';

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

const command = (hours: number, level: string) => `/gusta-yammy ${hours}h level:${level}`;

/** The longest text that fits beside any of the sheet's choices: changing a choice then cuts nothing. */
export const textLimit = ({ levels, hours }: YammySetup) =>
  MESSAGE_LENGTH - 1 - Math.max(...hourChoices(hours).flatMap((choice) => levels.map((level) => command(choice, level).length)));

export function yammyMessage({ hours, level, text }: YammyChoices) {
  const head = command(hours, level);
  const focus = text.trim().slice(0, MESSAGE_LENGTH - head.length - 1);
  return focus ? `${head}\n${focus}` : head;
}
