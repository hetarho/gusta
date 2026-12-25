// The sheets of the Live view (HYPER-48): host names, environment values, earlier versions and build records.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { Answer } from '../../api/accounts';
import type { LiveBuild, LiveChange, LiveHosts, LiveRoom, LiveSource, LiveState } from '../../api/live';
import { safeLink } from '../../chat/Report';
import { t, type Key, type Language } from '../../i18n/strings';
import { PendingButton } from '../../ui/PendingButton';
import { Sheet } from '../accounts/Sheet';
import { dayLabel, timeLabel } from '../notices/day';

export const sheetNames = {
  hosts: 'liveHosts', values: 'liveValues', versions: 'liveVersions', builds: 'liveBuilds',
} as const satisfies Record<string, Key>;
export type SheetName = keyof typeof sheetNames;

type Props = {
  lang: Language; roomId: string; online: boolean; source: LiveSource; shown: LiveState;
};

/**
 * A list of the server's: read when the sheet opens, after a lost connection and whenever the view has read the state
 * again, which it does for every event of the product.
 */
function useList<T>(read: () => Promise<Answer<T>>, { online, shown }: Pick<Props, 'online' | 'shown'>) {
  const [data, setData] = useState<T>();
  const [failed, setFailed] = useState(false);
  const asked = useRef(0);
  const reader = useRef(read);
  reader.current = read;
  const load = useCallback(async () => {
    const turn = ++asked.current;
    const answer = await reader.current();
    // An older answer never replaces a newer one.
    if (turn !== asked.current) return;
    if (answer.ok) setData(answer.data);
    setFailed(!answer.ok);
  }, []);
  useEffect(() => { if (online) void load(); }, [load, online, shown]);
  return { data, failed, load };
}

const reasonOf = (lang: Language, { status, refusal }: { status: number; refusal: string }) =>
  status ? refusal || t(lang, 'liveRefused') : t(lang, 'liveNoAnswer');

/** One press at a time: in progress until the server has answered and the list was read again. */
function usePress(lang: Language, load: () => Promise<void>) {
  const [pending, setPending] = useState<string>();
  const [refused, setRefused] = useState<{ key: string; reason: string }>();
  async function press(key: string, request: () => Promise<Answer>) {
    setPending(key);
    setRefused(undefined);
    const answer = await request();
    await load();
    setPending(undefined);
    if (!answer.ok) setRefused({ key, reason: reasonOf(lang, answer) });
    return answer.ok;
  }
  return { pending, refused, press };
}

const Refused = ({ children }: { children: string }) =>
  <p className="error approval-preview" role="alert">{children}</p>;

function ReadState({ lang, loaded, failed }: { lang: Language; loaded: boolean; failed: boolean }) {
  if (failed) return <p className="error" role="alert">{t(lang, 'liveSheetError')}</p>;
  return loaded ? null : <p role="status">{t(lang, 'loading')}</p>;
}

const hostWords = {
  connected: 'liveHostConnected', connecting: 'liveHostConnecting', removing: 'liveHostRemoving', unconnected: 'liveHostUnconnected',
} as const satisfies Record<LiveHosts['names'][number]['state'], Key>;

const hostOf = (address: string) => {
  const href = safeLink(address);
  return href && new URL(href).host;
};

