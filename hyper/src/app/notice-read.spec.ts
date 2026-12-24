import { expect, it } from 'vitest';
import { markNoticeRead, noticeIsRead, parseNoticeMarks } from './notice-read';

it('preserves gaps and compacts only after earlier notices are read', () => {
  const notices = [1, 4, 9].map((id) => ({ id, project: null, summary: String(id) }));
  const later = markNoticeRead({ before: 1, read: [] }, notices[2], notices);
  expect(later).toEqual({ before: 1, read: [9] });
  expect(noticeIsRead(later, notices[1])).toBe(false);
  expect(markNoticeRead(later, notices[1], notices)).toEqual({ before: 9, read: [] });
  expect(parseNoticeMarks('{broken')).toBeNull();
  expect(parseNoticeMarks('{"before":1,"read":[0]}')).toBeNull();
});
