// The domain previews open under (HYPER-6, ARCH-21). No answer and no event carries the token.
import type { Answer } from './accounts';

const states = ['none', 'manual', 'connecting', 'connected', 'failed'] as const;
export type DomainState = typeof states[number];
/** `base` is '' while none is set. */
export type Domain = { base: string; state: DomainState };
/** What the steps of a run have told: the one it reached and what only the owner can do. */
export type DomainProgress = { step: string; state: DomainState | null; reason: string; ownerOnly: string[] };
export type DomainRequest = { base: string; token: string; replace?: boolean };
export type DomainActions = {
  load(): void;
  /** The token is posted and nothing else: it is never kept. */
  connect(request: DomainRequest): Promise<Answer>;
  disconnect(): Promise<Answer>;
};

const readState = (value: unknown) => states.find((state) => state === value) ?? null;
const text = (value: unknown) => typeof value === 'string' ? value : '';

export function readDomain(data: unknown): Domain | undefined {
  const { base, state } = (data ?? {}) as Record<string, unknown>;
  const known = readState(state);
  // Settings write "no value" as a dash.
  return known ? { base: base === '-' ? '' : text(base), state: known } : undefined;
}

const over = (state: DomainState | null) => state === 'none' || state === 'connected' || state === 'failed';

export function applyDomainEvent(progress: DomainProgress | null, data: unknown): DomainProgress | null {
  const { step, state, reason, ownerOnly } = (data ?? {}) as Record<string, unknown>;
  if (typeof step !== 'string') return progress;
  const next = readState(state);
  // What the owner has to do outlasts the later steps of one run, and no further. A failed step says only its own.
  const ended = next === 'none' || next === 'failed' || Boolean(progress && over(progress.state) && next !== progress.state);
  const told = [ownerOnly].flat().filter((line): line is string => typeof line === 'string' && line !== '');
  return {
    step, state: next, reason: text(reason),
    ownerOnly: [...new Set([...(ended ? [] : progress?.ownerOnly ?? []), ...told])],
  };
}

/** The progress of the last run, from the answer that has its events. Undefined with a server that leaves them out. */
export function readDomainProgress(data: unknown): DomainProgress | null | undefined {
  const { steps } = (data ?? {}) as Record<string, unknown>;
  return Array.isArray(steps) ? steps.reduce<DomainProgress | null>(applyDomainEvent, null) : undefined;
}
