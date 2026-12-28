// The workspaces of a room that hold work not landed (HYPER-41): read when the list of conversations opens, and one is
// removed at the owner's yes.
import contract from '@contract';
import type { Answer } from './accounts';

/** `bytes` on disk, `age` in milliseconds, `commits` not landed, `dirty` changed and untracked files; null: not known. */
export type Workspace = { conversation: string; bytes: number | null; age: number | null; commits: number; dirty: number | null };

export type WorkspaceActions = {
  load: (project: string) => Promise<Answer<Workspace[]>>;
  remove: (project: string, conversation: string) => Promise<Answer>;
};

const roomPath = (path: string, project: string) => path.replace(':id', encodeURIComponent(project));

export const workspacesPath = (project: string) => roomPath(contract.routes.roomWorkspaces.path, project);

export const workspacePath = (project: string, conversation: string) =>
  roomPath(contract.routes.removeRoomWorkspace.path, project).replace(':conversation', encodeURIComponent(conversation));

const count = (value: unknown) => typeof value === 'number' && value >= 0 ? value : null;

export function readWorkspaces(data: unknown): Workspace[] | undefined {
  if (!Array.isArray(data)) return undefined;
  return data.flatMap((item) => {
    const { conversation, bytes, age, commits, dirty } = (item ?? {}) as Record<string, unknown>;
    if (typeof conversation !== 'string' || !conversation) return [];
    return { conversation, bytes: count(bytes), age: count(age), commits: count(commits) ?? 0, dirty: count(dirty) };
  });
}

/** The size as a person reads it: megabytes up to a gigabyte. '' when it is not known. */
export function sizeLabel(bytes: number | null) {
  if (bytes === null) return '';
  const mega = bytes / 1024 ** 2;
  return mega >= 1024 ? `${(mega / 1024).toFixed(1)} GB` : mega < 1 ? '< 1 MB' : `${Math.round(mega)} MB`;
}
