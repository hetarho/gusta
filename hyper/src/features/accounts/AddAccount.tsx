import { PendingButton } from '../../ui/PendingButton';
import { useState } from 'react';
import { toolName, type AccountActions } from '../../api/accounts';
import { t, type Language } from '../../i18n/strings';

export function AddAccount({ lang, tools, online, add }: {
  lang: Language; tools: string[]; online: boolean; add: AccountActions['add'];
}) {
  const [chosen, setChosen] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tool = tools.includes(chosen) ? chosen : tools[0];

  async function submit() {
    setBusy(true);
    setError(null);
    const answer = await add({ tool, label: label.trim() });
    setBusy(false);
    if (answer.ok) setLabel('');
    else setError(answer.refusal || t(lang, 'actionFailed'));
  }

  return (
    <form className="chat-card" aria-label={t(lang, 'addAccount')}
      onSubmit={(event) => { event.preventDefault(); if (!busy && online && label.trim()) void submit(); }}>
      <strong>{t(lang, 'addAccount')}</strong>
      <div className="chat-actions" role="group" aria-label={t(lang, 'accountTool')}>
        {tools.map((name) => (
          <button type="button" key={name} aria-pressed={tool === name} onClick={() => setChosen(name)}>
            {toolName(name)}
          </button>
        ))}
      </div>
      <label className="block">
        {t(lang, 'accountLabel')}
        <input className="block w-full" value={label} autoComplete="off" autoCapitalize="none" spellCheck={false}
          onChange={({ target }) => setLabel(target.value)} />
      </label>
      {error !== null && <p className="error" role="alert">{error}</p>}
      <div className="chat-actions">
        <PendingButton lang={lang} pending={busy} className="primary" disabled={!online || busy || !label.trim()}>{t(lang, 'add')}</PendingButton>
      </div>
    </form>
  );
}