function Hosts({ lang, roomId, online, source, shown }: Props) {
  const { data, failed, load } = useList(() => source.readHosts(roomId), { online, shown });
  const { pending, refused, press } = usePress(lang, load);
  const [typed, setTyped] = useState('');
  const names = data?.names ?? [];
  // The one address that is not of a name of the owner's.
  const base = data && shown.addresses.find((address) => !names.some(({ host }) => host === hostOf(address)));
  const baseHref = base ? safeLink(base) : undefined;
  const failure = data?.failed && <Refused>{`${data.failed.host}: ${data.failed.reason}`}</Refused>;

  async function add(event: FormEvent) {
    event.preventDefault();
    const host = typed.trim();
    if (host && await press('add', () => source.addHost(roomId, host))) setTyped('');
  }

  return (
    <>
      <ReadState lang={lang} loaded={Boolean(data)} failed={failed} />
      {data && <ul className="list-none pl-0">
        {baseHref && <li className="setting-row">
          <a className="text-accent underline" href={baseHref} target="_blank" rel="noopener noreferrer">{hostOf(baseHref)}</a>
          <p className="text-muted">{t(lang, 'liveBaseAddress')}</p>
        </li>}
        {names.map(({ host, state, reason }) => (
          <li key={host} className="setting-row">
            <div className="setting-head"><strong>{host}</strong><span className="text-muted">{t(lang, hostWords[state])}</span></div>
            {reason && <p className="approval-preview">{reason}</p>}
            <div className="chat-actions">
              <PendingButton lang={lang} pending={pending === `remove:${host}` || state === 'removing'} type="button"
                disabled={!online || Boolean(pending) || state === 'connecting' || state === 'removing'}
                onClick={() => void press(`remove:${host}`, () => source.removeHost(roomId, host))}>{t(lang, 'liveRemove')}</PendingButton>
            </div>
          </li>
        ))}
      </ul>}
      {data && !baseHref && !shown.commit && data.zone && <p className="text-muted">{t(lang, 'liveBaseLater')}</p>}
      {refused && refused.key !== 'add' && <Refused>{refused.reason}</Refused>}
      {data && !data.zone && <>{failure}<p>{t(lang, 'liveNoDomain')}</p></>}
      {data?.zone && (
        <form onSubmit={(event) => void add(event)}>
          <label>{t(lang, 'liveHostName')}
            <input className="block w-full rounded-lg border border-edge bg-canvas px-3 min-h-(--size-target)" name="host"
              value={typed} readOnly={pending === 'add'} placeholder={`shop.${data.zone}`} inputMode="url"
              autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" required
              onChange={(event) => setTyped(event.target.value)} />
          </label>
          {refused?.key === 'add' ? <Refused>{refused.reason}</Refused> : failure}
          <div className="chat-actions">
            <PendingButton lang={lang} pending={pending === 'add'} type="submit" className="primary"
              disabled={!online || Boolean(pending)}>{t(lang, 'liveHostAdd')}</PendingButton>
          </div>
        </form>
      )}
    </>
  );
}

function Values({ lang, roomId, online, source, shown }: Props) {
  const { data, failed, load } = useList(() => source.readValues(roomId), { online, shown });
  const { pending, refused, press } = usePress(lang, load);
  const [name, setName] = useState('');
  // Uncontrolled: the value is in no state of the client and in no attribute of the page.
  const value = useRef<HTMLInputElement>(null);
  const field = 'block w-full rounded-lg border border-edge bg-canvas px-3 min-h-(--size-target)';

  async function save(event: FormEvent) {
    event.preventDefault();
    const named = name.trim(), input = value.current!;
    if (!named || !input.value) return;
    if (!await press('save', () => source.setValue(roomId, named, input.value))) return;
    input.value = '';
    setName('');
  }

  return (
    <>
      <p>{t(lang, 'liveValuesApply')}</p>
      <p className="text-muted">{t(lang, 'liveValuesReadable')}</p>
      <ReadState lang={lang} loaded={Boolean(data)} failed={failed} />
      {data?.length === 0 && <p>{t(lang, 'liveNoValues')}</p>}
      {data && <ul className="list-none pl-0">
        {data.map((saved) => (
          <li key={saved} className="setting-row">
            <code>{saved}</code>
            <div className="chat-actions">
              <button type="button" disabled={Boolean(pending)}
                onClick={() => { setName(saved); value.current!.focus(); }}>{t(lang, 'liveValueReplace')}</button>
              <PendingButton lang={lang} pending={pending === `remove:${saved}`} type="button" disabled={!online || Boolean(pending)}
                onClick={() => void press(`remove:${saved}`, () => source.removeValue(roomId, saved))}>{t(lang, 'liveRemove')}</PendingButton>
            </div>
          </li>
        ))}
      </ul>}
      {refused && refused.key !== 'save' && <Refused>{refused.reason}</Refused>}
      <form onSubmit={(event) => void save(event)}>
        <label>{t(lang, 'liveValueName')}
          <input className={field} name="name" value={name} readOnly={pending === 'save'} autoCapitalize="none" autoCorrect="off"
            spellCheck={false} autoComplete="off" required onChange={(event) => setName(event.target.value)} />
        </label>
        <label>{t(lang, 'liveValue')}
          <input ref={value} className={field} type="password" name="value" readOnly={pending === 'save'} autoComplete="off" required />
        </label>
        {refused?.key === 'save' && <Refused>{refused.reason}</Refused>}
        <div className="chat-actions">
          <PendingButton lang={lang} pending={pending === 'save'} type="submit" className="primary"
            disabled={!online || Boolean(pending)}>{t(lang, 'liveValueSave')}</PendingButton>
        </div>
      </form>
    </>
  );
}

