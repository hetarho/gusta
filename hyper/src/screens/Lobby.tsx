import { useState } from 'react';
import { createPortal } from 'react-dom';
import { roomStream, type Notice } from '../api/transport';
import { reportName } from '../api/reports';
import type { View } from '../app/store';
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
  notices: Notice[]; lang: Language; open: (view: View) => void; upgrade: UpgradeProps;
}) {
  return (
    <>
      <UpgradeNotice lang={lang} {...upgrade} />
      {notices.length > 0 && <Notices notices={notices} lang={lang} open={open} />}
    </>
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
