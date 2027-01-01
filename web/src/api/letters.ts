// The letters between projects that a room sends and receives (WEB-75), as `GET /api/rooms/:id/letters` answers them. A `letter`
// event only says that there is something to read again.
import contract from '@contract';
import { routes } from './transport';

export type LetterState = 'waiting' | 'working' | 'done' | 'failed' | 'refused' | 'withdrawn';
const states = contract.letterStates as LetterState[];

/** `allow` and `refuse` in the receiving room, `withdraw` and `end` in the sending one. */
export type LetterAnswer = 'allow' | 'refuse' | 'withdraw' | 'end';
/** `project` is null once it is removed. */
export type LetterEnd = { project: string | null; name: string; conversation: string | null };
export type Letter = {
  id: string;
  state: LetterState;
  from: LetterEnd;
  /** `conversation`: where its card stands. `work`: the one that works on it. */
  to: LetterEnd & { work: string | null };
  /** `what`, `why`, `done` and `text` are written by a project or the owner: shown as text only. */
  what: string;
  why: string;
  done: string;
  /** The answer, the reason of a failure or the owner's words of a refusal. */
  text: string | null;
  commit: string | null;
  at: string;
};
/** A project whose letters the room takes no more. */
export type StoppedSender = { id: string; name: string };
/** A press on a letter or on a stopped project. `on`: the state of the letter when pressed, null for a stop. The other states
 * are those of `PublishPress`. */
export type LetterPress = { key: symbol; answer: LetterAnswer | 'take-back'; on: LetterState | null }
  & ({ state: 'sent' | 'taken' | 'unsure' | 'unheard' } | { state: 'refused'; reason: string });
export type LetterPresses = Record<string, LetterPress>;
/** What this page knows of one room: the letters of both directions, oldest first. `failed`: the last read. `presses` are by
 * letter id, `takeBacks` by the id of the stopped project. */
export type RoomLetters = { letters: Letter[]; stopped: StoppedSender[]; failed: boolean; presses: LetterPresses; takeBacks: LetterPresses };

type Fields = Record<string, unknown>;
const text = (value: unknown) => typeof value === 'string' ? value : '';
const maybe = (value: unknown) => text(value) || null;

function readEnd(data: unknown): LetterEnd {
  const { project, name, conversation } = (data ?? {}) as Fields;
  return { project: maybe(project), name: text(name), conversation: maybe(conversation) };
}

function readLetter(data: unknown): Letter | undefined {
  const { id, state, from, to, what, why, done, text: answer, commit, at } = (data ?? {}) as Fields;
  const known = states.find((name) => name === state);
  if (!text(id) || !known || !from || !to || typeof what !== 'string') return undefined;
  return {
    id: text(id), state: known, from: readEnd(from), to: { ...readEnd(to), work: maybe((to as Fields).work) },
    what, why: text(why), done: text(done), text: maybe(answer), commit: maybe(commit), at: text(at),
  };
}

/** undefined = not the server's answer. */
export function readLetters(data: unknown): Pick<RoomLetters, 'letters' | 'stopped'> | undefined {
  const { letters, stopped } = (data ?? {}) as Fields;
  if (!Array.isArray(letters) || !Array.isArray(stopped)) return undefined;
  return {
    letters: letters.flatMap((item) => readLetter(item) ?? []).sort((a, b) => a.at.localeCompare(b.at)),
    stopped: stopped.flatMap((entry) => {
      const { id, name } = (entry ?? {}) as Fields;
      return text(id) ? [{ id: text(id), name: text(name) || text(id) }] : [];
    }),
  };
}

/** The presses that a read leaves open: those whose target `open` still finds as it was pressed. Such a read refuses none of
 * them, because the server can get a press after it answered the read. It counts only for a press that was `taken` or `unsure`
 * when the read began (`before`). */
export function settleLetterPresses(presses: LetterPresses, before: LetterPresses, open: (id: string, press: LetterPress) => boolean): LetterPresses {
  return Object.fromEntries(Object.entries(presses).flatMap(([id, press]) => {
    if (!open(id, press)) return [];
    if (press !== before[id]) return [[id, press]];
    if (press.state === 'taken') return [];
    return [[id, press.state === 'unsure' ? { ...press, state: 'unheard' } : press]];
  }));
}

const path = (template: string, values: Record<string, string>) =>
  template.replace(/:(\w+)/g, (match, name) => name in values ? encodeURIComponent(values[name]) : match);
export const lettersPath = (project: string) => path(routes.letters.path, { id: project });
export const answerLetterPath = (project: string, letter: string) => path(routes.answerLetter.path, { id: project, letter });
export const takeLettersPath = (project: string, sender: string) => path(routes.takeLetters.path, { id: project, project: sender });
