// What the agents sheet holds and how it answers the CLI's `setup` replies (ARCH-9, ARCH-10). No I/O here.
import type { UsageReason } from '../../api/accounts';
import type { SettingSuggestion, SetupReply } from '../../chat/reduce';
import { fill, t, type Language } from '../../i18n/strings';

/** The settings registry's limit for the policy text, and the longest message a turn takes. */
export const POLICY_LENGTH = 600;
export const MESSAGE_LENGTH = 24000;
/** The choice of a tool that lets GUSTA pick the model by the work. No choice (null) is the tool's own setting. */
export const BY_DIFFICULTY = 'difficulty';

export type SetupInfo = {
  policy: { text: string; tools: string[]; switchAt: number | null; source: string; warning: string | null };
  yammyLevel: string;
  tools: {
    tool: string; available: boolean; usage: { percent: number; at?: string } | null; usageReason?: UsageReason;
    /** The models the tool lists and the saved choice: a model, which the tool may no longer list, BY_DIFFICULTY or null. */
    models?: string[]; model?: string | null;
    /** What is shown for each model, and the model of the tool's own setting. An older server sends neither. */
    names?: Record<string, string>; own?: { model: string; name: string } | null;
  }[];
  levels: string[];
};
type SheetError = 'setupError' | 'ownValue' | 'tooLong' | 'requestReturned' | { text: string };
export type ModelChoices = Record<string, string | null>;
export type Sheet = {
  stream: string;
  lobby: boolean;
  suggestion: SettingSuggestion;
  phase: 'loading' | 'editing' | 'saving' | 'saved';
  /** The id of the `setup` or `saveSetup` frame that waits for its reply. */
  pending?: number;
  info?: SetupInfo;
  policy: string;
  level: string;
  global: boolean;
  /** What the owner picked per tool, as in `SetupInfo`. */
  models: ModelChoices;
  error?: SheetError;
  /** What `followUp` sends once the save is confirmed. */
  message?: string;
};

export function openSheet(stream: string, lobby: boolean, suggestion: SettingSuggestion, request: number): Sheet {
  // The lobby's folder is not a project, so it saves for all projects only.
  return { stream, lobby, suggestion, phase: 'loading', pending: request, policy: '', level: '', global: lobby, models: {} };
}

const isText = (value: unknown): value is string => typeof value === 'string';

function readSetupInfo(value: unknown): SetupInfo | undefined {
  const { policy, yammyLevel, tools, levels } = (value ?? {}) as Partial<SetupInfo>;
  if (!isText(policy?.text) || !Array.isArray(policy.tools) || !isText(yammyLevel) || !Array.isArray(tools)
    || !Array.isArray(levels)) return undefined;
  return { policy, yammyLevel, tools, levels };
}

/** The choices that differ from the saved ones, which are all a save sends. */
export function changedModels({ info, models }: Sheet): ModelChoices {
  return Object.fromEntries(Object.entries(models).filter(([tool, model]) =>
    info?.tools.some((entry) => entry.tool === tool && (entry.model ?? null) !== model)));
}

export function changes(sheet: Sheet) {
  const { info, policy, level } = sheet;
  return {
    policy: !!info && policy.trim() !== info.policy.text.trim(), scope: !!info && level !== info.yammyLevel,
    models: Object.keys(changedModels(sheet)).length > 0,
  };
}

export function canSave(sheet: Sheet) {
  const changed = changes(sheet);
  return sheet.phase === 'editing' && !!sheet.info && !!sheet.policy.trim() && (changed.policy || changed.scope || changed.models);
}

/**
 * What leaves after the save: the changed policy with the request in one chat message, or the request alone.
 * A sheet opened from the settings has no request, so there a change without a policy sends nothing ('').
 */
export function followUp(lang: Language, sheet: Sheet) {
  const { request } = sheet.suggestion;
  if (!changes(sheet).policy) return request;
  return fill(t(lang, request ? 'policyMessage' : 'policyOnlyMessage'), {
    scope: t(lang, sheet.global ? 'scopeAllProjects' : 'scopeThisProject'), policy: sheet.policy.trim(), request,
  });
}

export function receiveSetup(sheet: Sheet, reply: SetupReply): { sheet: Sheet; saved: boolean } {
  if (sheet.pending === undefined || reply.request !== sheet.pending) return { sheet, saved: false };
  const failed = (error: SheetError) => ({
    sheet: { ...sheet, pending: undefined, phase: 'editing' as const, error }, saved: false,
  });
  if (reply.error !== undefined) return failed({ text: reply.error });
  const info = readSetupInfo(reply.result);
  if (!info) return failed('setupError');
  if (sheet.phase === 'saving') {
    if (!reply.saved) return failed('setupError');
    // A project value wins over the global one, so running again would only stop again.
    const kept = Object.entries(changedModels(sheet)).some(([tool, model]) =>
      (info.tools.find((entry) => entry.tool === tool)?.model ?? null) !== model);
    if (info.yammyLevel !== sheet.level || kept) return { sheet: { ...sheet, pending: undefined, phase: 'editing', info, error: 'ownValue' }, saved: false };
    return { sheet: { ...sheet, pending: undefined, phase: 'saved', info, error: undefined }, saved: true };
  }
  const { key, value } = sheet.suggestion;
  return { saved: false, sheet: {
    ...sheet, pending: undefined, phase: 'editing', info, error: undefined,
    // Without a suggested value the saved one stays.
    policy: key === 'agents' && value ? value : info.policy.text,
    level: key === 'yammy-level' && value ? value : info.yammyLevel,
  } };
}
