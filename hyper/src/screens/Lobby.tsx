import { roomStream, type Notice } from '../api/transport';
import { reportName } from '../api/reports';
import type { View } from '../app/store';
import { safeLink } from '../chat/Report';
import { UpgradeNotice, type UpgradeProps } from '../features/upgrade/UpgradeNotice';
import { t, type Language } from '../i18n/strings';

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
      {notices.length > 0 && <NoticeList notices={notices} lang={lang} open={open} />}
    </>
  );
}

function NoticeList({ notices, lang, open }: { notices: Notice[]; lang: Language; open: (view: View) => void }) {
  return (
    <details className="lobby-notices" open>
      <summary>{t(lang, 'notices')}</summary>
      <div className="notice-list">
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
                {view && <button onClick={() => open(view)}>
                  {t(lang, 'openRoom')}
                </button>}
                {(links as { accounts?: unknown } | undefined)?.accounts === true && (
                  <button onClick={() => open({ stream: 'accounts', screen: 'accounts' })}>{t(lang, 'accounts')}</button>
                )}
                {view && report && <button onClick={() => open({ ...view, report })}>{t(lang, 'report')}</button>}
                {links?.previews?.map((preview, i) => {
                  const href = safeLink(typeof preview === 'string' ? preview : preview.url);
                  return href && <a key={i} href={href} target="_blank" rel="noopener noreferrer">{typeof preview === 'string' ? t(lang, 'preview') : preview.name || t(lang, 'preview')}</a>;
                })}
              </div>
            </article>
          );
        })}
      </div>
    </details>
  );
}
