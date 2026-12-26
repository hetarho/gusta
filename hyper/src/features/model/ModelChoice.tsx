// The mark beside the title of the lobby or a room, and its sheet for the orchestrator's tool and model (HYPER-38).
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Connection } from '../../api/transport';
import type { Conversation } from '../../chat/reduce';
import { fill, t, type Language } from '../../i18n/strings';
import { DownIcon } from '../../chat/icons';
import { Sheet } from '../accounts/Sheet';
import type { ModelChoice, SavedModel } from './choice';

const TOOL_REASONS = {
  'not-installed': 'toolNotInstalled',
  'signed-out': 'toolSignedOut',
  'not-allowed': 'toolNotAllowed',
  'not-in-rooms': 'toolNotInRooms',
} as const;

/**
 * The tool, then the chosen model, or automatic with the model of the last turn of the same tool. Empty while nothing
 * was read.
 */
function choiceLabels(lang: Language, choice?: ModelChoice, conversation?: Conversation) {
  const { saved, pending } = choice ?? {};
  if (!saved) return [];
  const toolPending = pending && pending.model === undefined;
  // The model chosen for another tool is known only with the server's answer.
  if (toolPending && pending.tool !== saved.tool) return [pending.tool ?? t(lang, 'modelAuto')];
  const model = pending && !toolPending ? pending.model : saved.model;
  const { ran } = conversation ?? {};
  const known = saved.tool && ran && (!ran.tool || ran.tool === saved.tool);
  if (model) return [saved.tool, modelLabel(saved, model)];
  return [saved.tool, known ? fill(t(lang, 'modelAutoLast'), { model: modelLabel(saved, ran.model) }) : t(lang, 'modelAuto')];
}

/** The model as the server names it, with its version. Without a name it stands as it is: the page builds no version. */
function modelLabel({ names, ran }: SavedModel, model: string) {
  return ran?.model === model ? ran.name : names?.[model] ?? model;
}

export function ModelLine({ lang, status, choice, conversation, working, connection, dev, load, choose, dismiss }: {
  lang: Language;
  /** The room's status or the lobby's version. */
  status: string;
  choice?: ModelChoice; conversation?: Conversation; working: boolean; connection: Connection; dev: boolean;
  load: () => void; choose: (tool: string | null, model?: string | null) => void; dismiss: () => void;
}) {
  const [pressed, setPressed] = useState(false);
  const line = useRef<HTMLButtonElement>(null);
  const text = [...choiceLabels(lang, choice, conversation), status].filter(Boolean).join(' · ');
  const { saved, pending, error } = choice ?? {};
  // A choice that was taken back shows its reason where the choice was made.
  const open = pressed || error !== undefined;
  const tools = saved?.tools;
  const noTool = Boolean(saved && !saved.tool && !tools?.some(({ available }) => available));
  const reason = dev ? t(lang, 'devBanner') : connection !== 'online' ? t(lang, connection)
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
    line.current?.focus();
  }

  function pressTool(tool: string | null) {
    if (tool !== chosenTool) choose(tool);
    close();
  }

  function pressModel(model: string | null) {
    if (model !== present) choose(saved!.tool, model);
    close();
  }

  function option(value: string | null, label: string, chosen: boolean, press: () => void, unavailable?: string) {
    return (
      <button key={value ?? ''} type="button" aria-pressed={chosen} disabled={unavailable !== undefined}
        className={chosen ? 'chosen' : undefined} onClick={press}>
        {chosen && <span aria-hidden="true">✓</span>}
        {label}
        {unavailable !== undefined && <> <span className="font-normal text-muted">— {unavailable}</span></>}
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

  if (!text) return null;
  return (
    <>
      <p className="shrink-0">
        {/* A mark, not one of the header's square buttons. Its pressing area is the whole title block. The tool, the model and the status
            are its name, and the sheet shows them. */}
        <button ref={line} type="button" aria-label={text} aria-haspopup="dialog"
          className="title-more after:absolute after:inset-0 after:rounded-lg"
          onClick={() => {
            setPressed(true);
            if (!saved) load();
          }}>
          <span className="sr-only">{text}</span>
          <DownIcon />
        </button>
      </p>
      {/* Outside the header, whose rules for its buttons and lines would restyle the sheet. */}
      {open && createPortal(
        <Sheet title={t(lang, tools && !reason ? 'toolAndModel' : 'model')} close={close} dismissable>
          <p className="type-secondary text-muted">{text}</p>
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
                          : t(lang, TOOL_REASONS[entry.reason as keyof typeof TOOL_REASONS] ?? 'toolCannotRun')))}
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