/** The day and the time of `at`, empty when it is no time. */
export function when(lang: Language, at: string) {
  const day = dayLabel(lang, at, new Date());
  return day && `${day} ${timeLabel(lang, at)}`;
}

const Commit = ({ commit, subject }: { commit: string; subject?: string }) =>
  <p><code>{commit.slice(0, 7)}</code> {subject}</p>;

type VersionsProps = {
  /** The press on the product that waits for the server, and whether another one can be made. */
  changing?: LiveChange; blocked: boolean;
  /** Words for the publishing that runs. */
  progress?: string;
  refusal: LiveRoom['refusal'];
};

function Versions({ lang, roomId, source, shown, changing, blocked, progress, refusal }: Props & VersionsProps) {
  return (
    <>
      {progress && <p role="status">{progress}</p>}
      {!shown.versions.length && <p>{t(lang, 'liveNoVersions')}</p>}
      <ul className="list-none pl-0">
        {[...shown.versions].reverse().map(({ id, commit, subject, publishedAt, published }) => (
          <li key={id} className="setting-row" aria-current={published || undefined}>
            <Commit commit={commit} subject={subject} />
            <p className="text-muted">{when(lang, publishedAt)}</p>
            {published ? <p className="font-semibold text-accent">✓ {t(lang, 'liveVersionPublished')}</p> : (
              <div className="chat-actions">
                <PendingButton lang={lang} pending={changing === `return:${id}`} type="button" disabled={blocked}
                  onClick={() => source.change(roomId, `return:${id}`)}>{t(lang, 'liveReturn')}</PendingButton>
              </div>
            )}
          </li>
        ))}
      </ul>
      {refusal?.change.startsWith('return:') && <Refused>{refusal.reason === true ? t(lang, 'liveRefused') : refusal.reason}</Refused>}
    </>
  );
}

function Builds({ lang, roomId, online, source, shown }: Props) {
  const [record, setRecord] = useState<LiveBuild>();
  const { pending, refused, press } = usePress(lang, async () => {});
  const { lastBuild, versions } = shown;
  // A kept version was built and answered, or it would not be kept. A failed publishing leaves no version behind.
  const kept = [...versions].reverse().map(({ id, commit, subject }) => ({ version: id, commit, subject, ok: true }));
  const builds = lastBuild && !lastBuild.ok && !versions.some(({ id }) => id === lastBuild.version)
    ? [{ ...lastBuild, subject: '' }, ...kept] : kept;

  const open = (version: string) => press(version, async () => {
    const answer = await source.readBuild(roomId, version);
    if (answer.ok) setRecord(answer.data);
    return answer;
  });

  return (
    <>
      {!builds.length && <p>{t(lang, 'liveNoBuilds')}</p>}
      <ul className="list-none pl-0">
        {builds.map(({ version, commit, subject, ok }) => {
          const shownRecord = record?.version === version ? record : undefined;
          return (
            <li key={version} className="setting-row">
              <Commit commit={commit} subject={subject} />
              <p className={ok ? 'text-positive' : 'text-warning'}>{t(lang, ok ? 'liveBuildOk' : 'liveBuildFailed')}</p>
              <div className="chat-actions">
                <PendingButton lang={lang} pending={pending === version} type="button" aria-expanded={Boolean(shownRecord)}
                  disabled={!shownRecord && (!online || Boolean(pending))}
                  onClick={() => shownRecord ? setRecord(undefined) : void open(version)}>
                  {t(lang, shownRecord ? 'liveBuildHide' : 'liveBuildShow')}
                </PendingButton>
              </div>
              {refused?.key === version && <Refused>{refused.reason}</Refused>}
              {shownRecord && <>
                <p className="text-muted">{when(lang, shownRecord.at)}</p>
                {shownRecord.reason && <p className="approval-preview">{shownRecord.reason}</p>}
                {shownRecord.output
                  ? <pre className="overflow-x-auto overscroll-x-contain rounded-lg bg-canvas p-2" tabIndex={0}>{shownRecord.output}</pre>
                  : <p>{t(lang, 'liveBuildSilent')}</p>}
              </>}
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function LiveSheet({ name, close, ...props }: Props & VersionsProps & { name: SheetName; close: () => void }) {
  const { lang } = props;
  const Body = { hosts: Hosts, values: Values, versions: Versions, builds: Builds }[name];
  return (
    <Sheet title={t(lang, sheetNames[name])} close={close} dismissable>
      <Body {...props} />
      <div className="chat-actions">
        <button type="button" onClick={close}>{t(lang, 'close')}</button>
      </div>
    </Sheet>
  );
}
