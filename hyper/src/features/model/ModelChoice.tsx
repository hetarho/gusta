// The line under the title of the lobby or a room, and its sheet for the orchestrator's model (HYPER-38).
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Connection } from '../../api/transport';
import type { Conversation } from '../../chat/reduce';
import { fill, t, type Language } from '../../i18n/strings';
import { Sheet } from '../accounts/Sheet';
import type { ModelChoice } from './choice';

/** The chosen model, or automatic with the model of the last turn of the same tool. '' while nothing was read. */
function modelLabel(lang: Language, choice?: ModelChoice, conversation?: Conversation) {
  const { saved, pending } = choice ?? {};
  if (!saved) return '';
  const model = pending ? pending.model : saved.model;
  if (model) return model;
  const { ran } = conversation ?? {};
  const known = saved.tool && ran && (!ran.tool || ran.tool === saved.tool);
  return known ? fill(t(lang, 'modelAutoLast'), { model: ran.model }) : t(lang, 'modelAuto');
}

export function ModelLine({ lang, status, choice, conversation, working, connection, dev, load, choose, dismiss }: {
  lang: Language;
  /** The room's status or the lobby's version. */
  status: string;
  choice?: ModelChoice; conversation?: Conversation; working: boolean; connection: Connection; dev: boolean;
  load: () => void; choose: (tool: string, model: string | null) => void; dismiss: () => void;
}) {
  const [pressed, setPressed] = useState(false);
  const line = useRef<HTMLButtonElement>(null);
  const text = [status, modelLabel(lang, choice, conversation)].filter(Boolean).join(' · ');
  const { saved, pending, error } = choice ?? {};
  // A choice that was taken back shows its reason where the choice was made.
  const open = pressed || error !== undefined;
  const reason = dev ? t(lang, 'devBanner') : connection !== 'online' ? t(lang, connection)
    : !saved ? t(lang, 'modelUnread') : !saved.tool ? t(lang, 'modelNoTool') : null;
  const present = pending ? pending.model : saved?.model ?? null;
  // A choice stays marked while the tool's list cannot be read.
  const models = present && !saved?.models.includes(present) ? [present, ...saved?.models ?? []] : saved?.models ?? [];

  function close() {
    setPressed(false);
    dismiss();
    line.current?.focus();
  }

  function press(model: string | null) {
    if (model !== present) choose(saved!.tool!, model);
    close();
  }

  if (!text) return null;
  return (
    <>
      <p>
        {/* A line of text, not one of the header's square buttons. Its pressing area is the whole title block. */}
        <button ref={line} type="button" aria-label={text} aria-haspopup="dialog"
          className="block min-h-0 w-full text-left text-small leading-tight text-muted hover:bg-transparent after:absolute after:inset-0 after:rounded-lg active:after:bg-ink/10"
          onClick={() => {
            setPressed(true);
            if (!saved) load();
          }}>
          <span className="block truncate">{text}</span>
        </button>
      </p>
      {/* Outside the header, whose rules for its buttons and lines would restyle the sheet. */}
      {open && createPortal(
        <Sheet title={t(lang, 'model')} close={close} dismissable>
          {error !== undefined && <p className="error" role="alert">{error || t(lang, 'modelError')}</p>}
          {reason ? <p>{reason}</p> : (
            <>
              {working && <p role="status">{t(lang, 'modelNextTurn')}</p>}
              <div className="chat-actions choices">
                {[null, ...models].map((model) => (
                  <button key={model ?? ''} type="button" aria-pressed={model === present}
                    className={model === present ? 'chosen' : undefined} onClick={() => press(model)}>
                    {model === present && <span aria-hidden="true">✓</span>}
                    {model ?? t(lang, 'modelAuto')}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="chat-actions">
            <button type="button" onClick={close}>{t(lang, 'close')}</button>
          </div>
        </Sheet>, document.body)}
    </>
  );
}
