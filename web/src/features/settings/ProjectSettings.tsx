// The GUSTA settings by purpose, of one project (its room's sheet) or of every project (the lobby's Settings, HYPER-44).
import { useEffect, useRef, useState } from 'react';
import { SETTING_GROUPS, type SettingActions, type SettingList, type SettingValue } from '../../api/settings';
import { groupName, t, type Language } from '../../i18n/strings';
import { SettingRow, type Press } from './SettingRow';

export function ProjectSettings({ lang, project, online, actions, openSetting }: {
  lang: Language;
  /** Absent: the values for every project. */
  project?: string;
  online: boolean;
  actions: SettingActions;
  /** Opens the sheet of `agents` or of the Yammy scope. */
  openSetting: (key: string) => void;
}) {
  const [list, setList] = useState<SettingList | null>(null);
  // The server's reason. '' when it gave none, so that the words follow the chosen language.
  const [failed, setFailed] = useState<string | null>(null);
  const [presses, setPresses] = useState<Record<string, Press>>({});
  // Every answer holds all rows, so one of an earlier request never replaces a later one.
  const asked = useRef(0);
  const applied = useRef(0);

  function take(request: number, data: SettingList) {
    if (request < applied.current) return;
    applied.current = request;
    setList(data);
    setFailed(null);
  }

  async function load() {
    const request = ++asked.current;
    setFailed(null);
    const answer = await actions.load(project);
    if (answer.ok) take(request, answer.data);
    else if (request > applied.current) setFailed(answer.refusal);
  }

  // Read again after a lost connection: a save may have been taken without its answer.
  useEffect(() => { if (online) void load(); }, [project, online]);

  async function save(key: string, value: SettingValue | null, confirmed: boolean) {
    const request = ++asked.current;
    const put = (press: Press) => setPresses((before) => ({ ...before, [key]: press }));
    put({ state: 'saving', value });
    const answer = await actions.save(project, { key, value, ...(confirmed && { confirmed: true as const }) });
    if (answer.ok) take(request, answer.data);
    put(answer.ok ? { state: 'saved' } : { state: 'refused', reason: answer.refusal });
    // Without a refusal nothing tells whether it was saved.
    if (!answer.ok && !answer.status) void load();
  }

  const groups = list ? [...new Set([...SETTING_GROUPS, ...list.settings.map((row) => row.group)])] : [];
  return (
    <div className="settings-list">
      {!list && failed === null && <p role="status">{t(lang, 'loading')}</p>}
      {failed !== null && (
        <>
          <p className="error" role="alert">{failed || t(lang, 'settingsUnread')}</p>
          <div className="chat-actions">
            <button type="button" disabled={!online} onClick={() => void load()}>{t(lang, 'retry')}</button>
          </div>
        </>
      )}
      {list?.errors.map((error) => <p key={error} className="error">{error}</p>)}
      {groups.map((group) => {
        const rows = list!.settings.filter((row) => row.group === group);
        if (!rows.length) return null;
        return (
          <section key={group} aria-label={groupName(lang, group)}>
            <h3>{groupName(lang, group)}</h3>
            <ul>
              {rows.map((row) => (
                <SettingRow key={row.key} lang={lang} row={row} project={project !== undefined} online={online}
                  press={presses[row.key]} openSetting={openSetting}
                  save={(value, confirmed) => void save(row.key, value, confirmed)} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
