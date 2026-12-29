// The control in the input box of the lobby or a room, and its sheet for the orchestrator's tool and model (WEB-38).
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Connection } from '../../api/transport';
import type { Conversation } from '../../chat/reduce';
import { fill, t, type Language } from '../../i18n/strings';
import { useNow } from '../../chat/turn';
import { DownIcon } from '../../chat/icons';
import { Sheet } from '../accounts/Sheet';
import { CACHE_READ_MS, CacheClock, CacheFacts, cacheLeft, cacheName } from './CacheClock';
import type { ModelChoice, SavedModel } from './choice';

const TOOL_REASONS = {
  'not-installed': 'toolNotInstalled',
  'signed-out': 'toolSignedOut',
  'not-allowed': 'toolNotAllowed',
  'signed-out-in-rooms': 'toolSignedOutInRooms',
  // What an earlier server sends.
  'not-in-rooms': 'toolNotInRooms',
} as const;

/**
 * `labels` are the tool, then the chosen model, or automatic with the model of the last turn of the same tool. Empty
 * while nothing was read. `word` is the control's own: the chosen model, else the chosen tool, else automatic.
 */
function choiceWords(lang: Language, choice?: ModelChoice, conversation?: Conversation) {
  const { saved, pending } = choice ?? {};
  // Nothing was read: the control names what is chosen with it and claims no choice.
  if (!saved) return { labels: [], word: t(lang, 'model') };
  const toolPending = pending && pending.model === undefined;
  const chosenTool = toolPending ? pending.tool : saved.choice;
  // The model chosen for another tool is known only with the server's answer.
  if (toolPending && pending.tool !== saved.tool) {
    const tool = pending.tool ?? t(lang, 'modelAuto');
    return { labels: [tool], word: tool };
  }
  const model = pending && !toolPending ? pending.model : saved.model;
  if (model) {
    const name = modelLabel(saved, model);
    return { labels: [saved.tool, name], word: name };
  }
  const { ran } = conversation ?? {};
  const known = saved.tool && ran && (!ran.tool || ran.tool === saved.tool);
  const automatic = known ? fill(t(lang, 'modelAutoLast'), { model: modelLabel(saved, ran.model) }) : t(lang, 'modelAuto');
  return { labels: [saved.tool, automatic], word: chosenTool ?? t(lang, 'modelAuto') };
}

/** The model as the server names it, with its version. Without a name it stands as it is: the page builds no version. */
function modelLabel({ names, ran }: SavedModel, model: string) {
  return ran?.model === model ? ran.name : names?.[model] ?? model;
}

/** Whether the next turn runs the tool and the model that wrote the cache. What cannot be compared does not. */
function readsCache({ saved, pending }: ModelChoice, { tool, model }: NonNullable<Conversation['cache']>) {
  if (!saved || !tool || saved.tool !== tool) return false;
  const toolPending = pending && pending.model === undefined;
  // Which tool automatic means is known only with the server's answer.
  if (toolPending && pending.tool !== tool) return false;
  const chosen = pending && !toolPending ? pending.model : saved.model;
  // A chosen name can be an alias of the model that ran.
  return !chosen || chosen === model || (saved.ran?.model === model && modelLabel(saved, chosen) === saved.ran.name);
}

