import { useEffect, useState } from 'react';
import type { AccountActions, AccountRef, SignInSide, SignInState } from '../../api/accounts';

export const SIGN_IN_POLL_MS = 1500;

/** A sign-in the owner started: `side` for an account with two sign-ins. */
export type SignInTarget = { account: AccountRef; side?: SignInSide };
/** One relay runs per account and side, so its start and its result belong to that line alone. */
export const signInKey = ({ account: { tool, label }, side }: SignInTarget) => `${tool}/${label}/${side ?? ''}`;

export type SignInEnd = { state: Exclude<SignInState, 'running'> } | { state: 'gone'; refusal: string };

/**
 * The lines of one relay, polled while the page is visible and the connection is up.
 * `end` is called once polling can learn nothing more: a final state, or a relay the server no longer has.
 */
export function useSignInLines(id: string, online: boolean, read: AccountActions['readSignIn'], end: (result: SignInEnd) => void) {
  const [relayed, setRelayed] = useState<string[]>([]);
  const [position] = useState({ next: 0, ended: false });

  useEffect(() => {
    if (!online) return;
    let stopped = false;
    let asking = false;
    let timer: ReturnType<typeof setTimeout>;

    function finish(result: SignInEnd) {
      stopped = position.ended = true;
      end(result);
    }

    async function poll() {
      clearTimeout(timer);
      if (stopped || asking || position.ended || document.visibilityState === 'hidden') return;
      asking = true;
      const answer = await read(id, position.next);
      asking = false;
      if (stopped) return;
      if (!answer.ok) {
        if (answer.status === 404) return finish({ state: 'gone', refusal: answer.refusal });
      } else {
        const { lines, next, state } = answer.data;
        position.next = next;
        if (lines.length) setRelayed((current) => [...current, ...lines]);
        if (state !== 'running') return finish({ state });
      }
      timer = setTimeout(poll, SIGN_IN_POLL_MS);
    }

    document.addEventListener('visibilitychange', poll);
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [id, online, read, end, position]);

  return relayed;
}
