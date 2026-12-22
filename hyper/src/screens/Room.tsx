import { useState, type ReactNode } from 'react';
import { Report } from '../chat/Report';
import type { RunSummary } from '../chat/reduce';
import { t, type Language } from '../i18n/strings';

const views = ['chat', 'previews', 'report'] as const;

export function Room({ lang, chat, summary, report }: {
  lang: Language; chat: ReactNode; summary?: RunSummary; report?: string;
}) {
  const [selected, select] = useState<(typeof views)[number]>('chat');
  return (
    <>
      <nav className="room-tabs" aria-label={t(lang, 'roomViews')}>
        {views.map((view) => <button key={view} aria-pressed={selected === view} onClick={() => select(view)}>
          {t(lang, view)}
        </button>)}
      </nav>
      {selected === 'chat' && chat}
      {selected === 'previews' && <div className="chat-scroll"><p className="chat-card">{t(lang, 'noPreviews')}</p></div>}
      {selected === 'report' && <div className="chat-scroll"><Report lang={lang} summary={summary} link={report} /></div>}
    </>
  );
}
