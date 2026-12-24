import { AnimatePresence } from 'motion/react';
import type { Notice } from '../../api/transport';
import { fill, t, type Language } from '../../i18n/strings';
import { dayLabel, timeLabel } from './day';
import { noticeKey, NoticeHead, NoticeText, type FollowLink } from './NoticeBody';
import { NoticeCard, STACK_DEPTH, type Way } from './NoticeCard';

/** The first of `notices` whole, on top of the next ones. `ways` holds where each one that was moved away went. */
export function UnreadNotices({ notices, lang, now, ways, moveAway, open }: {
  notices: Notice[]; lang: Language; now: () => Date;
  ways: ReadonlyMap<string, Way>; moveAway: (way: Way) => void; open: FollowLink;
}) {
  const following = notices.length - 1;
  return (
    <>
      <div className="notice-stack">
        <AnimatePresence initial={false} mode="popLayout">
          {notices.slice(0, STACK_DEPTH).map((notice, depth) => {
            const key = noticeKey(notice);
            const time = [dayLabel(lang, notice.at, now()), timeLabel(lang, notice.at)].filter(Boolean).join(' ');
            return (
              <NoticeCard key={key} depth={depth} way={() => ways.get(key)} moveAway={moveAway}>
                <div className="notice-head"><NoticeHead notice={notice} time={time} lang={lang} /></div>
                <NoticeText notice={notice} lang={lang} follow={open} />
              </NoticeCard>
            );
          })}
        </AnimatePresence>
        {!notices.length && (
          <p className="notice-empty" role="status">
            <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 13l4 4L19 7" />
            </svg>
            {t(lang, 'noticesAllRead')}
          </p>
        )}
      </div>
      {notices.length > 0 && (
        <div className="notice-next">
          <span role="status">{following ? fill(t(lang, 'noticesFollowing'), { n: following }) : t(lang, 'noticesLast')}</span>
          <button type="button" onClick={() => moveAway(-1)}>{t(lang, 'noticeNext')}</button>
        </div>
      )}
    </>
  );
}
