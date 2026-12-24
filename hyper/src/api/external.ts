// External access as a trusted device sees it (HYPER-31). No answer but the issue's carries the code's digits.
import contract from '@contract';
import type { Answer } from './accounts';

/** The lengths the server takes, in minutes. */
export const externalLengths: number[] = contract.externalLengths;

/** Every project, or the ids of the chosen ones. */
export type ExternalScope = 'all' | string[];
export type ExternalGrant = { projects: ExternalScope; lobby: boolean; minutes: number };
export type ExternalCode = { code: string; expiresAt: string };
export type ExternalRequest = ExternalGrant & { id: string; confirm: string; device: string };
export type ExternalSession = {
  id: string; device: string; projects: ExternalScope; lobby: boolean; startedAt: string; endsAt: string;
};
export type External = {
  /** The connected external host name. External access is off without one. */
  host: string | null;
  /** The unused code, without its digits. */
  code: { expiresAt: string } | null;
  request: ExternalRequest | null;
  sessions: ExternalSession[];
};
export type ExternalActions = {
  load(): void;
  issue(grant: ExternalGrant): Promise<Answer<ExternalCode>>;
  cancel(): Promise<Answer>;
  answer(id: string, approve: boolean): Promise<Answer>;
  end(id: string): Promise<Answer>;
  endAll(): Promise<Answer>;
};

export function readExternal(data: unknown): External | undefined {
  const { host, code, request, sessions } = (data ?? {}) as Partial<External>;
  if (!Array.isArray(sessions)) return undefined;
  return { host: host ?? null, code: code ?? null, request: request ?? null, sessions };
}

export function readExternalCode(data: unknown): ExternalCode | undefined {
  const { code, expiresAt } = (data ?? {}) as Partial<ExternalCode>;
  return typeof code === 'string' && code && typeof expiresAt === 'string' ? { code, expiresAt } : undefined;
}
