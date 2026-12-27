export const SIGN_IN_SIDES = ['lobby', 'rooms'] as const;
export type SignInSide = typeof SIGN_IN_SIDES[number];
/** One of the two sign-ins of an account (ARCH-16). null = the tool does not say. */
export type AccountSide = { signedIn: boolean | null; identifier: string | null };

function readSides(data: unknown): Record<SignInSide, AccountSide> | null {
  if (!data || typeof data !== 'object') return null;
  const sides = SIGN_IN_SIDES.map((side) => {
    const { signedIn, identifier } = ((data as Record<string, unknown>)[side] ?? {}) as Record<string, unknown>;
    return { signedIn: typeof signedIn === 'boolean' ? signedIn : null, identifier: typeof identifier === 'string' && identifier ? identifier : null };
  });
  return { lobby: sides[0], rooms: sides[1] };
}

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
  /** The lobby's and the rooms' sign-in of an account that has two. Else null or absent: one sign-in serves both. */
  sides?: Record<SignInSide, AccountSide> | null;
  /** Percent of the account's usage window, or null when unknown. */
  usage: number | null;
  /** When the figure was reported (ISO). Comes with a figure. */
  usageAt?: string;
  /** When the window of the figure resets (ISO). Absent when the tool names no reset. */
  usageResetAt?: string;
  /** Why there is no figure. Absent from a server that does not say. */
  usageReason?: UsageReason;
  /** In the answer of a refresh: this account's read failed and the figure is the earlier one. */
  usageReadFailed?: true;
};
export type AccountRef = Pick<Account, 'tool' | 'label'>;

export function readAccounts(data: unknown): Account[] | undefined {
  if (!Array.isArray(data)) return undefined;
  return data.flatMap((item) => {
    const { tool, label, identifier, loggedIn, sides, usage, usageAt, usageResetAt, usageReason, usageReadFailed } = (item ?? {}) as Record<string, unknown>;
    if (typeof tool !== 'string' || typeof label !== 'string') return [];
    return [{
      tool, label, ...(identifier === undefined ? {} : { identifier: typeof identifier === 'string' && identifier ? identifier : null }),
      loggedIn: typeof loggedIn === 'boolean' ? loggedIn : null,
      ...(sides === undefined ? {} : { sides: readSides(sides) }),
      usage: typeof usage === 'number' && Number.isFinite(usage) ? usage : null,
      ...(typeof usageAt === 'string' ? { usageAt } : {}),
      ...(typeof usageResetAt === 'string' ? { usageResetAt } : {}),
      ...(usageReasons.includes(usageReason as UsageReason) ? { usageReason: usageReason as UsageReason } : {}),
      ...(usageReadFailed === true ? { usageReadFailed } : {}),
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
  /** `side`: which sign-in of an account with two. Without it the server starts the lobby's. */
  startSignIn(account: AccountRef, side?: SignInSide): Promise<Answer<string>>;
  readSignIn(id: string, after: number): Promise<Answer<SignInChunk>>;
  /** The line is posted and nothing else: it is never kept. */
  sendSignInLine(id: string, text: string): Promise<Answer>;
  cancelSignIn(id: string): Promise<Answer>;
  /** One read of every account (`POST /api/accounts/refresh`). The answer is the new list, which the view then shows. */
  refresh(): Promise<Answer<Account[]>>;
};

const names: Record<string, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };
export const toolName = (tool: string) => names[tool] ?? tool;
