// Memory and procedures as `GET /api/memory` lists them (ARCH-20).
export type MemoryEntry = { id: string; kind: 'memory' | 'procedure'; title: string; text: string; at: string };

export function readMemory(data: unknown): MemoryEntry[] | undefined {
  const entries = (data as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries)) return undefined;
  return entries.flatMap((entry) => {
    const { id, kind, title, text, at } = (entry ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string' || !id || (kind !== 'memory' && kind !== 'procedure')
      || typeof title !== 'string' || typeof text !== 'string') return [];
    return [{ id, kind, title, text, at: typeof at === 'string' ? at : '' }];
  });
}

export const memoryPath = (template: string, id: string) => template.replace(':id', encodeURIComponent(id));
