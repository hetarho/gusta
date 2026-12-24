import { useId, useState } from 'react';
import type { Notice } from '../../api/transport';
import { t, type Language } from '../../i18n/strings';
import { dayLabel, timeLabel } from './day';
import { NoticeHead, noticeKey, NoticeText, type FollowLink } from './NoticeBody';

function NoticeRow({ notice, unread, lang, read, open }: {
  notice: Notice; unread: boolean; lang: Language; read: (notice: Notice) => void; open: FollowLink;
}) {
  const [whole, setWhole] = useState(false);
  const textId = useId();
  return (
    <li>
      <button type="button" className="notice-row" aria-expanded={whole} aria-controls={whole ? textId : undefined}
        onClick={() => { setWhole(!whole); read(notice); }}>
        <NoticeHead notice={notice} time={timeLabel(lang, notice.at)} lang={lang}>
          {!whole && <small>{notice.summary}</small>}
        </NoticeHead>
        {unread && <span className="unread-dot" role="img" aria-label={t(lang, 'noticesUnread')} />}
      </button>
      {whole && <div id={textId} className="notice-whole"><NoticeText notice={notice} lang={lang} follow={open} /></div>}
    </li>
  );
}

/** Every notice by day. `notices` come newest first. */
export function NoticeList({ notices, unread, lang, now, read, open }: {
  notices: Notice[]; unread: Notice[]; lang: Language; now: () => Date; read: (notice: Notice) => void; open: FollowLink;
}) {
  const today = now();
  const unreadKeys = new Set(unread.map(noticeKey));
  const days: { label: string; notices: Notice[] }[] = [];
  for (const notice of notices) {
    const label = dayLabel(lang, notice.at, today);
    const last = days[days.length - 1];
    if (last?.label === label) last.notices.push(notice);
    else days.push({ label, notices: [notice] });
  }
  return (
    <div className="notice-days">
      {days.map((day) => (
        <section key={day.label}>
          {day.label && <h3>{day.label}</h3>}
          <ul>
            {day.notices.map((notice) => (
              <NoticeRow key={noticeKey(notice)} notice={notice} unread={unreadKeys.has(noticeKey(notice))}
                lang={lang} read={read} open={open} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
