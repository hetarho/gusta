import type { Notice } from '../api/transport';

export type NoticeMarks = { before: number; read: number[] };
export const NOTICE_READ_KEY = 'hyper:notices-read';

export function parseNoticeMarks(value: string | null | undefined): NoticeMarks | null {
  try {
    const marks = JSON.parse(value ?? 'null');
    if (!marks || !Number.isSafeInteger(marks.before) || marks.before < 0 || !Array.isArray(marks.read)
      || !marks.read.every((id: unknown) => Number.isSafeInteger(id) && (id as number) > marks.before)) return null;
    return { before: marks.before, read: [...new Set(marks.read as number[])] };
  } catch { return null; }
}

export function noticeIsRead(marks: NoticeMarks, notice: Notice): boolean {
  return notice.id !== undefined && (notice.id <= marks.before || marks.read.includes(notice.id));
}

export function markNoticeRead(marks: NoticeMarks, notice: Notice, notices: Notice[]): NoticeMarks {
  if (notice.id === undefined || noticeIsRead(marks, notice)) return marks;
  const read = new Set([...marks.read, notice.id]);
  let before = marks.before;
  const ids = notices.flatMap(({ id }) => id !== undefined && id > before ? [id] : []).sort((a, b) => a - b);
  for (const id of ids) {
    if (!read.has(id)) break;
    before = id;
    read.delete(id);
  }
  return { before, read: [...read].filter((id) => id > before).sort((a, b) => a - b) };
}

/** Every notice of the list is read, also one that was never on top. One that arrives later is not. */
export function markAllNoticesRead(marks: NoticeMarks, notices: Notice[]): NoticeMarks {
  return { before: notices.reduce((highest, { id }) => Math.max(highest, id ?? 0), marks.before), read: [] };
}
