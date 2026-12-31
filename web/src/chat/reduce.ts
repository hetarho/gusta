import { readAsked, type AskedDefault } from '../api/asked.ts';
import type { Attachment, ImageLimit } from '../features/attach/image';

type AnswerDetails = { tool?: string; model?: string; effort?: string };

// Match the core's answerFacts. A display name may already include its version and context window.
export function readAnswerDetails(value: unknown): AnswerDetails | undefined {
  if (!value || typeof value !== 'object') return;
  const field = (item: unknown) => typeof item === 'string' ? item.trim() : '';
  const raw = value as Record<string, unknown>;
  const tool = field(raw.tool), model = field(raw.model), effort = field(raw.effort);
  const details: AnswerDetails = {};
  if (['claude', 'codex', 'agy', 'openrouter'].includes(tool)) details.tool = tool;
  if (model.length <= 128 && !/^(?:sk-|(?:auto|automatic|default|unknown)$)/i.test(model)
    && /^[a-z0-9][\w.:-]*(?: \d+(?:\.\d+)*)?(?: ?\[[\w-]+\])?$/i.test(model)) details.model = model;
  if (['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(effort)) details.effort = effort;
  return Object.keys(details).length ? details : undefined;
}

// A cut may leave empty parts among the retained texts. Only texts count toward the finished prefix.
export function partDetails(parts: Pick<TurnPart, 'text'>[], details: AnswerDetails | undefined,
  ended: boolean, completed = 0, interim: Message[] = []) {
  const texts = parts.filter(({ text }) => text?.trim());
  const limit = !ended ? texts.length : Number.isSafeInteger(completed) && completed <= texts.length ? completed : 0;
  let index = 0;
  return parts.map(({ text }) => {
    if (!text?.trim() || index >= limit) return undefined;
    const earlier = interim[index++];
    return details ?? (earlier?.text === text ? earlier.answerDetails : undefined);
  });
}

type Other = 'planner' | 'server';
/** The author of a message as the server names it: absent for the owner, and what is not known is the planning agent. */
export const authorOf = (author: unknown): { author?: Other } => author === undefined || author === 'owner' ? {} : { author: author === 'server' ? author : 'planner' };

/** `choices` are the options of a coordinator's question, `several` says that it takes more than one of them (ARCH-23). */
export type Message = {
  who: string; text: string;
  /** Written by the planning agent of a Yammy run (ARCH-51), or by the server, which asks the coordinator for something:
   * `who` is `user`, and it is never the owner's word. */
  author?: Other;
  choices?: string[]; several?: boolean;
  answerDetails?: AnswerDetails;
  /** When an answer was written, where a turn has several (ARCH-13). */
  at?: string;
  /** Passed to the working turn (ARCH-13). Marked until that turn ends. */
  passed?: { id: string; read?: boolean };
  /** Written before the working turn read the message below it. The end of the turn tells what stays of it. */
  interim?: true;
  /** How a turn without a whole answer ended (WEB-25): on its kept text, or else on the owner's message. */
  ended?: 'failed' | 'stopped' | 'cut';
  /** A line the server itself wrote, marked by this client: it is no answer of the coordinator (ARCH-23). */
  server?: true;
};
/** A line the server told in the conversation, live or saved. */
export const serverLine = (text: string): Message => ({ who: 'assistant', text, server: true });
/** Whether the question at `index` still takes a press (ARCH-23): no message of the owner and no answer of the
 * coordinator follows it. What the planning agent writes answers nothing (ARCH-51). `messages` has all that follows, those waiting or still to be sent too. */
export const questionOpen = (messages: Message[], index: number) => messages.slice(index + 1).every(({ server, author }) => server || author);
/** The lines of an answer, each of which may equal an option of a question that takes several (ARCH-23). */
export const answerLines = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);
/** The options of `question` that `text` answers, in the order of the question. Empty when it is no answer by its buttons. */
export function answeredOptions({ choices = [], several }: Message, text: string) {
  const lines = several ? answerLines(text) : [text];
  return lines.length > 0 && lines.every((line) => choices.includes(line)) ? choices.filter((option) => lines.includes(option)) : [];
}
/** As the server tells it: the message of an ended turn carries the text written until then. */
export type SavedMessage = Message & { written?: string };
/** Of a turn whose session read several messages or answered several times (ARCH-13): those read together, what it wrote
 * after reading them and when. An answer that followed the end of background work has no message.
 * `authors`: one for each message, absent where all are the owner's (ARCH-51).
 * `told`: the lines the server told in between, in a saved turn only. */
export type TurnPart = { messages: string[]; authors?: ('owner' | Other)[]; text?: string; at?: string; told?: string[] };
export type Plan = {
  /** `tasks`: how many each step covers. `done`: how many of the current step's are integrated (ARCH-8). */
  plan?: { steps: string[]; completed: number; tasks?: number[]; done?: number };
  work?: { total: number; completed: number };
  check?: { index?: number; total?: number; elapsed?: number; quiet?: number; task?: string };
  /** Delegated work the turn waits for (ARCH-8): one entry for each running task. */
  delegated?: { task: string; phase: string; completed: number; total: number }[];
};
export type RunStatus = { deadline?: string | number | null; step?: string; saved?: number; held?: number };
export type Run = { status?: RunStatus | null; unreadable?: { reason: string }; stopFailed?: boolean; stopReason?: string };
/** `images`: how many it carries. `photos`: those, once this page has them. Its text then names none. */
export type Waiting = { id: string; text: string; author?: Other; images?: number; photos?: Attachment[] };
export type RunSummary = { saved?: { title: string }[]; held?: { item: number; reason?: string }[]; unavailable?: boolean; limit?: string };
type Options = { text: string; options: { label: string; text?: string }[] };
type Approval = { id: string; action?: string; work?: string; preview?: string };
export type SettingSuggestion = {
  key: 'agents' | 'yammy-level'; value: string; why: string; current: string;
  /** The message a coordinator received: saving runs it again. */
  request: string;
};
/** How long the next message still reads the prompt cache (WEB-65). `at`: the time of the tool's last response in ms. */
export type PromptCache = { at: number; minutes: number; least?: true };
export type SetupReply = { request: number; result?: unknown; error?: string; saved?: boolean };

export type Conversation = {
  messages: Message[];
  partial: string;
  active: boolean;
  /** `waited`: when the session began to wait for its background work (ARCH-13), while it waits. */
  turn?: { started: number; updated: number; activity?: string; waited?: number };
  plan?: Plan;
  approval?: Approval | null;
  questions?: Options[] | { count: number; work?: string } | null;
  run?: Run;
  /** The server keeps a message sent during a turn or a run (ARCH-13). */
  canWait?: boolean;
  /** Messages sent during a turn and not yet delivered, in the order sent. */
  waiting?: Waiting[];
  /** Passed messages the ending turn gave back unread: they wait ahead of the others, in the order sent. */
  returned?: string[];
  report?: RunSummary;
  showRunSummary?: boolean;
  error?: string;
  images?: ImageLimit;
  asked?: string;
  /** The tool of the latest turn that named one, and the model that the latest answer reported. */
  speaker?: string;
  ran?: { model: string; tool?: string };
  /** Of the latest answer, with the model and the tool of that answer: a cache belongs to one model. */
  cache?: PromptCache & { model: string; tool?: string };
  suggestion?: SettingSuggestion;
  /** The candidate an answer asked about (WEB-56). It waits for a press, whatever is sent meanwhile. */
  learned?: AskedDefault;
  setup?: SetupReply;
  /** Turns that ended while this page was open, and the latest answer that had something to show. */
  finished?: number;
  reply?: { turn: number; text: string };
};

export type ChatFrame =
  | { type: 'ready'; images?: ImageLimit; waiting?: boolean }
  /** With `text` a message starts to wait; then it is `withdrawn` or `delivered`. */
  | { type: 'waiting'; id: string; text?: string; author?: string; images?: number; withdrawn?: boolean; delivered?: boolean; refused?: boolean }
  /**
   * With `text` a message is passed to the working turn; then it is `read` or `returned` to wait under its id.
   * `written`: the text since the read before it. Later `progress` has only what follows.
   */
  | { type: 'passed'; id: string; text?: string; author?: string; read?: boolean; written?: string; returned?: boolean }
  | { type: 'history'; messages: SavedMessage[]; updated?: boolean }
  /** `author`, here and on the two above, stands only on a message that is not the owner's. */
  | { type: 'start'; text: string; author?: string; speaker?: string | null }
  | { type: 'notice' | 'fatal'; text: string }
  | { type: 'progress'; text: string; activity?: string }
  /** An answer that ended while the turn goes on (ARCH-13). Later `progress` has only what follows. */
  | { type: 'answered'; text: string; at?: string; answerDetails?: AnswerDetails }
  | { type: 'plan'; snapshot: Plan }
  /** A turn without a whole answer: `written` is its kept text. `stopped` comes from a room, `cut` from a restart. */
  | { type: 'answer'; text: string; choices?: string[]; several?: boolean; error?: boolean; written?: string; stopped?: boolean; cut?: boolean;
    parts?: TurnPart[]; answerDetails?: AnswerDetails; completedAnswers?: number; approval?: Approval | null; setting?: Omit<SettingSuggestion, 'request'>; learned?: unknown; model?: string;
    /** The tool that ran `model`. The `start` frame of a lobby can name an earlier one. */
    tool?: string; cache?: PromptCache }
  | ({ type: 'setup' } & SetupReply)
  | { type: 'questions'; questions: Conversation['questions'] }
  | ({ type: 'run'; state: string; summary?: RunSummary } & Run);

export type InputFrame =
  | { type: 'send'; text: string; images?: number }
  | { type: 'attach'; index: number; mediaType: string; data: string }
  | { type: 'decision'; id: string; approve: boolean }
  | { type: 'stopRun' | 'runStatus' | 'interrupt' | 'dismissRun' }
  | { type: 'withdraw'; id: string }
  | { type: 'language'; language: 'en' | 'ko' }
  | { type: 'setup'; request: number }
  | { type: 'saveSetup'; request: number; yammyLevel: string; global: boolean; models?: Record<string, string | null> };

export const emptyConversation: Conversation = { messages: [], partial: '', active: false };

/** The kept text of an ended turn is a message of its own, with how the turn ended below it (ARCH-11). */
export function withKeptText({ written, ...message }: SavedMessage): Message[] {
  const { ended, ...request } = message;
  return written && ended ? [request, { who: 'assistant', text: written, ended }] : [message];
}

// The lobby marks no stopped turn: only its text tells it from a failed one (src/editor-chat.mjs).
const stoppedTexts = ['Request stopped.', '요청을 중단했습니다.'];
const endOf = ({ text, stopped, cut }: Extract<ChatFrame, { type: 'answer' }>): Message['ended'] =>
  cut ? 'cut' : stopped || stoppedTexts.includes(text) ? 'stopped' : 'failed';

function suggestionOf(setting: Omit<SettingSuggestion, 'request'> | undefined, request?: string) {
  if (!setting || !request || (setting.key !== 'agents' && setting.key !== 'yammy-level')
    || typeof setting.value !== 'string' || typeof setting.current !== 'string') return undefined;
  return { ...setting, request };
}

// The candidate a room's answer asks about, when the frame names one whole.
const learnedOf = (learned: unknown) => learned === undefined ? undefined : readAsked(learned);

// The marks leave with the turn. With `drop` (its engine is gone) the unread passed messages leave with them.
const unmarked = (messages: Message[], unread: 'keep' | 'drop') => messages
  .filter(({ passed }) => unread === 'keep' || !passed || passed.read)
  .map(({ passed, interim, ...message }) => message);

/** The place of the first message the working turn has not read, or the end. What it writes now stands there. */
export function firstUnread(messages: Message[]) {
  const at = messages.findIndex(({ passed }) => passed && !passed.read);
  return at < 0 ? messages.length : at;
}

export const answerMessage = (text = '', choices?: string[], at?: string, several?: boolean, answerDetails?: AnswerDetails): Message[] =>
  text.trim() || choices?.length ? [{ who: 'assistant', text, choices: choices?.length ? choices : undefined,
    ...(answerDetails && { answerDetails }), ...(choices?.length && several ? { several } : {}), ...(at ? { at } : {}) }] : [];

// The turn's messages with the text of each part but the last below them. Notices stay where they are. Undefined when
// this page did not see every message of the turn.
function withEarlierTexts(messages: Message[], parts: TurnPart[], details: Message['answerDetails'][]): Message[] | undefined {
  const start = messages.findLastIndex(({ who, passed }) => who === 'user' && !passed);
  const own = messages.flatMap(({ who }, index) => who === 'user' && index >= start ? [index] : []);
  // By the place among `own` of the message the answers stand above. Those after the last message stand at the end.
  const answers = new Map<number, Message[]>();
  let count = 0;
  for (const [index, part] of parts.slice(0, -1).entries()) {
    count += part.messages.length;
    answers.set(count, [...answers.get(count) ?? [], ...answerMessage(part.text, undefined, part.at, undefined, details[index])]);
  }
  count += parts.at(-1)?.messages.length ?? 0;
  if (start < 0 || own.length !== count) return undefined;
  return [...messages.flatMap((message, index) => [...answers.get(own.indexOf(index)) ?? [], message]), ...answers.get(count) ?? []];
}

// Without kept text the mark goes on the owner's last message of the turn, as the server tells it when read again.
function endedWithoutText(messages: Message[], ended: Message['ended']): Message[] {
  const last = messages.findLastIndex(({ who }) => who === 'user');
  return messages.map((message, index) => index === last ? { ...message, ended } : message);
}

export function reduceConversation(state: Conversation, frame: ChatFrame, at = 0): Conversation {
  if (state.turn) state = { ...state, turn: { ...state.turn, updated: Math.max(at, state.turn.updated) } };
  switch (frame.type) {
    case 'ready':
      return { ...state, active: false, turn: undefined, partial: '', plan: undefined, approval: null,
        messages: unmarked(state.messages, 'drop'), returned: undefined,
        questions: null, run: undefined, error: undefined, images: frame.images ?? state.images,
        asked: undefined, suggestion: undefined, learned: undefined, setup: undefined,
        // Waiting messages live in the engine: a new one holds none.
        canWait: frame.waiting === true, waiting: undefined };
    case 'history': {
      const last = state.messages.at(-1);
      if (frame.updated && !(state.active && last?.who === 'user' && last.text === '/clear')) return state;
      // An empty conversation has no run or model of its own: an earlier one's card and last model leave.
      return { ...state, messages: frame.messages.flatMap(({ author, ...message }) => withKeptText({ ...message, ...authorOf(author) })), partial: '', ran: frame.messages.length ? state.ran : undefined,
        cache: frame.messages.length ? state.cache : undefined,
        showRunSummary: frame.messages.length > 0 && state.showRunSummary };
    }
    case 'start': {
      const by = authorOf(frame.author);
      return { ...state, messages: [...state.messages, { who: 'user', text: frame.text, ...by }],
        active: true, turn: { started: at, updated: at }, partial: '', approval: null,
        plan: undefined, error: undefined, showRunSummary: false,
        // Sent again as the owner's when a setting is saved, so it is never the planning agent's.
        asked: frame.speaker && !by.author ? frame.text : undefined, speaker: frame.speaker ?? state.speaker, suggestion: undefined };
    }
    case 'waiting': {
      const others = (state.waiting ?? []).filter(({ id }) => id !== frame.id);
      // A delivered message leaves the list: the `start` that follows shows it as a normal one.
      if (frame.text === undefined) return { ...state, waiting: others };
      const at = state.returned?.includes(frame.id)
        ? others.filter(({ id }) => state.returned?.includes(id)).length : others.length;
      return { ...state, waiting: others.toSpliced(at, 0, { id: frame.id, text: frame.text, ...authorOf(frame.author), ...(frame.images ? { images: frame.images } : {}) }) };
    }
    case 'passed':
      if (frame.returned) {
        return { ...state, messages: state.messages.filter(({ passed }) => passed?.id !== frame.id),
          returned: [...state.returned ?? [], frame.id] };
      }
      if (frame.text !== undefined) {
        return { ...state, messages: [...state.messages, { who: 'user', text: frame.text, ...authorOf(frame.author), passed: { id: frame.id } }] };
      }
      if (frame.read) {
        const message = state.messages.find(({ passed }) => passed?.id === frame.id);
        if (!message || message.passed?.read) return state;
        const { written } = frame;
        return { ...state, partial: written ? '' : state.partial,
          messages: state.messages.filter((other) => other !== message).toSpliced(firstUnread(state.messages), 0,
            ...(written ? [{ who: 'assistant', text: written, interim: true as const }] : []),
            { ...message, passed: { id: frame.id, read: true } }) };
      }
      return state;
    case 'progress':
      return { ...state, partial: frame.text,
        turn: state.turn && { ...state.turn, activity: frame.activity,
          waited: frame.activity === 'waiting' ? state.turn.waited ?? at : undefined } };
    case 'answered':
      if (!state.active || !frame.text.trim()) return state;
      // It stands where the text being written stood: above the messages not read yet.
      return { ...state, partial: '', messages: state.messages.toSpliced(firstUnread(state.messages), 0,
        { ...answerMessage(frame.text, undefined, frame.at, undefined, readAnswerDetails(frame.answerDetails))[0], interim: true }) };
    case 'plan':
      return { ...state, plan: frame.snapshot };
    case 'answer': {
      const finished = (state.finished ?? 0) + 1;
      const choices = frame.choices?.length ? frame.choices : undefined;
      const shown = Boolean(frame.text.trim() || choices) && !frame.error;
      // The unread ones were returned before this frame, except by a turn that was cut.
      const unread = firstUnread(state.messages);
      const retained = state.messages.slice(0, unread);
      const turn = retained.filter(({ interim }) => !interim);
      const snapshot = readAnswerDetails(frame.answerDetails);
      const joined = frame.error ? frame.written : frame.text;
      const details = partDetails(frame.parts?.length ? frame.parts : [{ text: joined }], snapshot,
        !!frame.error, frame.completedAnswers, retained.filter(({ interim }) => interim));
      // A page read from the server tells the end of its last turn once more: that turn is not active here.
      const split = state.active && frame.parts?.length ? withEarlierTexts(turn, frame.parts, details) : undefined;
      let messages = split ?? turn;
      // In place of the streamed text, which leaves with `partial`. Without the parts it is the joined text.
      const end = split ? frame.parts?.at(-1) : undefined;
      const last = split ? end?.text : joined;
      const final = split || !frame.parts?.length ? details.at(-1) : undefined;
      if (!frame.error) messages = [...messages, ...answerMessage(last, choices, end?.at, frame.several, snapshot ?? final)];
      else if (last) messages = [...messages, { who: 'assistant', text: last, ended: endOf(frame),
        ...(final && { answerDetails: final }), ...(end?.at && { at: end.at }) }];
      else if (state.active) messages = endedWithoutText(messages, endOf(frame));
      messages = unmarked([...messages, ...state.messages.slice(unread)], 'keep');
      // What voice mode reads: the options follow the text as a list.
      const spoken = choices ? `${frame.text}\n\n${choices.map((option) => `- ${option}`).join('\n')}` : frame.text;
      // An answer of an earlier server names no tool.
      const ran = frame.model ? { model: frame.model, tool: frame.tool ?? state.speaker } : undefined;
      return { ...state, partial: '', active: false, turn: undefined, approval: frame.approval,
        error: frame.error ? frame.text : undefined, suggestion: suggestionOf(frame.setting, state.asked), learned: learnedOf(frame.learned) ?? state.learned,
        messages, returned: undefined, ran: ran ?? state.ran,
        cache: frame.cache && ran ? { ...frame.cache, ...ran } : undefined,
        finished, reply: shown ? { turn: finished, text: spoken } : state.reply };
    }
    case 'questions':
      return { ...state, questions: frame.questions };
    case 'setup':
      return { ...state, setup: { request: frame.request, result: frame.result, error: frame.error, saved: frame.saved } };
    case 'run':
      return frame.state === 'working'
        ? { ...state, run: { status: frame.status, unreadable: frame.unreadable, stopFailed: frame.stopFailed, stopReason: frame.stopReason } }
        : { ...state, run: undefined, report: frame.summary ?? state.report,
          showRunSummary: Boolean(frame.summary) };
    case 'notice':
      return { ...state, messages: [...state.messages, serverLine(frame.text)],
        // The engine can refuse a decision with a notice alone. The renewed proposal takes an answer again.
        approval: state.approval && { ...state.approval } };
    case 'fatal':
      return { ...state, active: false, turn: undefined, partial: '', approval: null, error: frame.text, waiting: undefined,
        messages: unmarked(state.messages, 'drop'), returned: undefined,
        finished: (state.finished ?? 0) + 1 };
    default:
      return state;
  }
}
