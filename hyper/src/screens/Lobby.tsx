import { useLayoutEffect, useRef, useState } from 'react';
import type { Notice } from '../api/transport';
import type { View } from '../app/store';
import { Messages } from '../chat/Messages';
import { emptyConversation, type Conversation } from '../chat/reduce';
import { NoticePanel } from '../features/notices/NoticePanel';
import { UpgradeNotice, type UpgradeProps } from '../features/upgrade/UpgradeNotice';
import { t, type Language } from '../i18n/strings';

type NoticeProps = {
  notices: Notice[]; unread: Notice[]; read: (notice: Notice) => void; lang: Language; open: (view: View) => void;
};

export function Lobby({ upgrade, ...line }: NoticeProps & {
  /** None in an external session. */
  upgrade?: UpgradeProps;
}) {
  return (
    <>
      <div className="photo photo-lobby" aria-hidden="true" />
      {upgrade && <UpgradeNotice lang={line.lang} {...upgrade} />}
      {line.notices.length > 0 && <NoticeLine {...line} />}
    </>
  );
}

// The lobby of an external session: no input, no button and no setting card (HYPER-32).
export function LobbyRecord({ lang, readable, conversation = emptyConversation }: {
  lang: Language; readable: boolean; conversation?: Conversation;
}) {
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (list.current && follow.current) list.current.scrollTop = list.current.scrollHeight;
  });
  if (!readable) return <div className="chat-scroll"><p className="chat-card">{t(lang, 'externalNoLobby')}</p></div>;
  const { questions } = conversation;
  return (
    <div ref={list} className="chat-scroll" onScroll={({ currentTarget }) => {
      follow.current = currentTarget.scrollHeight - currentTarget.clientHeight - currentTarget.scrollTop <= 48;
    }}>
      {/* A message still waiting has a button to take it back. Without actions a command is text. */}
      <Messages lang={lang} conversation={{ ...conversation, waiting: undefined }} actions={{}}
        online={false} withdraw={() => {}} />
      {Array.isArray(questions) && questions.map(({ text }, index) => <p className="chat-card" key={index}>{text}</p>)}
    </div>
  );
}

// One line in the lobby. Only a press on it opens the panel (HYPER-29).
function NoticeLine({ notices, unread, read, lang, open }: NoticeProps) {
  const [shown, setShown] = useState(false);
  const line = useRef<HTMLButtonElement>(null);
  return (
    <>
      <div className="lobby-notices">
        <button ref={line} type="button" className="notice-line" data-unread={unread.length > 0} aria-haspopup="dialog"
          aria-expanded={shown} onClick={() => setShown(true)}>
          {unread.length > 0 && <><span className="notice-badge">{unread.length}</span>{' '}</>}
          <span>{t(lang, unread.length ? 'notices' : 'noticesPast')}</span>
        </button>
      </div>
      <NoticePanel shown={shown} notices={notices} unread={unread} lang={lang} read={read} open={open}
        close={() => setShown(false)} opener={line} />
    </>
  );
}
