// Accounts as `GET /api/accounts` lists them: labels only (ARCH-16).
export type Account = {
  tool: string;
  label: string;
  /** null = the tool does not say. */
  loggedIn: boolean | null;
  /** Percent of the account's usage window, or null when unknown. */
  usage: number | null;
};

export function readAccounts(data: unknown): Account[] | undefined {
  if (!Array.isArray(data)) return undefined;
  return data.flatMap((item) => {
    const { tool, label, loggedIn, usage } = (item ?? {}) as Record<string, unknown>;
    if (typeof tool !== 'string' || typeof label !== 'string') return [];
    return [{
      tool, label, loggedIn: typeof loggedIn === 'boolean' ? loggedIn : null,
      usage: typeof usage === 'number' && Number.isFinite(usage) ? usage : null,
    }];
  });
}

const names: Record<string, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };
export const toolName = (tool: string) => names[tool] ?? tool;
