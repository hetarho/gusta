import { useEffect } from 'react';
import { groupPreviews, type Preview } from '../../api/previews';
import { OpenIcon } from '../../chat/icons';
import { safeLink } from '../../chat/Report';
import { t, type Language } from '../../i18n/strings';
import { EmptyView } from '../../ui/EmptyView';

const kinds = { branch: 'kindBranch', variant: 'kindVariant', sketch: 'kindSketch' } as const;

function stateText(lang: Language, { state, reason }: Preview) {
  if (state === 'open') return t(lang, 'previewOpen');
  if (state === 'failed') return [t(lang, 'previewFailed'), reason].filter(Boolean).join(': ');
  return t(lang, reason === 'limit' ? 'previewLimit' : reason === 'gone' ? 'previewGone' : 'previewClosed');
}

function Row({ lang, row }: { lang: Language; row: Preview }) {
  const href = row.state === 'open' ? safeLink(row.url) : undefined;
  return (
    <article className="preview-row view-row">
      <div className="view-words">
        <strong>{row.name}</strong>
        <p className="preview-state type-secondary text-muted" data-state={row.state}>
          {[row.kind && t(lang, kinds[row.kind]), stateText(lang, row)].filter(Boolean).join(' · ')}
        </p>
      </div>
      {href && <div className="chat-actions shrink-0">
        <a className="open-link" href={href} target="_blank" rel="noopener noreferrer">{t(lang, 'openPreview')}<OpenIcon /></a>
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
      {rows && !rows.length && <EmptyView line={t(lang, 'noPreviews')} hint={t(lang, 'noPreviewsHint')} />}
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