export function ModelControl({ lang, status, choice, conversation, working, connection, load, choose, dismiss }: {
  lang: Language;
  /** The room's status or the lobby's version. */
  status: string;
  choice?: ModelChoice; conversation?: Conversation; working: boolean; connection: Connection;
  load: () => void; choose: (tool: string | null, model?: string | null) => void; dismiss: () => void;
}) {
  const [pressed, setPressed] = useState(false);
  const control = useRef<HTMLButtonElement>(null);
  const { labels, word } = choiceWords(lang, choice, conversation);
  // What the sheet says at its top. The control's name has the same words, then the time left of the prompt cache.
  const text = [...labels, status].filter(Boolean).join(' · ');
  const now = useNow(CACHE_READ_MS);
  const cache = !conversation?.active && conversation?.cache && choice && readsCache(choice, conversation.cache) ? conversation.cache : undefined;
  const left = cache ? cacheLeft(cache, now) : null;
  const name = [...labels.length ? labels : [word], status, cache && left && cacheName(lang, cache, left)].filter(Boolean).join(' · ');
  const { saved, pending, error } = choice ?? {};
  // A choice that was taken back shows its reason where the choice was made.
  const open = pressed || error !== undefined;
  const tools = saved?.tools;
  const noTool = Boolean(saved && !saved.tool && !tools?.some(({ available }) => available));
  const reason = connection !== 'online' ? t(lang, connection)
    : !saved ? t(lang, 'modelUnread') : noTool && !tools ? t(lang, 'modelNoTool') : null;
  const toolPending = pending && pending.model === undefined;
  const chosenTool = toolPending ? pending.tool : saved?.choice ?? null;
  // The models listed are those of the tool that was read. Another one's come with the server's answer.
  const listsModels = Boolean(saved?.tool) && !(toolPending && pending.tool !== saved?.tool);
  const present = pending && !toolPending ? pending.model ?? null : saved?.model ?? null;
  // A choice stays marked while the tool's list cannot be read.
  const models = present && !saved?.models.includes(present) ? [present, ...saved?.models ?? []] : saved?.models ?? [];

  function close() {
    setPressed(false);
    dismiss();
    control.current?.focus();
  }

  function pressTool(tool: string | null) {
    if (tool !== chosenTool) choose(tool);
    close();
  }

  function pressModel(model: string | null) {
    if (model !== present) choose(saved!.tool, model);
    close();
  }

  /** `unavailable` says why it cannot be pressed, `note` what a press on it means. */
  function option(value: string | null, label: string, chosen: boolean, press: () => void, unavailable?: string, note = unavailable) {
    return (
      <button key={value ?? ''} type="button" aria-pressed={chosen} disabled={unavailable !== undefined}
        className={chosen ? 'chosen' : undefined} onClick={press}>
        {chosen && <span aria-hidden="true">✓</span>}
        {label}
        {note !== undefined && <> <span className="font-normal text-muted">— {note}</span></>}
      </button>
    );
  }

  function modelOptions() {
    return (
      <div className="chat-actions choices">
        {[null, ...models].map((model) =>
          option(model, model === null ? t(lang, 'modelAuto') : modelLabel(saved!, model), model === present, () => pressModel(model)))}
      </div>
    );
  }

  return (
    <>
      <button ref={control} type="button" className="model-control" data-cache={left ? '' : undefined} aria-label={name} aria-haspopup="dialog"
        onClick={() => {
          setPressed(true);
          if (!saved) load();
        }}>
        <span className="model-word">{word}</span>
        <CacheClock lang={lang} cache={cache} left={left} />
        <DownIcon />
      </button>
      {/* Outside the input box, whose rules for its buttons and lines would restyle the sheet. */}
      {open && createPortal(
        <Sheet title={t(lang, tools && !reason ? 'toolAndModel' : 'model')} close={close} dismissable>
          <p className="type-secondary text-muted">{text}</p>
          {cache && left && <CacheFacts lang={lang} cache={cache} left={left} />}
          {error !== undefined && <p className="error" role="alert">{error || t(lang, 'modelError')}</p>}
          {reason ? <p>{reason}</p> : (
            <>
              {working && <p role="status">{t(lang, 'modelNextTurn')}</p>}
              {!tools ? modelOptions() : (
                <>
                  <fieldset className="space-y-1">
                    <legend className="text-muted">{t(lang, 'tool')}</legend>
                    <p>{t(lang, 'toolNewSession')}</p>
                    <div className="chat-actions choices">
                      {option(null, t(lang, 'modelAuto'), chosenTool === null, () => pressTool(null))}
                      {tools.map((entry) => option(entry.tool, entry.tool, entry.tool === chosenTool, () => pressTool(entry.tool),
                        entry.available ? undefined
                          : t(lang, TOOL_REASONS[entry.reason as keyof typeof TOOL_REASONS] ?? 'toolCannotRun'),
                        // It can be chosen: its first message brings the card that installs it.
                        entry.available && entry.kit === false ? t(lang, 'toolNoKit') : undefined))}
                    </div>
                  </fieldset>
                  {noTool && <p>{t(lang, 'modelNoTool')}</p>}
                  {listsModels && (
                    <fieldset className="space-y-1">
                      <legend className="text-muted">{t(lang, 'model')}</legend>
                      {modelOptions()}
                    </fieldset>
                  )}
                </>
              )}
            </>
          )}
          <div className="chat-actions">
            <button type="button" onClick={close}>{t(lang, 'close')}</button>
          </div>
        </Sheet>, document.body)}
    </>
  );
}
