// Previews as the control plane reports them: `GET /api/previews` and `previews` events.
type PreviewKind = 'branch' | 'variant' | 'sketch';
export type Preview = {
  name: string;
  /** A failure report names no kind. */
  kind?: PreviewKind;
  state: 'open' | 'failed' | 'closed';
  id?: string;
  url?: string;
  /** Why it failed (server text) or why it closed: closed, limit or gone. */
  reason?: string;
};
type PreviewChange = { project: string } & (
  | { opened: Preview } | { closed: Preview } | { failed: Preview }
);

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

function entry(value: unknown, state: Preview['state']): Preview | undefined {
  const { id, name, kind, url, reason } = (value ?? {}) as Record<string, unknown>;
  if (!isText(name)) return undefined;
  return {
    name, state, ...(isText(id) ? { id } : {}), ...(isText(url) ? { url } : {}), ...(isText(reason) ? { reason } : {}),
    ...(kind === 'branch' || kind === 'variant' || kind === 'sketch' ? { kind } : {}),
  };
}

/** The open previews of a project. undefined = not the server's list. */
export function readPreviews(data: unknown): Preview[] | undefined {
  if (!Array.isArray(data)) return undefined;
  return data.flatMap((item) => entry(item, 'open') ?? []);
}

export function readPreviewChange(data: unknown): PreviewChange | undefined {
  const { opened, closed, failed } = (data ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const source = opened ?? closed ?? failed;
  if (!source || !isText(source.project)) return undefined;
  const preview = entry(source, opened ? 'open' : closed ? 'closed' : 'failed');
  if (!preview) return undefined;
  const { project } = source;
  if (opened) return { project, opened: preview };
  return closed ? { project, closed: preview } : { project, failed: preview };
}

const same = (a: Preview, b: Preview) => a.name === b.name && (!a.kind || !b.kind || a.kind === b.kind);

export function applyPreviewChange(rows: Preview[], change: PreviewChange): Preview[] {
  const next = 'opened' in change ? change.opened : 'closed' in change ? change.closed : change.failed;
  const index = rows.findIndex((row) => same(row, next));
  if (index < 0) return [...rows, next];
  // A failure report keeps the kind the row already had.
  return rows.map((row, at) => (at === index ? { ...next, kind: next.kind ?? row.kind } : row));
}

/** A fresh list replaces the open rows. What failed or closed stays until it opens again. */
export function mergePreviews(rows: Preview[], open: Preview[]) {
  return [...open, ...rows.filter((row) => row.state !== 'open' && !open.some((other) => same(row, other)))];
}

type PreviewGroup = { comparison?: string; rows: Preview[] };

/** A comparison's variants are named `<slug>-<variant>`: they are listed together under the slug. */
export function groupPreviews(rows: Preview[]): PreviewGroup[] {
  const groups: PreviewGroup[] = [];
  for (const row of rows) {
    const comparison = row.kind === 'variant' ? row.name.replace(/-[^-]*$/, '') : undefined;
    const group = comparison === undefined ? undefined : groups.find((other) => other.comparison === comparison);
    if (group) group.rows.push(row);
    else groups.push({ comparison, rows: [row] });
  }
  for (const group of groups) if (group.comparison !== undefined) group.rows.sort((a, b) => a.name.localeCompare(b.name));
  return groups;
}
