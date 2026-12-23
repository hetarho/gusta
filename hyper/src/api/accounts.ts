const usageReasons = ['no-report-yet', 'tool-reports-none'] as const;
export type UsageReason = typeof usageReasons[number];
// Accounts as `GET /api/accounts` lists them: labels and the identifier each tool reports (ARCH-16).
export type Account = {
  tool: string;
  label: string;
  /** Absent from a server that does not report identifiers. */
  identifier?: string | null;
  /** null = the tool does not say. */
  loggedIn: boolean | null;
  /** Percent of the account's usage window, or null when unknown. */
  usage: number | null;
  /** When the figure was reported (ISO). Comes with a figure. */
  usageAt?: string;
  /** Why there is no figure. Absent from a server that does not say. */
  usageReason?: UsageReason;
};
export type AccountRef = Pick<Account, 'tool' | 'label'>;

export function readAccounts(data: unknown): Account[] | undefined {
  if (!Array.isArray(data)) return undefined;
  return data.flatMap((item) => {
    const { tool, label, identifier, loggedIn, usage, usageAt, usageReason } = (item ?? {}) as Record<string, unknown>;
    if (typeof tool !== 'string' || typeof label !== 'string') return [];
    return [{
      tool, label, ...(identifier === undefined ? {} : { identifier: typeof identifier === 'string' && identifier ? identifier : null }),
      loggedIn: typeof loggedIn === 'boolean' ? loggedIn : null,
      usage: typeof usage === 'number' && Number.isFinite(usage) ? usage : null,
      ...(typeof usageAt === 'string' ? { usageAt } : {}),
      ...(usageReasons.includes(usageReason as UsageReason) ? { usageReason: usageReason as UsageReason } : {}),
    }];
  });
}

const signInStates = ['running', 'signed-in', 'failed', 'cancelled'] as const;
export type SignInState = typeof signInStates[number];
/** The relayed lines after a position, and the position to ask from next. */
export type SignInChunk = { lines: string[]; next: number; state: SignInState };

export function readSignInChunk(data: unknown): SignInChunk | undefined {
  const { lines, next, state } = (data ?? {}) as Record<string, unknown>;
  if (!Array.isArray(lines) || typeof next !== 'number' || !signInStates.includes(state as SignInState)) return undefined;
  return { lines: lines.filter((line) => typeof line === 'string'), next, state: state as SignInState };
}

export const accountPath = (template: string, { tool, label }: AccountRef) =>
  template.replace(':tool', encodeURIComponent(tool)).replace(':label', encodeURIComponent(label));
export const signInPath = (template: string, id: string) => template.replace(':id', encodeURIComponent(id));

/** A refusal carries the server's own text, or '' when it gave none; status 0 means no answer arrived. */
export type Answer<T = unknown> = { ok: true; data: T } | { ok: false; refusal: string; status: number };

export type AccountActions = {
  add(account: AccountRef): Promise<Answer>;
  remove(account: AccountRef): Promise<Answer>;
  startSignIn(account: AccountRef): Promise<Answer<string>>;
  readSignIn(id: string, after: number): Promise<Answer<SignInChunk>>;
  /** The line is posted and nothing else: it is never kept. */
  sendSignInLine(id: string, text: string): Promise<Answer>;
  cancelSignIn(id: string): Promise<Answer>;
};

const names: Record<string, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };
export const toolName = (tool: string) => names[tool] ?? tool;
