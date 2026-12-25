// The parts of one notice that both tabs of the panel draw: who it is about, its text and its links.
import type { ReactNode } from 'react';
import { reportName } from '../../api/reports';
import { roomStream, type Notice } from '../../api/transport';
import type { View } from '../../app/store';
import { safeLink } from '../../chat/Report';
import { t, type Key, type Language } from '../../i18n/strings';

/** The owner followed a link of a notice. A preview opens beside the client and gives no view. */
export type FollowLink = (notice: Notice, view?: View) => void;

export const noticeKey = (notice: Notice) => String(notice.id ?? `${notice.at}:${notice.summary}`);

const statuses: Record<string, { label: Key; tone?: 'warning' | 'positive' }> = {
  done: { label: 'done', tone: 'positive' },
  question: { label: 'question', tone: 'warning' },
  rights: { label: 'rightsRequest', tone: 'warning' },
  stopped: { label: 'stopped', tone: 'warning' },
  'preview-failed': { label: 'previewFailed', tone: 'warning' },
  'account-switch': { label: 'accountSwitch' },
  'sign-in': { label: 'signIn' },
  'owner-returned': { label: 'ownerReturned' },
  'screen-skipped': { label: 'screenSkipped' },
};

/** Spans only, because in the list it lies inside a button. */
export function NoticeHead({ notice: { project, kind }, time, lang, children }: {
  notice: Notice; time: string; lang: Language; children?: ReactNode;
}) {
  const status = kind && Object.hasOwn(statuses, kind) ? statuses[kind] : undefined;
  return (
    <>
      <span className="room-mark" aria-hidden="true">{project ? Array.from(project.name)[0]?.toUpperCase() : '✦'}</span>
      <span className="room-text">
        <span className="notice-who">
          {project && <strong>{project.name}</strong>}
          {status && <span className="notice-status" data-tone={status.tone}>{t(lang, status.label)}</span>}
          {time && <span className="notice-time">{time}</span>}
        </span>
        {children}
      </span>
    </>
  );
}

export function NoticeText({ notice, lang, follow }: { notice: Notice; lang: Language; follow: FollowLink }) {
  const { project, summary, links } = notice;
  // The transport's type does not name the notice's conversation.
  const { conversation } = notice as { conversation?: { id?: unknown; title?: unknown } };
  const view = project && {
    id: project.id, stream: roomStream(project.id), title: project.name,
    ...(typeof conversation?.id === 'string' ? { conversation: conversation.id } : {}),
  };
  const report = reportName(links?.report);
  const previews = (links?.previews ?? []).flatMap((preview) => {
    const { url, name } = typeof preview === 'string' ? { url: preview, name: undefined } : preview;
    const href = safeLink(url);
    return href ? [{ href, name: name || t(lang, 'preview') }] : [];
  });
  // The transport's type does not name this link.
  const accounts = (links as { accounts?: unknown } | undefined)?.accounts === true;
  return (
    <>
      {typeof conversation?.title === 'string' && conversation.title && (
        <p className="notice-conversation truncate type-secondary text-muted">{conversation.title}</p>
      )}
      <p className="notice-summary">{summary}</p>
      {(view || accounts || previews.length > 0) && (
        <div className="notice-links">
          {view && <button type="button" onClick={() => follow(notice, view)}>{t(lang, 'openRoom')}</button>}
          {accounts && (
            <button type="button" onClick={() => follow(notice, { stream: 'accounts', screen: 'accounts' })}>{t(lang, 'accounts')}</button>
          )}
          {view && report && <button type="button" onClick={() => follow(notice, { ...view, report })}>{t(lang, 'report')}</button>}
          {previews.map(({ href, name }, index) => (
            <a key={index} href={href} target="_blank" rel="noopener noreferrer" draggable={false} onClick={() => follow(notice)}>{name}</a>
          ))}
        </div>
      )}
    </>
  );
}
