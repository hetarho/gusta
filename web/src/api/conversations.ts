// The conversations of the lobby and of each room (WEB-39, WEB-40): the server's records and pages, checked, and
// the names this page keeps them under. A place is named by its stream.
import {
  answerMessage, authorOf, emptyConversation, partDetails, readAnswerDetails, reduceConversation, serverLine,
  type ChatFrame, type Conversation, type Message, type TurnPart,
} from '../chat/reduce';
import type { Attachment } from '../features/attach/image';
import { lobbyStream, roomStates, roomStream, routes, type RoomState } from './transport';

export type ConversationRecord = {
  id: string;
  /** The start of the first message. '' for an empty conversation. */
  title: string;
  state: RoomState;
  status: string;
  /** Whether it is a tab. */
  open: boolean;
  at: string;
  /** The event id of its last ended turn or run. */
  result: number | null;
  /** The conversation of a Yammy run until the owner's first message there (WEB-64). */
  mark?: 'yammy';
};
export type ConversationList = {
  conversations: ConversationRecord[]; next: string | null; last: string | null;
  /** The event id of this answer. null with a server that does not tell it. */
  at: number | null;
};
export type Turn = {
  id: string; request: string; provider?: string; answer?: string; ended?: Message['ended']; written?: string;
  /** The same messages and texts one by one, with the lines the server told while it worked. The others are joined. */
  parts?: TurnPart[];
  answerDetails?: Message['answerDetails'];
  completedAnswers?: number;
  /** The lines the server told between the turn before and this one, such as the end of a publish request. */
  told?: string[];
};
export type FrameEvent = { id: number; at?: string; data: ChatFrame };
export type ConversationPage = {
  conversation: ConversationRecord;
  turns: Turn[];
  /** The lines the server told after the last turn that `frames` does not hold. */
  told?: string[];
  next: string | null;
  /** The event id of this answer: only later events are new. */
  at: number;
  /** The frames that still hold, then those since the last turn in `turns`. */
  standing: FrameEvent[];
  frames: FrameEvent[];
};

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const TEMPORARY = /^new-\d+$/;
const roomPrefix = roomStream('');

export const temporaryId = (count: number) => `new-${count}`;
export const isTemporary = (id: string | undefined) => id !== undefined && TEMPORARY.test(id);
export const conversationKey = (stream: string, id: string) => `${stream}/${id}`;

/** A stream without a conversation is a key too: of a server that has one conversation per place. */
export function splitKey(key: string): { stream: string; id?: string } {
  const at = key.lastIndexOf('/');
  const id = key.slice(at + 1);
  return at > 0 && (UUID.test(id) || TEMPORARY.test(id)) ? { stream: key.slice(0, at), id } : { stream: key };
}

type LobbyRoute = 'newLobbyConversation' | 'lobbyConversations' | 'lobbyConversation' | 'openLobbyConversation' | 'lobbyWaiting' | 'lobbyFiles' | 'uploadLobbyFile' | 'removeLobbyFile';
type RoomRoute = 'newRoomConversation' | 'roomConversations' | 'roomConversation' | 'openRoomConversation' | 'roomWaiting' | 'roomFiles' | 'uploadRoomFile' | 'removeRoomFile';
const pathOf = (stream: string, lobby: LobbyRoute, room: RoomRoute) => stream === lobbyStream ? routes[lobby].path
  : routes[room].path.replace(':id', encodeURIComponent(stream.slice(roomPrefix.length)));

export const newConversationPath = (stream: string) => pathOf(stream, 'newLobbyConversation', 'newRoomConversation');
export const openTabsPath = (stream: string) => `${pathOf(stream, 'lobbyConversations', 'roomConversations')}?open=1`;
/** The closed ones that can need the owner. An older server answers the first page of the past list. */
export const closedPath = (stream: string) => `${pathOf(stream, 'lobbyConversations', 'roomConversations')}?closed=1`;
export function pastPath(stream: string, before?: string | null) {
  const path = pathOf(stream, 'lobbyConversations', 'roomConversations');
  return before ? `${path}?before=${encodeURIComponent(before)}` : path;
}
export function pagePath(stream: string, id: string, before?: string) {
  const path = pathOf(stream, 'lobbyConversation', 'roomConversation').replace(':conversation', encodeURIComponent(id));
  return before ? `${path}?before=${encodeURIComponent(before)}` : path;
}
export const setOpenPath = (stream: string, id: string) =>
  pathOf(stream, 'openLobbyConversation', 'openRoomConversation').replace(':conversation', encodeURIComponent(id));
export const waitingPath = (stream: string, id: string, waiting: string) => pathOf(stream, 'lobbyWaiting', 'roomWaiting')
  .replace(':conversation', encodeURIComponent(id)).replace(':waiting', encodeURIComponent(waiting));

