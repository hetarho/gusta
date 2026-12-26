import { expect, it } from 'vitest';
import { markAllNoticesRead, markNoticeRead, noticeIsRead, parseNoticeMarks } from './notice-read';

it('preserves gaps and compacts only after earlier notices are read', () => {
  const notices = [1, 4, 9].map((id) => ({ id, project: null, summary: String(id) }));
  const later = markNoticeRead({ before: 1, read: [] }, notices[2], notices);
  expect(later).toEqual({ before: 1, read: [9] });
  expect(noticeIsRead(later, notices[1])).toBe(false);
  expect(markNoticeRead(later, notices[1], notices)).toEqual({ before: 9, read: [] });
  expect(parseNoticeMarks('{broken')).toBeNull();
  expect(parseNoticeMarks('{"before":1,"read":[0]}')).toBeNull();
});

it('marks every notice of the list read at once, and none that arrives later', () => {
  const notices = [9, 4, 1].map((id) => ({ id, project: null, summary: String(id) }));
  const marks = markAllNoticesRead({ before: 1, read: [9] }, notices);
  expect(marks).toEqual({ before: 9, read: [] });
  expect(notices.every((notice) => noticeIsRead(marks, notice))).toBe(true);
  expect(parseNoticeMarks(JSON.stringify(marks))).toEqual(marks);
  expect(noticeIsRead(marks, { id: 10, project: null, summary: 'Later' })).toBe(false);
  // Never lower, also when the list no longer holds what was read before.
  expect(markAllNoticesRead({ before: 12, read: [14] }, notices)).toEqual({ before: 12, read: [] });
  expect(markAllNoticesRead({ before: 3, read: [] }, [])).toEqual({ before: 3, read: [] });
});
