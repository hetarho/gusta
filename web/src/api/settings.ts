// Every GUSTA setting of one project or of every project, as the server lists and saves it (WEB-44).
import contract from '@contract';
import type { Answer } from './accounts';

export const SETTING_GROUPS: readonly string[] = contract.settingGroups;
type Kind = 'choice' | 'switch' | 'text' | 'sheet';
export type SettingValue = string | boolean;
export type SettingRow = {
  key: string;
  group: string;
  kind: Kind;
  values: string[] | null;
  /** A choice with a field for another value beside its buttons. */
  field?: true;
  /** The value of such a row that needs no yes. */
  quiet?: string;
  value: SettingValue;
  /** The place that was asked has a value of its own. */
  own: boolean;
  /** What holds without one. */
  inherited: SettingValue;
  /** What a change allows or publishes, when it needs the owner's yes. */
  confirm: string | null;
  /** In a project: a setting of the server, which only the lobby changes. */
  lobbyOnly: boolean;
  /** The line of the settings file, in English. */
  note: string;
  /** What the value is and what a change does, one line of the text per line. */
  about?: { en: string; ko: string };
};
export type SettingList = { settings: SettingRow[]; errors: string[] };
/** `value` null removes the own value. */
export type SettingChange = { key: string; value: SettingValue | null; confirmed?: true };

/** Without a project: the settings for every project. */
export type SettingActions = {
  load: (project?: string) => Promise<Answer<SettingList>>;
  save: (project: string | undefined, change: SettingChange) => Promise<Answer<SettingList>>;
};

const ofProject = (template: string, id: string) => template.replace(':id', encodeURIComponent(id));
export const settingsPath = (project?: string) => project === undefined
  ? contract.routes.settings.path : ofProject(contract.routes.roomSettings.path, project);
export const saveSettingPath = (project?: string) => project === undefined
  ? contract.routes.saveSetting.path : ofProject(contract.routes.saveRoomSetting.path, project);

const isValue = (value: unknown): value is SettingValue => typeof value === 'string' || typeof value === 'boolean';
const text = (value: unknown) => typeof value === 'string' ? value : '';

function readRow(data: unknown): SettingRow | undefined {
  const { key, group, kind, values, value, own, inherited, confirm, lobbyOnly, note, about, field, quiet } = (data ?? {}) as Record<string, unknown>;
  const { en, ko } = (about ?? {}) as Record<string, unknown>;
  if (typeof key !== 'string' || !key || !contract.settingKinds.includes(kind as string) || !isValue(value) || !isValue(inherited)) {
    return undefined;
  }
  return {
    key, group: text(group), kind: kind as Kind, value, inherited, own: own === true, lobbyOnly: lobbyOnly === true,
    values: Array.isArray(values) ? values.filter((item) => typeof item === 'string') : null,
    confirm: text(confirm) || null, note: text(note),
    ...(field === true && { field: true as const }), ...(text(quiet) && { quiet: text(quiet) }),
    about: text(en) && text(ko) ? { en: text(en), ko: text(ko) } : undefined,
  };
}

export function readSettingList(data: unknown): SettingList | undefined {
  const { settings, errors } = (data ?? {}) as Record<string, unknown>;
  if (!Array.isArray(settings)) return undefined;
  return {
    settings: settings.flatMap((item) => readRow(item) ?? []),
    errors: Array.isArray(errors) ? errors.filter((error) => typeof error === 'string') : [],
  };
}
