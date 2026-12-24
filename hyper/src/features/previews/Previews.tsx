import { useEffect } from 'react';
import { groupPreviews, type Preview } from '../../api/previews';
import { safeLink } from '../../chat/Report';
import { t, type Language } from '../../i18n/strings';

const kinds = { branch: 'kindBranch', variant: 'kindVariant', sketch: 'kindSketch' } as const;

function stateText(lang: Language, { state, reason }: Preview) {
  if (state === 'open') return t(lang, 'previewOpen');
  if (state === 'failed') return [t(lang, 'previewFailed'), reason].filter(Boolean).join(': ');
  return t(lang, reason === 'limit' ? 'previewLimit' : reason === 'gone' ? 'previewGone' : 'previewClosed');
}

function Row({ lang, row }: { lang: Language; row: Preview }) {
  const href = row.state === 'open' ? safeLink(row.url) : undefined;
  return (
    <article className="preview-row">
      <strong>{row.name}</strong>
      <p>{[row.kind && t(lang, kinds[row.kind]), stateText(lang, row)].filter(Boolean).join(' · ')}</p>
      {href && <div className="chat-actions">
        <a href={href} target="_blank" rel="noopener noreferrer">{t(lang, 'openPreview')}</a>
      </div>}
    </article>
  );
}

export function Previews({ lang, roomId, rows, failed, online, load }: {
  lang: Language; roomId: string; rows?: Preview[]; failed: boolean; online: boolean; load: (roomId: string) => void;
}) {
  useEffect(() => { if (online) load(roomId); }, [load, roomId, online]);
  return (
    <div className="chat-scroll">
      {failed && <p className="chat-card error" role="alert">{t(lang, 'previewsError')}</p>}
      {!rows && !failed && <p className="chat-card" role="status">{t(lang, 'loading')}</p>}
      {rows && !rows.length && <p className="chat-card empty-line">{t(lang, 'noPreviews')}</p>}
      {groupPreviews(rows ?? []).map(({ comparison, rows: group }) => comparison === undefined ? (
        <div className="chat-card" key={`${group[0].kind}/${group[0].name}`}><Row lang={lang} row={group[0]} /></div>
      ) : (
        <section className="chat-card" key={`comparison/${comparison}`} aria-label={`${t(lang, 'comparison')} ${comparison}`}>
          <strong>{t(lang, 'comparison')}: {comparison}</strong>
          {group.map((row) => <Row lang={lang} row={row} key={row.name} />)}
        </section>
      ))}
    </div>
  );
}