export const filesPath = (key: string) => pathOf(splitKey(key).stream, 'lobbyFiles', 'roomFiles');
export const uploadFilePath = (key: string, name: string) =>
  `${pathOf(splitKey(key).stream, 'uploadLobbyFile', 'uploadRoomFile')}?${new URLSearchParams({ name })}`;
export const filePath = (key: string, id: string) =>
  pathOf(splitKey(key).stream, 'removeLobbyFile', 'removeRoomFile').replace(':file', encodeURIComponent(id));


const fields = (data: unknown) => (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
const textOf = (value: unknown) => typeof value === 'string' ? value : '';
const cursorOf = (value: unknown) => typeof value === 'string' && value ? value : null;
const eventId = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? value : null;

export function readConversationRecord(data: unknown): ConversationRecord | undefined {
  const { id, title, state, status, open, at, result, mark } = fields(data);
  if (typeof id !== 'string' || !UUID.test(id)) return undefined;
  return {
    id, title: textOf(title), state: roomStates.find((entry) => entry === state) ?? 'idle', status: textOf(status),
    open: open === true, at: textOf(at), result: eventId(result), ...(mark === 'yammy' ? { mark } : {}),
  };
}

/** A message that waits in the engine, as its writer sent it. */
export function readWaitingMessage(data: unknown): { text: string; photos: Attachment[] } | undefined {
  const { text, photos } = fields(data);
  if (typeof text !== 'string' || !Array.isArray(photos) || !photos.length) return undefined;
  const read = photos.map(fields).map(({ mediaType, data }) => ({ mediaType: textOf(mediaType), data: textOf(data) }));
  return read.every(({ mediaType, data }) => mediaType && data) ? { text, photos: read } : undefined;
}

export function readConversationList(data: unknown): ConversationList | undefined {
  const { conversations, next, last, at } = fields(data);
  if (!Array.isArray(conversations)) return undefined;
  return {
    conversations: conversations.flatMap((entry) => readConversationRecord(entry) ?? []),
    next: cursorOf(next), last: cursorOf(last), at: eventId(at),
  };
}

const toldLines = (data: unknown) => {
  const lines = Array.isArray(data) ? data.filter((line): line is string => typeof line === 'string') : [];
  return lines.length ? { told: lines } : {};
};

// One for each message, or none where all are the owner's (ARCH-51).
function readAuthors(messages: unknown[], data: unknown): Pick<TurnPart, 'authors'> {
  if (!Array.isArray(data)) return {};
  const authors = messages.map((_, index) => authorOf(data[index] ?? null).author ?? 'owner');
  return authors.some((author) => author !== 'owner') ? { authors } : {};
}

// All or none: the joined texts take the place of parts that cannot be read.
function readParts(data: unknown): TurnPart[] | undefined {
  if (!Array.isArray(data) || !data.length) return undefined;
  // An answer that followed the end of background work has no message (ARCH-13).
  const parts = data.map(fields).flatMap(({ messages, authors, text, at, told }) =>
    Array.isArray(messages) && (messages.length || (typeof text === 'string' && text)) && messages.every((message) => typeof message === 'string')
      ? [{ messages: messages as string[], ...readAuthors(messages, authors), ...(typeof text === 'string' ? { text, ...(typeof at === 'string' ? { at } : {}) } : {}), ...toldLines(told) }] : []);
  return parts.length === data.length ? parts : undefined;
}

const endings = ['failed', 'stopped', 'cut'] as const;
function readTurn(data: unknown): Turn[] {
  const { id, request, provider, answer, ended, written, parts: split, told, answerDetails, completedAnswers } = fields(data);
  const parts = readParts(split), details = readAnswerDetails(answerDetails);
  if (typeof id !== 'string' || typeof request !== 'string') return [];
  return [{
    id, request,
    ...(details && { answerDetails: details }),
    ...(typeof completedAnswers === 'number' && Number.isSafeInteger(completedAnswers) && completedAnswers > 0 ? { completedAnswers } : {}),
    ...(typeof provider === 'string' ? { provider } : {}),
    ...(typeof answer === 'string' ? { answer } : {}),
    ...(endings.some((entry) => entry === ended) ? { ended: ended as Turn['ended'] } : {}),
    ...(typeof written === 'string' ? { written } : {}),
    ...(parts ? { parts } : {}),
    ...toldLines(told),
  }];
}

function readFrames(data: unknown): FrameEvent[] {
  return !Array.isArray(data) ? [] : data.flatMap((entry) => {
    const { id, at, data: frame } = fields(entry);
    const known = eventId(id);
    return known === null || typeof fields(frame).type !== 'string' ? []
      : [{ id: known, at: textOf(at), data: frame as ChatFrame }];
  });
}

export function readConversationPage(data: unknown): ConversationPage | undefined {
  const { conversation, turns, told, next, at, standing, frames } = fields(data);
  const record = readConversationRecord(conversation), head = eventId(at);
  if (!record || head === null || !Array.isArray(turns)) return undefined;
  return {
    conversation: record, turns: turns.flatMap(readTurn), ...toldLines(told), next: cursorOf(next), at: head,
    standing: readFrames(standing), frames: readFrames(frames),
  };
}

const toldMessages = (told: string[] = []): Message[] => told.map(serverLine);

function savedDetails({ answerDetails, provider, ended }: Turn) {
  return answerDetails ?? (!ended ? readAnswerDetails({ tool: provider }) : undefined);
}

export const turnMessages = (turns: Turn[]): Message[] => turns.flatMap((turn) => {
  const { told, request, provider = 'assistant', answer, ended, written,
    parts = [{ messages: [request], text: ended ? written : answer }] } = turn;
  const details = partDetails(parts, savedDetails(turn), !!ended, turn.completedAnswers);
  return [...toldMessages(told), ...parts.flatMap(({ messages, authors, text, at, told: during }, index) => {
    const said = messages.map((message, of) => ({ who: 'user', text: message, ...authorOf(authors?.[of]) })), lines = toldMessages(during);
    const answerDetails = details[index];
    const mark = ended && index === parts.length - 1 ? ended : undefined;
    if (mark && !text && said.length) return [...said.slice(0, -1), { ...said.at(-1)!, ended: mark }, ...lines];
    return [...said, ...lines, ...(text ? [{ who: mark ? 'assistant' : provider, text, ...(at && { at }),
      ...(mark && { ended: mark }), ...(answerDetails && { answerDetails }) }] : [])];
  })];
});

/**
 * The conversation a page shows. `previous` is what was shown of it up to the event `seen`: only a turn that ended after
 * it counts as one that ended while this page was open.
 */
export function conversationOfPage(turns: Turn[], { standing, frames, told }: Pick<ConversationPage, 'standing' | 'frames' | 'told'>,
  previous?: Conversation, seen = Infinity): Conversation {
  let last = turns.at(-1);
  const standingAnswer = standing.findLast(({ data }) => data.type === 'answer')?.data;
  if (last && standingAnswer?.type === 'answer' && !!last.ended === !!standingAnswer.error) {
    last = { ...last, answerDetails: last.answerDetails ?? readAnswerDetails(standingAnswer.answerDetails),
      completedAnswers: last.completedAnswers ?? standingAnswer.completedAnswers };
    turns = turns.with(-1, last);
  }
  const planned = last?.parts?.some(({ authors }) => authors);
  let shown: Conversation = {
    ...emptyConversation, messages: turnMessages(turns), speaker: turns.findLast(({ provider }) => provider)?.provider,
    asked: planned ? undefined : last?.request, images: previous?.images, finished: previous?.finished, reply: previous?.reply,
  };
  let answered = false;
  function take({ id, at, data }: FrameEvent) {
    const { finished, reply } = shown;
    shown = reduceConversation(shown, data, Date.parse(at ?? '') || 0);
    if (id <= seen) shown = { ...shown, finished, reply };
    else if (data.type === 'answer') answered = true;
  }
  for (const event of standing) {
    const { asked } = shown;
    if (event.data.type === 'answer') {
      // It is the answer of the last turn once more, with its buttons and its proposal.
      const { text, choices, several, error } = event.data;
      const { messages } = shown;
      // The turn's record has the kept text and how it ended: the frame adds it no second time.
      take(error && last?.written ? { ...event, data: { ...event.data, written: undefined } } : event);
      if (last?.answer && !error && (text.trim() || choices?.length)) {
        // The record has the text of the options, the frame has them as buttons.
        const parts: TurnPart[] = (event.data.parts ?? [{ messages: [last.request], text }])
          .map((part, index) => ({ ...part, authors: part.authors ?? last.parts?.[index]?.authors, told: last.parts?.[index]?.told })), end = parts.at(-1)!;
        shown = { ...shown, messages: [
          ...messages.slice(0, -turnMessages([last]).length),
          ...turnMessages([{ ...last, parts: [...parts.slice(0, -1), { messages: end.messages, authors: end.authors, told: end.told }] }]),
          ...answerMessage(end.text, choices, end.at, several, savedDetails(last)),
        ] };
      }
      // The summary of a run that ended before that turn left with it.
      shown = { ...shown, showRunSummary: false };
    } else {
      take(event);
      shown = { ...shown, asked };
    }
  }
  shown = { ...shown, messages: [...shown.messages, ...toldMessages(told)] };
  frames.forEach(take);
  // The owner may have put the setting card away.
  return previous && !answered && shown.suggestion ? { ...shown, suggestion: previous.suggestion } : shown;
}
