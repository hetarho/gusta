import { useEffect, useRef, useState } from 'react';
import { toolName, type AccountActions, type AccountRef, type SignInSide } from '../../api/accounts';
import { sideLabel, t, type Language } from '../../i18n/strings';
import { useSignInLines, type SignInEnd } from './relay';
import { Sheet } from './Sheet';

// Text nodes only. A link is made for a whole https token and for nothing else.
function Line({ text }: { text: string }) {
  return (
    <p>
      {text.split(/(\s+)/).map((token, at) => /^https:\/\/\S+$/.test(token)
        ? <a key={at} className="inline-block py-3 text-accent underline break-all" href={token} target="_blank"
          rel="noopener noreferrer">{token}</a>
        : token)}
    </p>
  );
}

export function SignInPanel({ lang, account, side, id, online, actions, end, close }: {
  lang: Language; account: AccountRef; side?: SignInSide; id: string; online: boolean; actions: AccountActions;
  /** Must be stable: a new function restarts the polling. */
  end: (result: SignInEnd) => void;
  /** The owner closed the panel: the relay is to be cancelled. */
  close: () => void;
}) {
  // The typed line lives here only, until it is sent or the panel closes.
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const lines = useSignInLines(id, online, actions.readSignIn, end);
  const output = useRef<HTMLDivElement>(null);
  useEffect(() => { if (output.current) output.current.scrollTop = output.current.scrollHeight; }, [lines]);

  async function send() {
    const text = typed;
    setTyped('');
    setError(null);
    const answer = await actions.sendSignInLine(id, text);
    if (!answer.ok) setError(answer.refusal || t(lang, 'actionFailed'));
  }

  return (
    <Sheet title={`${t(lang, 'signInStart')} · ${toolName(account.tool)} ${account.label}${side ? ` · ${sideLabel(lang, side)}` : ''}`} close={close}>
      <div ref={output} className="message max-h-[40dvh] overflow-y-auto" role="log" aria-label={t(lang, 'signInLines')}>
        {lines.length ? lines.map((line, at) => <Line key={at} text={line} />) : <p>{t(lang, 'signInWaiting')}</p>}
      </div>
      <form onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <label>
          {t(lang, 'signInCode')}
          <input className="block w-full" name="line" value={typed} autoComplete="off" autoCapitalize="none"
            autoCorrect="off" spellCheck={false} onChange={({ target }) => setTyped(target.value)} />
        </label>
        {error !== null && <p className="error" role="alert">{error}</p>}
        <div className="chat-actions">
          <button type="button" onClick={close}>{t(lang, 'cancel')}</button>
          <button className="primary" disabled={!online}>{t(lang, 'send')}</button>
        </div>
      </form>
    </Sheet>
  );
}
