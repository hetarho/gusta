// The browser's speech service behind two ports. Only text crosses them: no audio reaches the app.
import { parseText, plainText } from '../../chat/format';
import { t, type Language } from '../../i18n/strings';

export type RecognizerEvents = {
  /** Everything heard in this session so far. */
  heard: (text: string, final: boolean) => void;
  /** The session is over. */
  ended: (error?: string) => void;
};
export type Recognizer = {
  /** Starts one session. The returned function aborts it and silences its events. */
  listen: (lang: Language, events: RecognizerEvents) => () => void;
};
export type Speaker = {
  /** Reads the parts in order, then calls `done`. The returned function stops reading without calling it. */
  speak: (parts: string[], lang: Language, done: () => void) => () => void;
};
export type Speech = { recognizer: Recognizer; speaker: Speaker };

// TypeScript's DOM library has the recognition events but not the recognizer itself.
type Recognition = {
  lang: string;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
};
export type SpeechScope = {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
  speechSynthesis?: Pick<SpeechSynthesis, 'speak' | 'cancel'>;
  SpeechSynthesisUtterance?: new (text: string) => SpeechSynthesisUtterance;
};

const LOCALES: Record<Language, string> = { en: 'en-US', ko: 'ko-KR' };

/** The adapters over this browser, or nothing when it cannot both recognize and read speech. */
export function browserSpeech(scope = window as unknown as SpeechScope): Speech | undefined {
  const Recognizing = scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
  const { speechSynthesis: synthesis, SpeechSynthesisUtterance: Utterance } = scope;
  if (!Recognizing || !synthesis || !Utterance) return undefined;
  return {
    recognizer: {
      listen(lang, events) {
        const recognition = new Recognizing();
        recognition.lang = LOCALES[lang];
        recognition.interimResults = true;
        let error: string | undefined;
        recognition.onresult = ({ results }) => {
          const all = Array.from(results);
          events.heard(all.map((result) => result[0].transcript).join('').trim(), all.every((result) => result.isFinal));
        };
        recognition.onerror = (event) => { error = event.error; };
        recognition.onend = () => events.ended(error);
        recognition.start();
        return () => {
          recognition.onresult = recognition.onerror = recognition.onend = null;
          recognition.abort();
        };
      },
    },
    speaker: {
      speak(parts, lang, done) {
        // Holding the utterances until the end matters: Chrome drops the events of a collected one.
        const queue = parts.map((part) => Object.assign(new Utterance(part), { lang: LOCALES[lang] }));
        let left = queue.length;
        const settle = () => { if (--left === 0) done(); };
        synthesis.cancel();
        for (const utterance of queue) {
          utterance.onend = utterance.onerror = settle;
          synthesis.speak(utterance);
        }
        return () => {
          for (const utterance of queue) utterance.onend = utterance.onerror = null;
          synthesis.cancel();
        };
      },
    },
  };
}

/** What is read of an answer: code blocks and tables are only named as skipped. */
export function spokenParts(text: string, lang: Language): string[] {
  return parseText(text).flatMap((block) => {
    if (block.kind === 'code') return t(lang, 'codeSkipped');
    if (block.kind === 'table') return t(lang, 'tableSkipped');
    return block.kind === 'list' ? block.items.map((item) => plainText(item.text)) : plainText(block.text);
  });
}

/** Whether words heard during a reading are the owner's: most of them are not in what is being read. */
export function isInterruption(heard: string, reading: string, final: boolean) {
  const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  // Spaces are dropped on this side so that a different word spacing still counts as the reading.
  const said = plain(reading);
  const words = heard.split(/\s+/).map(plain).filter(Boolean);
  const others = words.filter((word) => !said.includes(word)).length;
  // A lone unfinished word is often the reading itself, misheard.
  return others * 2 > words.length && (final || others > 1);
}
