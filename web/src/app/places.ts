// The open conversations of the lobby or of one room (WEB-39): what the server said last, and over it what this device
// changed and the server has not answered yet.
import { conversationKey, splitKey, type ConversationList, type ConversationRecord } from '../api/conversations';
import type { Room } from '../api/transport';

export type Place = {
  /** The server's list was read. Until then a temporary conversation takes what the owner types. */
  listed: boolean;
  /** Every conversation this page knows, by id. */
  records: Record<string, ConversationRecord>;
  /** The server's tabs in their order, and its conversation used last. */
  order: string[];
  last: string | null;
  opening: string[];
  closing: string[];
  /** The conversation without an id of the server. */
  temporary?: string;
  shown: string;
};
type Places = { places: Record<string, Place> };

export const emptyRecord = (id: string, at: string): ConversationRecord =>
  ({ id, title: '', state: 'idle', status: '', open: true, at, result: null });

/** The tabs in the order they stand. Empty until the server's list was read. */
export function placeTabs(place: Place | undefined): ConversationRecord[] {
  if (!place?.listed) return [];
  const ids = new Set([...place.order.filter((id) => !place.closing.includes(id)), ...place.opening,
    ...(place.temporary ? [place.temporary] : [])]);
  return [...ids].flatMap((id) => place.records[id] ?? []);
}
export const openTabs = ({ places }: Places, stream: string) => placeTabs(places[stream]);

/** The key of the shown conversation of a place. With one conversation per place it is the stream itself. */
export function shownKey({ places }: Places, stream: string) {
  const shown = places[stream]?.shown;
  return shown ? conversationKey(stream, shown) : stream;
}

export function recordOf({ places }: Places, key: string) {
  const { stream, id } = splitKey(key);
  return id === undefined ? undefined : places[stream]?.records[id];
}

/** The conversation with the newest message (WEB-10). An empty one has no title, and the time it was opened. */
export function lastConversation(place: Place | undefined, openOnly: boolean): ConversationRecord | undefined {
  return Object.values(place?.records ?? {}).filter(({ title, open }) => title && (open || !openOnly))
    .reduce<ConversationRecord | undefined>((last, record) => last && last.at >= record.at ? last : record, undefined);
}

/** The room with the state of one conversation: another one that works does not hold it. */
export function conversationRoom(state: Places, room: Room | undefined, key: string) {
  const record = recordOf(state, key);
  return room && record ? { ...room, state: record.state, status: record.status } : room;
}

/** The tab to show on entering: the one this device showed last, else the one used last. `takes` leaves some out. */
export function tabToShow(place: Place, saved: string | null, takes: (record: ConversationRecord) => boolean = () => true) {
  const ids = placeTabs(place).filter(takes).map(({ id }) => id);
  return [saved, place.last].find((id) => id !== null && ids.includes(id)) ?? ids.at(-1);
}

export function withList(place: Place, { conversations, last }: ConversationList): Place {
  const order = conversations.map(({ id }) => id);
  const records = { ...place.records, ...Object.fromEntries(conversations.map((record) => [record.id, record])) };
  for (const id of place.order) if (!order.includes(id)) records[id] = { ...records[id], open: false };
  return { ...place, listed: true, records, order, last, opening: place.opening.filter((id) => !order.includes(id)) };
}
