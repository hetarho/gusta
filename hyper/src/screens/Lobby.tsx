import { roomStream, type Notice } from '../api/transport';
import { safeLink } from '../chat/Report';
import { t, type Language } from '../i18n/strings';

const noticeLabels = {
  done: 'done', question: 'question', stopped: 'stopped', 'account-switch': 'accountSwitch',
  'sign-in': 'signIn', 'preview-failed': 'previewFailed',
} as const;

export function Lobby({ notices, lang, open }: {
  notices: Notice[]; lang: Language; open: (view: { stream: string; id: string; title: string }) => void;
}) {
  if (!notices.length) return null;
  return (
    <section className="notice-list" aria-label={t(lang, 'notices')}>
      {notices.map(({ id, at, project, kind, summary, links }, index) => {
        const status = noticeLabels[kind as keyof typeof noticeLabels];
        const report = safeLink(links?.report);
        return (
          <article className="chat-card" key={id ?? `${at}-${index}`}>
            <strong>{project?.name ?? t(lang, 'lobby')}</strong>
            {status && <p>{t(lang, status)}</p>}
            <p>{summary}</p>
            <div className="chat-actions">
              {project && <button onClick={() => open({ id: project.id, stream: roomStream(project.id), title: project.name })}>
                {t(lang, 'openRoom')}
              </button>}
              {report && <a href={report}>{t(lang, 'report')}</a>}
              {links?.previews?.map((preview, i) => {
                const href = safeLink(typeof preview === 'string' ? preview : preview.url);
                return href && <a key={i} href={href}>{typeof preview === 'string' ? t(lang, 'preview') : preview.name || t(lang, 'preview')}</a>;
              })}
            </div>
          </article>
        );
      })}
    </section>
  );
}
