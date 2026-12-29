// A server that keeps several conversations per place, for specs: its lists, pages, tabs and journal (WEB-39).
import type { ConversationRecord, FrameEvent, Turn } from './conversations';
import { HttpError, type Connection, type ServerEvent } from './transport';
import type { ChatFrame } from '../chat/reduce';

export const conversationId = (count: number) => `00000000-0000-4000-8000-${String(count).padStart(12, '0')}`;
type Saved = { record: ConversationRecord; turns: Turn[]; answer?: FrameEvent; tail: FrameEvent[] };
type Place = { all: Map<string, Saved>; tabs: string[]; last: string | null };

/** `older`: a server that does not say where its events can be followed from, and does not know `closed=1`. */
export function conversationServer(streams: string[], { pageSize = 2, older = false } = {}) {
  const places = new Map<string, Place>(streams.map((stream) => [stream, { all: new Map(), tabs: [], last: null }]));
  const journal: ServerEvent[] = [];
  /** By `<conversation>/<waiting id>`, the messages that wait in an engine. */
  const waits = new Map<string, { text: string; photos: { mediaType: string; data: string }[] }>();
  let count = 0;
  let deliver: ((event: ServerEvent) => void) | undefined;
  let connection: ((state: Connection) => void) | undefined;
  let online = false;
  let sent = 0;

  function flush() {
    while (online && deliver && sent < journal.length) deliver(journal[sent++]!);
  }
  function append(stream: string, kind: string, data: unknown, conversation?: string) {
    const id = journal.length + 1;
    journal.push({ id, stream, kind, data, ...(conversation ? { conversation } : {}) } as ServerEvent);
    return id;
  }
  const recordOf = (place: Place, id: string) => ({ ...place.all.get(id)!.record, open: place.tabs.includes(id) });
  const announce = (stream: string, id: string) => append(stream, 'conversations', recordOf(places.get(stream)!, id), id);
  const missing = () => new HttpError(404, { error: 'There is no such conversation.' });

  /** A new conversation in the place. Its turns are saved already, and it is a tab unless `open` is false. */
  function add(stream: string, turns: [request: string, answer: string][] = [], open = true) {
    const place = places.get(stream)!, id = conversationId(++count);
    place.all.set(id, { turns: [], tail: [], record: {
      id, title: '', state: 'idle', status: '', open, at: new Date(count * 1000).toISOString(), result: null,
    } });
    if (open) {
      place.tabs.push(id);
      place.last = id;
    }
    for (const [request, answer] of turns) {
      say(stream, id, { type: 'start', text: request, speaker: 'claude' });
      say(stream, id, { type: 'answer', text: answer });
    }
    return id;
  }

  function say(stream: string, id: string, data: ChatFrame) {
    const saved = places.get(stream)!.all.get(id)!;
    const event = { id: append(stream, 'frame', data, id), data };
    saved.tail.push(event);
    if (data.type === 'start') Object.assign(saved.record, { title: saved.record.title || data.text, state: 'working' });
    if (data.type === 'answer') {
      const start = saved.tail.findLast((entry) => entry.data.type === 'start');
      if (start?.data.type === 'start') saved.turns.push({
        id: `turn-${event.id}`, request: start.data.text, provider: 'claude', answer: data.text,
        ...(start.data.author === 'planner' ? { parts: [{ messages: [start.data.text], authors: ['planner' as const], text: data.text }] } : {}),
      });
      Object.assign(saved, { answer: event, tail: [] });
      Object.assign(saved.record, { state: 'idle', result: event.id });
    }
    if (data.type === 'start' || data.type === 'answer') announce(stream, id);
    flush();
  }

  function parse(path: string) {
    const url = new URL(path, 'http://server');
    const [, place, id, rest, conversation] = /^\/api\/(lobby|rooms\/([^/]+))\/(conversations?|frame)(?:\/([^/]+))?$/.exec(url.pathname) ?? [];
    const stream = id ? `room:${decodeURIComponent(id)}` : 'lobby';
    return place && places.has(stream) ? { stream, place: places.get(stream)!, rest, conversation, query: url.searchParams } : undefined;
  }

  /** Undefined for a path that is not about conversations. */
  function get(path: string): unknown {
    const [, waiting] = /^\/api\/(?:lobby|rooms\/[^/]+)\/conversations\/([^/]+\/waiting\/[^/]+)$/.exec(path) ?? [];
    if (waiting) return waits.get(waiting.replace('/waiting/', '/'));
    const asked = parse(path);
    if (!asked || asked.rest !== 'conversations') return undefined;
    const { place, conversation, query } = asked;
    const before = query.get('before');
    if (!conversation) {
      const at = older ? {} : { at: journal.length };
      if (query.get('open') === '1') return { conversations: place.tabs.map((id) => recordOf(place, id)), next: null, last: place.last, ...at };
      if (query.get('closed') === '1' && !older) {
        const closed = [...place.all.keys()].map((id) => recordOf(place, id)).filter(({ open, state, result }) => !open && (state !== 'idle' || result !== null));
        return { conversations: closed, next: null, last: place.last, ...at };
      }
      const all = [...place.all.keys()].map((id) => recordOf(place, id)).sort((a, b) => b.at.localeCompare(a.at))
        .filter(({ at }) => !before || at < before);
      const conversations = all.slice(0, pageSize);
      return { conversations, next: all.length > conversations.length ? conversations.at(-1)!.at : null, last: place.last, ...at };
    }
    const saved = place.all.get(conversation);
    if (!saved) throw missing();
    const end = before ? saved.turns.findIndex(({ id }) => id === before) : saved.turns.length;
    const start = Math.max(0, end - pageSize);
    return {
      conversation: recordOf(place, conversation), turns: saved.turns.slice(start, end), next: start ? saved.turns[start]!.id : null,
      at: journal.length, standing: before || !saved.answer ? [] : [saved.answer], frames: before ? [] : [...saved.tail],
    };
  }

  function post(path: string, body: Record<string, unknown>): unknown {
    const asked = parse(path);
    if (!asked) return undefined;
    const { stream, place, rest, conversation } = asked;
    if (rest === 'conversation') {
      const empty = place.tabs.find((id) => !place.all.get(id)!.record.title && !place.all.get(id)!.record.mark);
      const id = empty ?? add(stream);
      place.last = id;
      announce(stream, id);
      flush();
      return recordOf(place, id);
    }
    const id = conversation ?? body.conversation as string;
    if (!place.all.has(id)) throw missing();
    if (rest === 'frame') {
      if (body.type === 'send' && !place.tabs.includes(id)) place.tabs.push(id);
      if (body.type === 'send') place.last = id;
      return {};
    }
    if (body.open && !place.tabs.includes(id)) place.tabs.push(id);
    if (!body.open) {
      place.tabs = place.tabs.filter((entry) => entry !== id);
      if (!place.tabs.length) add(stream);
      else if (place.last === id) place.last = place.tabs.at(-1)!;
    }
    announce(stream, id);
    flush();
    return recordOf(place, id);
  }

  return {
    add, say, get, post, waits,
    record: (stream: string, id: string) => recordOf(places.get(stream)!, id),
    /** Changes a record without an event. */
    change(stream: string, id: string, now: Partial<ConversationRecord>) {
      Object.assign(places.get(stream)!.all.get(id)!.record, now);
    },
    /** One more event, of any kind. */
    tell(stream: string, kind: string, data: unknown) {
      const id = append(stream, kind, data);
      flush();
      return id;
    },
    /** The page's event stream, from the event after `after` on. It replays what came while it was cut. */
    listen(onEvent: (event: ServerEvent) => void, onState: (state: Connection) => void, after = 0) {
      sent = after;
      deliver = onEvent;
      connection = onState;
      online = true;
      onState('online');
      flush();
    },
    /** What comes from now on stays on its way until the returned function is called. */
    delay() {
      online = false;
      return () => { online = true; flush(); };
    },
    /** `dropped`: the journal no longer holds what came meanwhile. */
    connect(state: 'online' | 'lost', dropped = false) {
      if (dropped) sent = journal.length;
      online = state === 'online';
      connection!(state);
      flush();
    },
  };
}
