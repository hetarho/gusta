// Voice mode of one conversation: off → listening → pausing → sending → speaking → listening.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Conversation } from '../../chat/reduce';
import type { Language } from '../../i18n/strings';
import { isInterruption, spokenParts, type Speech } from './speech';

export const VOICE = { pauseMs: 2500 };

type Phase = 'off' | 'listening' | 'pausing' | 'sending' | 'speaking';

/** What voice mode drives in its conversation. */
type VoiceHost = {
  lang: Language;
  /** Whether the composer can take spoken words now. */
  open: boolean;
  /** Whether something lies over the voice bar, hiding the indicator. */
  covered: boolean;
  draft: () => string;
  edit: (text: string) => void;
  send: () => Promise<boolean>;
};

// A recognition session that ends with one of these only needs the next one.
const PASSING_ERRORS = ['no-speech', 'aborted'];
const join = (...parts: string[]) => parts.filter(Boolean).join(' ');

function createVoice(speech: Speech, host: () => VoiceHost, show: (phase: Phase, failed: boolean) => void) {
  let phase: Phase = 'off';
  let stopListening: (() => void) | undefined;
  let stopReading: (() => void) | undefined;
  let pause: ReturnType<typeof setTimeout> | undefined;
  // The message being spoken: the composer before it, the words of ended sessions and of the running one.
  let before: string | undefined;
  let earlier = '';
  let current = '';
  let written = '';
  let reading = '';
  let discarding = false;
  let seen = 0;

  function move(next: Phase, failed = false) {
    phase = next;
    show(next, failed);
  }

  function forget() {
    clearTimeout(pause);
    before = undefined;
    earlier = current = '';
  }

  function hush() {
    stopListening?.();
    stopListening = undefined;
  }

  function silence() {
    stopReading?.();
    stopReading = undefined;
  }

  function off(failed = false) {
    hush();
    silence();
    forget();
    move('off', failed);
  }

  function listen() {
    hush();
    discarding = false;
    current = '';
    try {
      stopListening = speech.recognizer.listen(host().lang, { heard, ended });
    } catch {
      off(true);
    }
  }

  function resume() {
    move('listening');
    listen();
  }

  function heard(text: string, final: boolean) {
    if (discarding) {
      if (final) listen();
      return;
    }
    if (phase === 'speaking') {
      if (!isInterruption(text, reading, final)) return;
      // Words said over the reading are never sent: the message starts with the next utterance.
      silence();
      move('listening');
      discarding = true;
      if (final) listen();
      return;
    }
    if (!text || !host().open) return;
    before ??= host().draft();
    current = text;
    written = join(before, earlier, current);
    host().edit(written);
    clearTimeout(pause);
    pause = setTimeout(submit, VOICE.pauseMs);
    move('pausing');
  }

  function ended(error?: string) {
    stopListening = undefined;
    if (error && !PASSING_ERRORS.includes(error)) return off(true);
    earlier = join(earlier, current);
    listen();
  }

  async function submit() {
    hush();
    forget();
    move('sending');
    // Busy, offline or refused: the words stay in the composer.
    if (!await host().send() && phase === 'sending') resume();
  }

  function read(text: string) {
    silence();
    const parts = spokenParts(text, host().lang);
    if (!parts.length) return resume();
    reading = parts.join(' ');
    move('speaking');
    // Listening goes on only to notice the owner talking.
    listen();
    if (phase === 'speaking') {
      stopReading = speech.speaker.speak(parts, host().lang, () => { stopReading = undefined; resume(); });
    }
  }

  /** The composer is the owner's again: voice no longer sends what is in it. */
  function release() {
    forget();
    resume();
  }

  return {
    toggle(finished: number) {
      if (phase !== 'off') return off();
      seen = finished;
      resume();
    },
    off: () => off(),
    cancel() {
      if (phase !== 'pausing') return;
      const kept = before!;
      release();
      host().edit(kept);
    },
    interrupt() {
      if (phase !== 'speaking') return;
      silence();
      resume();
    },
    /** A change of the composer that voice did not write cancels the pending send. */
    drafted(draft: string) {
      if (phase === 'pausing' && draft !== written) release();
    },
    turned(finished: number, reply: Conversation['reply']) {
      if (phase === 'off' || finished === seen) return;
      seen = finished;
      // Reading now would talk over an owner who is speaking.
      if (phase === 'pausing') return;
      if (reply?.turn === finished) read(reply.text);
      else if (phase === 'sending') resume();
    },
  };
}

export function useVoice(speech: Speech | undefined, host: VoiceHost, conversation: Conversation) {
  const [status, setStatus] = useState<{ phase: Phase; failed: boolean }>({ phase: 'off', failed: false });
  const latest = useRef(host);
  useLayoutEffect(() => { latest.current = host; });
  const [voice] = useState(() => speech &&
    createVoice(speech, () => latest.current, (phase, failed) => setStatus({ phase, failed })));
  const draft = host.draft();
  const finished = conversation.finished ?? 0;
  const { reply } = conversation;

  // Listening is always visibly indicated: what hides the indicator ends voice mode, before it is painted.
  useLayoutEffect(() => {
    if (host.covered && status.phase !== 'off') voice?.off();
  }, [voice, host.covered, status.phase]);
  useEffect(() => { voice?.drafted(draft); }, [voice, draft]);
  useEffect(() => { voice?.turned(finished, reply); }, [voice, finished, reply]);
  useEffect(() => {
    const leave = () => { if (document.visibilityState === 'hidden') voice?.off(); };
    document.addEventListener('visibilitychange', leave);
    // Leaving the conversation ends listening too: nothing would show it.
    return () => {
      document.removeEventListener('visibilitychange', leave);
      voice?.off();
    };
  }, [voice]);

  return {
    ...status,
    toggle: () => voice?.toggle(finished),
    cancel: () => voice?.cancel(),
    interrupt: () => voice?.interrupt(),
  };
}
