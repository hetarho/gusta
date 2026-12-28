import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createEngine, openQuestion, roomStatus } from './engine';
import type { MockMode } from './types';

function readMode(): MockMode {
  const value = new URLSearchParams(window.location.search).get('mock');
  return value === 'empty' || value === 'error' || value === 'slow' ? value : 'default';
}

/** One store per page load. `?mock=` is read once, so client-side navigation may drop it. */
export const engine = createEngine(readMode());

const useMockState = () => useSyncExternalStore(engine.subscribe, engine.getState);

/** Lobby conversation (oldest first) and notices (newest first). */
export function useLobby() {
  const { lobby } = useMockState();
  return {
    ...lobby,
    unreadNotices: lobby.notices.filter((notice) => !notice.read).length,
    send: engine.sendLobby,
    retry: (messageId: string) => engine.retrySend(null, messageId),
    markNoticeRead: engine.markNoticeRead,
  };
}

/** Every project with what a list row needs. */
export function useProjects() {
  const { projects, rooms } = useMockState();
  return useMemo(
    () =>
      projects.flatMap((project) => {
        const room = rooms[project.id];
        return room ? [{ ...project, status: roomStatus(room), unread: room.unread, waiting: openQuestion(room) !== null }] : [];
      }),
    [projects, rooms],
  );
}

/** One room, or null when the project does not exist (or has not loaded yet). Safe to use for rows: it does not mark the room read. */
export function useRoom(projectId: string) {
  const { projects, rooms, accounts, usage } = useMockState();
  const room = rooms[projectId];
  const project = projects.find((item) => item.id === projectId);
  if (!room || !project) return null;
  return {
    ...room,
    project,
    status: roomStatus(room),
    question: openQuestion(room),
    account: accounts.find((item) => item.id === room.accountId) ?? null,
    usage: usage.find((item) => item.accountId === room.accountId) ?? null,
    send: (text: string) => engine.sendRoom(projectId, text),
    retry: (messageId: string) => engine.retrySend(projectId, messageId),
    answer: (optionId: string) => engine.answer(projectId, optionId),
    stopRun: () => engine.stopRun(projectId),
  };
}

/** Use once in the room screen: marks the room read while it is shown and starts its fixture script. */
export function useRoomPresence(projectId: string) {
  useEffect(() => engine.enterRoom(projectId), [projectId]);
}

/** Accounts with their usage; `percent` may be 'unknown'. */
export function useAccounts() {
  const { accounts, usage } = useMockState();
  return useMemo(
    () =>
      accounts.map((account) => {
        const found = usage.find((item) => item.accountId === account.id);
        return { ...account, percent: found?.percent ?? ('unknown' as const), resetsAt: found?.resetsAt ?? null };
      }),
    [accounts, usage],
  );
}

export function useConnection() {
  const { connection } = useMockState();
  return { ...connection, reconnect: engine.reconnect };
}

/** Mock clock for relative times and deadlines. */
export const mockNow = engine.now;
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(mockNow);
  useEffect(() => {
    const timer = setInterval(() => setNow(mockNow()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
