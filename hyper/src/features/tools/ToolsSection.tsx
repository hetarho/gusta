// The agent tools' part of the lobby's Settings (HYPER-51): each tool's versions, whether it is behind, the server's
// last update of it, and the button that updates now.
import { useEffect, useState } from 'react';
import type { Tool, ToolsActions, ToolsState } from '../../api/tools';
import { PendingButton } from '../../ui/PendingButton';
import { ageLabel, fill, t, type Language } from '../../i18n/strings';

export type ToolsProps = { tools: ToolsState | null; actions: ToolsActions; now?: () => number };

// The command line tools by their own names (HYPER-51). An account elsewhere is named by its vendor.
const names: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', agy: 'agy' };
const nameOf = (tool: string) => names[tool] ?? tool;
const lastWords = { updated: 'toolsLastUpdated', current: 'toolsLastCurrent', failed: 'toolsLastFailed', 'not-working': 'toolsLastNotWorking' } as const;

// Both copies are one version unless an update left them apart.
function installedText(lang: Language, { service, project }: Tool) {
  if (service && project && service !== project) return `${t(lang, 'lobby')} ${service} · ${t(lang, 'sideRooms')} ${project}`;
  return service ?? project ?? '';
}

function ToolRow({ lang, tool, now }: { lang: Language; tool: Tool; now: number }) {
  const { installed, newest, behind, behindSince, last } = tool;
  const version = installedText(lang, tool);
  const since = behindSince ? ageLabel(lang, behindSince, now) : '';
  return (
    <li className="setting-row" data-tool={tool.tool}>
      <div className="setting-head">
        <strong>{nameOf(tool.tool)}</strong>
        {installed && newest && (
          <span className={behind ? 'error' : 'setting-line'}>
            {behind ? since ? fill(t(lang, 'toolsBehindSince'), { when: since }) : t(lang, 'toolsBehind') : t(lang, 'toolsCurrent')}
          </span>
        )}
      </div>
      {installed ? (
        <>
          <p>{fill(t(lang, version ? 'toolsInstalled' : 'toolsInstalledUnknown'), { version })}</p>
          {newest && <p className="setting-line">{fill(t(lang, 'toolsNewest'), { version: newest })}</p>}
          <p className={last?.result === 'failed' || last?.result === 'not-working' ? 'error' : 'setting-line'}>
            {last ? fill(t(lang, lastWords[last.result]), { when: ageLabel(lang, last.at, now) }).trim() : t(lang, 'toolsLastNone')}
          </p>
          {last?.reason && <p className="approval-preview">{last.reason}</p>}
        </>
      ) : <p className="setting-line">{t(lang, 'toolsNotInstalled')}</p>}
    </li>
  );
}

export function ToolsSection({ lang, online, tools, actions, now = Date.now }: ToolsProps & { lang: Language; online: boolean }) {
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const { load } = actions;
  useEffect(() => { if (online) load(); }, [load, online]);
  // A server without the route shows no part.
  if (!tools) return null;
  const busy = starting || tools.running;
  const behind = tools.tools.some((tool) => tool.behind);

  async function update() {
    setStarting(true);
    setRefusal(null);
    const answer = await actions.update();
    setStarting(false);
    if (!answer.ok) setRefusal(answer.refusal);
  }

  return (
    <section className="chat-card" aria-label={t(lang, 'tools')}>
      <strong>{t(lang, 'tools')}</strong>
      {tools.setting === 'off' && <p role="note">{t(lang, 'toolsOff')}</p>}
      <ul className="list-none pl-0">
        {tools.tools.map((tool) => <ToolRow key={tool.tool} lang={lang} tool={tool} now={now()} />)}
      </ul>
      <div role="status">
        {tools.running && <p>{t(lang, 'toolsRunning')}</p>}
        {!tools.running && tools.waiting && <p>{t(lang, 'toolsWaiting')}</p>}
      </div>
      {refusal !== null && !busy && (
        <div role="alert">
          <p className="error">{t(lang, 'upgradeRefused')}</p>
          {refusal && <p className="approval-preview">{refusal}</p>}
        </div>
      )}
      <div className="chat-actions">
        <PendingButton lang={lang} pending={busy} type="button" className="primary"
          disabled={!online || busy || tools.waiting || !behind} onClick={() => void update()}>
          {t(lang, behind ? 'toolsUpdate' : 'toolsNoneBehind')}
        </PendingButton>
      </div>
    </section>
  );
}
