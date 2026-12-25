// What the hyper orchestrator saved. The owner reads and deletes: it saves entries in its own turns (HYPER-22).
import { useEffect, useState } from 'react';
import type { Answer } from '../api/accounts';
import type { MemoryEntry } from '../api/memory';
import { ConfirmSheet } from '../features/domain/ConfirmSheet';
import { t, type Language } from '../i18n/strings';

const groups = [['memory', 'memoryFacts'], ['procedure', 'memoryProcedures']] as const;

function savedOn(lang: Language, at: string) {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(lang, { dateStyle: 'medium' });
}

export function Memory({ lang, entries, failure, online, load, remove }: {
  lang: Language; entries: MemoryEntry[] | null; failure: 'unavailable' | 'failed' | null; online: boolean;
  load: () => void; remove: (id: string) => Promise<Answer>;
}) {
  const [asked, setAsked] = useState<MemoryEntry | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  useEffect(() => { if (online) load(); }, [online, load]);

  return (
    <div className="chat-scroll">
      {failure === 'unavailable' && <p className="chat-card" role="status">{t(lang, 'memoryUnavailable')}</p>}
      {failure === 'failed' && (
        <section className="chat-card">
          <p className="error" role="alert">{t(lang, 'memoryError')}</p>
          <div className="chat-actions">
            <button type="button" disabled={!online} onClick={load}>{t(lang, 'retry')}</button>
          </div>
        </section>
      )}
      {!entries && !failure && <p className="chat-card" role="status">{t(lang, 'loading')}</p>}
      {entries && failure !== 'unavailable' && groups.map(([kind, label]) => {
        const rows = entries.filter((entry) => entry.kind === kind);
        return (
          <section key={kind} aria-label={t(lang, label)}>
            <h2 className="px-6 pt-4 font-semibold">{t(lang, label)}</h2>
            {!rows.length && <p className="chat-card empty-line text-muted">{t(lang, 'memoryEmpty')}</p>}
            <ul>
              {rows.map((entry) => (
                <li className={`chat-card${removing === entry.id ? ' text-muted' : ''}`} key={entry.id}>
                  <details>
                    <summary className="min-h-(--size-target) cursor-pointer py-2">
                      <strong>{entry.title}</strong>
                      <span className="block text-muted">{savedOn(lang, entry.at)}</span>
                    </summary>
                    <p className="approval-preview">{entry.text}</p>
                    <div className="chat-actions">
                      <button type="button" className="text-warning disabled:opacity-45" disabled={!online}
                        onClick={() => setAsked(entry)}>{t(lang, 'delete')}</button>
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {asked && (
        <ConfirmSheet lang={lang} title={asked.title} question={t(lang, 'memoryDeleteQuestion')} action={t(lang, 'delete')}
          online={online} confirm={async () => {
            setRemoving(asked.id);
            try { return await remove(asked.id); } finally { setRemoving(null); }
          }} close={() => setAsked(null)} />
      )}
    </div>
  );
}
