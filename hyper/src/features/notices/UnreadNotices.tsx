import type { Notice } from '../../api/transport';
import { fill, t, type Language } from '../../i18n/strings';
import { dayLabel, timeLabel } from './day';
import { NoticeHead, NoticeText, type FollowLink } from './NoticeBody';

/** The first of `notices` whole. `read` moves it away, `open` follows one of its links. */
export function UnreadNotices({ notices, lang, now, read, open }: {
  notices: Notice[]; lang: Language; now: () => Date; read: (notice: Notice) => void; open: FollowLink;
}) {
  const [top, ...following] = notices;
  if (!top) return <p className="notice-empty" role="status">{t(lang, 'noticesAllRead')}</p>;
  const time = [dayLabel(lang, top.at, now()), timeLabel(lang, top.at)].filter(Boolean).join(' ');
  return (
    <>
      <article className="notice-card">
        <div className="notice-head"><NoticeHead notice={top} time={time} lang={lang} /></div>
        <NoticeText notice={top} lang={lang} follow={open} />
      </article>
      <div className="notice-next">
        <span role="status">{following.length ? fill(t(lang, 'noticesFollowing'), { n: following.length }) : t(lang, 'noticesLast')}</span>
        <button type="button" onClick={() => read(top)}>{t(lang, 'noticeNext')}</button>
      </div>
    </>
  );
}
