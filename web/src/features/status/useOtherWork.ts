import { useEffect, useRef, useState } from 'react';
import type { WorkRead, WorkRow } from '../../api/progress';

export const WORK_VIEW = { refreshMs: 30_000, staleMs: 120_000 } as const;

type ConversationState = { id: string; state: string };
type Snapshot = { roomId: string; work: WorkRow[]; at: number };

/** Mount while Chat is shown. `shown` is its conversation, or null when there is none. */
export function useOtherWork({ read, roomId, shown, states, online }: {
  read: WorkRead; roomId: string; shown: string | null | undefined;
  states: readonly ConversationState[]; online: boolean;
}): WorkRow[] {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const serial = useRef(0);
  // Object identity and tab order are not conversation state changes.
  const stateKey = JSON.stringify(states.map(({ id, state }) => [id, state]).sort(([a], [b]) => a!.localeCompare(b!)));

  useEffect(() => {
    let active = true;
    const refresh = () => {
      if (!online || document.visibilityState !== 'visible') return;
      const request = ++serial.current;
      void read(roomId).then((answer) => {
        if (!active || request !== serial.current) return;
        if ('work' in answer) setSnapshot({ roomId, work: answer.work, at: Date.now() });
        else if ('absent' in answer) setSnapshot({ roomId, work: [], at: Date.now() });
      }).catch(() => { /* A failed read leaves the last good snapshot until it expires. */ });
    };
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    refresh();
    document.addEventListener('visibilitychange', visible);
    const timer = setInterval(refresh, WORK_VIEW.refreshMs);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', visible);
      clearInterval(timer);
    };
  }, [read, roomId, online, stateKey]);

  useEffect(() => {
    if (!snapshot) return;
    const timer = setTimeout(() => setSnapshot((current) => current === snapshot ? undefined : current),
      Math.max(0, snapshot.at + WORK_VIEW.staleMs - Date.now()));
    return () => clearTimeout(timer);
  }, [snapshot]);

  if (!snapshot || snapshot.roomId !== roomId || Date.now() - snapshot.at >= WORK_VIEW.staleMs) return [];
  return snapshot.work.filter((row) => row.conversation === null || row.conversation !== shown);
}
