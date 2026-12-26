// External access as a trusted device sees it (HYPER-30, HYPER-31, HYPER-52). No answer but the issue's carries the code's digits,
// and no answer or event carries the DNS token.
import contract from '@contract';
import type { Answer } from './accounts';

/** The idle times the server takes, in minutes: how long a session stays open after its last use. */
export const externalLengths: number[] = contract.externalLengths;

/** Every project, or the ids of the chosen ones. */
export type ExternalScope = 'all' | string[];
export type ExternalGrant = { projects: ExternalScope; lobby: boolean; minutes: number };
export type ExternalCode = { code: string; expiresAt: string };
export type ExternalRequest = ExternalGrant & { id: string; confirm: string; device: string };
export type ExternalSession = {
  id: string; device: string; projects: ExternalScope; lobby: boolean; startedAt: string; minutes: number;
};
/** A device that may reconnect without a code, until `until` (HYPER-52). */
export type ExternalRight = { id: string; device: string; projects: ExternalScope; lobby: boolean; until: string };
export type External = {
  /** The connected external host name. External access is off without one. */
  host: string | null;
  /** The unused code, without its digits. */
  code: { expiresAt: string } | null;
  request: ExternalRequest | null;
  /** The waiting reconnect requests, one a device. */
  reconnects: ExternalRequest[];
  rights: ExternalRight[];
  sessions: ExternalSession[];
};
const hostStates = ['none', 'manual', 'connecting', 'connected', 'failed'] as const;
const stepStates = ['started', 'done', 'failed'] as const;
export type HostStep = {
  action: 'connect' | 'disconnect'; step: string; state: typeof stepStates[number]; reason: string; ownerOnly: string[];
};
/** The external host name and the steps of its last run. `host` is '' while none is set. */
export type ExternalHost = { host: string; state: typeof hostStates[number]; steps: HostStep[] };
export type ExternalActions = {
  /** Reads the access and the host name. */
  load(): void;
  /** The token is posted and nothing else: it is never kept. */
  connect(host: string, token: string): Promise<Answer>;
  disconnect(): Promise<Answer>;
  issue(grant: ExternalGrant): Promise<Answer<ExternalCode>>;
  cancel(): Promise<Answer>;
  answer(id: string, approve: boolean): Promise<Answer>;
  end(id: string): Promise<Answer>;
  endAll(): Promise<Answer>;
  /** Takes the right to reconnect from one device. */
  removeRight(id: string): Promise<Answer>;
  removeRights(): Promise<Answer>;
};

export function readExternal(data: unknown): External | undefined {
  const { host, code, request, reconnects, rights, sessions } = (data ?? {}) as Partial<External>;
  if (!Array.isArray(sessions)) return undefined;
  return {
    host: host ?? null, code: code ?? null, request: request ?? null,
    reconnects: Array.isArray(reconnects) ? reconnects : [], rights: Array.isArray(rights) ? rights : [], sessions,
  };
}

export function readExternalCode(data: unknown): ExternalCode | undefined {
  const { code, expiresAt } = (data ?? {}) as Partial<ExternalCode>;
  return typeof code === 'string' && code && typeof expiresAt === 'string' ? { code, expiresAt } : undefined;
}

function readStep(data: unknown): HostStep | undefined {
  const { action, step, state, reason, ownerOnly } = (data ?? {}) as Record<string, unknown>;
  const known = stepStates.find((entry) => entry === state);
  if ((action !== 'connect' && action !== 'disconnect') || typeof step !== 'string' || !known) return undefined;
  return {
    action, step, state: known, reason: typeof reason === 'string' ? reason : '',
    ownerOnly: [ownerOnly].flat().filter((line): line is string => typeof line === 'string' && line !== ''),
  };
}

// One line for each step, with what was told of it last. Another action, or a step that starts again, is a new run.
function addStep(steps: HostStep[], next: HostStep) {
  const at = steps.findIndex(({ step }) => step === next.step);
  if ((steps.length && steps[0].action !== next.action) || (at >= 0 && next.state === 'started')) return [next];
  return at < 0 ? [...steps, next] : steps.map((entry, index) => index === at ? next : entry);
}

export function readExternalHost(data: unknown): ExternalHost | undefined {
  const { host, state, steps } = (data ?? {}) as Record<string, unknown>;
  const known = hostStates.find((entry) => entry === state);
  if (!known || typeof host !== 'string') return undefined;
  const told = [steps].flat().flatMap((entry) => readStep(entry) ?? []);
  // Settings write "no value" as a dash.
  return { host: host === '-' ? '' : host, state: known, steps: told.reduce(addStep, []) };
}

/** An `external` event that tells a step of the host name. Another one of that kind gives undefined. */
export function readHostEvent(data: unknown) {
  return readStep(((data ?? {}) as Record<string, unknown>).host);
}

export function applyHostStep(status: ExternalHost, step: HostStep): ExternalHost {
  const state = step.action !== 'connect' ? status.state : step.state === 'failed' ? 'failed' : 'connecting';
  return { ...status, state, steps: addStep(status.steps, step) };
}
