import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { roomStream, type Notice } from '../api/transport';
import { reportName } from '../api/reports';
import type { View } from '../app/store';
import { Messages } from '../chat/Messages';
import { emptyConversation, type Conversation } from '../chat/reduce';
import { safeLink } from '../chat/Report';
import { Sheet } from '../features/accounts/Sheet';
import { UpgradeNotice, type UpgradeProps } from '../features/upgrade/UpgradeNotice';
import { fill, t, type Language } from '../i18n/strings';

const noticeLabels = {
  done: 'done', question: 'question', stopped: 'stopped', 'account-switch': 'accountSwitch',
  'sign-in': 'signIn', 'preview-failed': 'previewFailed',
  'owner-returned': 'ownerReturned', 'screen-skipped': 'screenSkipped', rights: 'rightsRequest',
} as const;

export function Lobby({ notices, lang, open, upgrade }: {
  notices: Notice[]; lang: Language; open: (view: View) => void;
  /** None in an external session. */
  upgrade?: UpgradeProps;
}) {
  return (
    <>
      {upgrade && <UpgradeNotice lang={lang} {...upgrade} />}
      {notices.length > 0 && <Notices notices={notices} lang={lang} open={open} />}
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

// One line in the lobby, and every notice whole in a sheet that only that line opens (HYPER-29).
function Notices({ notices, lang, open }: { notices: Notice[]; lang: Language; open: (view: View) => void }) {
  const [shown, setShown] = useState(false);
  const close = () => setShown(false);
  const leave = (view: View) => { close(); open(view); };

  return (
    <>
      <div className="lobby-notices">
        <button type="button" aria-haspopup="dialog" onClick={() => setShown(true)}>
          {fill(t(lang, 'noticesCount'), { n: notices.length })}
        </button>
      </div>
      {shown && createPortal(
        <Sheet title={t(lang, 'notices')} close={close} dismissable>
          <div className="room-notices">
            {notices.map(({ id, at, project, kind, summary, links }, index) => {
              const view = project && { id: project.id, stream: roomStream(project.id), title: project.name };
              const report = reportName(links?.report);
              const status = noticeLabels[kind as keyof typeof noticeLabels];
              return (
                <article className="chat-card" key={id ?? `${at}-${index}`}>
                  {project && <strong>{project.name}</strong>}
                  {status && <p>{t(lang, status)}</p>}
                  <p>{summary}</p>
                  <div className="chat-actions">
                    {view && <button onClick={() => leave(view)}>
                      {t(lang, 'openRoom')}
                    </button>}
                    {(links as { accounts?: unknown } | undefined)?.accounts === true && (
                      <button onClick={() => leave({ stream: 'accounts', screen: 'accounts' })}>{t(lang, 'accounts')}</button>
                    )}
                    {view && report && <button onClick={() => leave({ ...view, report })}>{t(lang, 'report')}</button>}
                    {links?.previews?.map((preview, i) => {
                      const href = safeLink(typeof preview === 'string' ? preview : preview.url);
                      return href && <a key={i} href={href} target="_blank" rel="noopener noreferrer">{typeof preview === 'string' ? t(lang, 'preview') : preview.name || t(lang, 'preview')}</a>;
                    })}
                  </div>
                </article>
              );
            })}
          </div>
          <div className="chat-actions">
            <button type="button" onClick={close}>{t(lang, 'close')}</button>
          </div>
        </Sheet>, document.body)}
    </>
  );
}
