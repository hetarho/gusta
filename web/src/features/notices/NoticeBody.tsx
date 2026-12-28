// The parts of one notice that both tabs of the panel draw: who it is about, its text and its links.
import type { ReactNode } from 'react';
import { reportName } from '../../api/reports';
import { roomStream, type Notice } from '../../api/transport';
import type { View } from '../../app/store';
import { safeLink } from '../../chat/Report';
import { fill, t, type Key, type Language } from '../../i18n/strings';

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
  'tool-behind': { label: 'toolBehind', tone: 'warning' },
  'tool-not-working': { label: 'toolNotWorking', tone: 'warning' },
};

const toolParts: Record<string, Key> = {
  'service copy': 'toolServiceCopy', 'project copy': 'toolProjectCopy',
  'service account': 'toolServiceAccount', 'project account': 'toolProjectAccount',
};
const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

/** A notice about an agent tool in the owner's language. Another notice, and one an older server wrote, has no text of its own. */
function toolText(notice: Notice, lang: Language) {
  const { tool } = notice as { tool?: Record<string, unknown> };
  const name = text(tool?.name), newest = text(tool?.newest);
  if (!tool || !name || !newest) return undefined;
  if (notice.kind === 'tool-behind') {
    const installed = [...new Set([text(tool.service), text(tool.project)].filter(Boolean))].join(' / ') || '-';
    const reason = text(tool.reason);
    return [fill(t(lang, 'toolBehindText'), { tool: name, installed, newest }), ...(reason ? [fill(t(lang, 'toolBehindReason'), { reason })] : [])].join(' ');
  }
  if (notice.kind !== 'tool-not-working' || !Array.isArray(tool.notWorking)) return undefined;
  const what = tool.notWorking.flatMap((part: { copy?: unknown; what?: unknown }) => {
    const key = `${String(part?.copy)} ${String(part?.what)}`;
    return Object.hasOwn(toolParts, key) ? [t(lang, toolParts[key])] : [];
  });
  return what.length ? fill(t(lang, 'toolNotWorkingText'), { tool: name, newest, what: what.join(', ') }) : undefined;
}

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
  const settings = (links as { settings?: unknown } | undefined)?.settings === true;
  // The agent tools are on this tab. Another notice names no part.
  const settingsTab = notice.kind?.startsWith('tool-') ? 'gusta' : undefined;
  return (
    <>
      {typeof conversation?.title === 'string' && conversation.title && (
        <p className="notice-conversation truncate type-secondary text-muted">{conversation.title}</p>
      )}
      <p className="notice-summary">{toolText(notice, lang) ?? summary}</p>
      {(view || accounts || settings || previews.length > 0) && (
        <div className="notice-links">
          {view && <button type="button" onClick={() => follow(notice, view)}>{t(lang, 'openRoom')}</button>}
          {accounts && (
            <button type="button" onClick={() => follow(notice, { stream: 'accounts', screen: 'accounts' })}>{t(lang, 'accounts')}</button>
          )}
          {settings && (
            <button type="button" onClick={() => follow(notice, { stream: 'settings', screen: 'settings', tab: settingsTab })}>{t(lang, 'settings')}</button>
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
