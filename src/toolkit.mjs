// gusta toolkit add|update|remove|status: install a packaged task set (a toolkit) into a gusta
// project so that /gusta start runs it unattended. The package is judged first, the planning
// branch is merged, intake is settled once, task numbers come from the shared reservation, and
// everything lands as one spec-only planning commit — or not at all (lint failure undoes it).
// Selling a kit is not gusta's: commerce is shown and its vendor/sku recorded, and the only hook
// is the license check that may refuse an install.
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { yymmdd, KIT_NAME } from './spec-format.mjs'
import { lintSpec } from './spec-lint.mjs'
import { vibePlanSync, vibePlanPush } from './vibe-plan.mjs'
import { vibeTask } from './vibe-task.mjs'
import { vibeLog } from './vibe-inbox.mjs'
import { coordView } from './vibe-coord.mjs'
import { readSettings } from './settings.mjs'
import { policyFromSettings } from './agent-policy.mjs'
import { agentCatalog } from './agent-catalog.mjs'
import { getPackageInfo } from './package-info.mjs'
import { loadToolkit, renderText, satisfies, compareVersions, ENV_NAME } from './toolkit-manifest.mjs'
import { resolveIntake, assertComplete } from './toolkit-intake.mjs'
import { renderKit, renderIntake, readKits, kitDir, kitFilesDir, cell } from './toolkit-doc.mjs'
import { storedSecrets, writeKitSecrets, removeKitSecrets, readKitSecrets, spendStatus, findSecretLeaks } from './toolkit-secrets.mjs'
import { STATE, Journal, runShell, listFiles, openProject, assertCommitted, taskIndex, taskSt, heldTasks, binding, kitRun, allocateIds, editTasks, commitPlanning } from './toolkit-project.mjs'
import { SkillPackageError } from './errors.mjs'

const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const HOOK_TIMEOUT_MS = 120000
const defaults = (injected) => ({ now: () => new Date(), env: process.env, ask: null, planSync: vibePlanSync, planPush: vibePlanPush, reserve: (options) => vibeTask({ ...options, step: 'reserve' }),
  lint: lintSpec, log: vibeLog, view: coordView, catalog: null, shell: runShell, packageVersion: async () => (await getPackageInfo()).version, ...injected })

// T003–T005 for a run of consecutive numbers, else the IDs as they are.
const span = (ids) => {
  const numbers = ids.map((id) => Number(id.slice(1)))
  return ids.length > 2 && numbers.every((number, index) => index === 0 || number === numbers[index - 1] + 1) ? `${ids[0]}–${ids.at(-1)}` : ids.join(' ') || 'record only'
}
const oneLine = (value) => typeof value === 'string' && value.trim() ? value : null
// The package as the record names it: its path inside the project, else its folder name — never a path of one device.
const sourceOf = (root, kitRoot) => { const relative = path.relative(root, kitRoot); return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative.split(path.sep).join('/') : path.basename(kitRoot) }

async function readAnswers(options) {
  if (options.answersValue !== undefined) return options.answersValue ?? {}
  if (!options.answers) return {}
  let value
  try { value = JSON.parse(await readFile(path.resolve(options.answers), 'utf8')) } catch (error) { fail('--answers 파일을 JSON으로 읽을 수 없습니다.', [error.message]) }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail('--answers 파일은 { "<intake id>": <값> } 객체입니다.')
  return value
}
function secretArgs(list = []) {
  const values = {}
  for (const pair of list) {
    const at = pair.indexOf('='), name = pair.slice(0, at)
    if (at < 1 || !ENV_NAME.test(name) || at === pair.length - 1) fail('--secret은 <ENV>=<값> 형식입니다.', [at < 1 ? '(이름 없음)' : name])
    values[name] = pair.slice(at + 1)
  }
  return values
}

// hooks.license-check: the seller's own check, run in the package folder. Non-zero refuses the install.
async function licenseCheck(kit, root, deps) {
  const command = kit.manifest.hooks?.['license-check']
  if (!command) return null
  const result = await deps.shell(command, { cwd: kit.root, timeoutMs: HOOK_TIMEOUT_MS, env: { ...deps.env, GUSTA_TOOLKIT_NAME: kit.manifest.name, GUSTA_TOOLKIT_VERSION: kit.manifest.version, GUSTA_TOOLKIT_TARGET: root } })
  if (result.code !== 0) fail(`툴킷의 license-check가 설치를 거절했습니다 (종료 코드 ${result.code}${result.timedOut ? ', 시간 초과' : ''}).`, result.tail)
  return 'passed'
}

// A todo task leaves only when nothing that stays waits on it (STATE dep of a row that is neither leaving nor rewritten).
function withoutNeeded(leaving, index, rewritten = new Set()) {
  for (;;) {
    const going = new Set(leaving.map((entry) => entry.task))
    const needed = new Set([...index.rows].filter(([id]) => !going.has(id) && !rewritten.has(id)).flatMap(([, row]) => row.dep))
    const next = leaving.filter((entry) => !needed.has(entry.task))
    if (next.length === leaving.length) return next
    leaving = next
  }
}
const publish = async (root, deps) => Promise.resolve().then(() => deps.planPush({ targetRoot: root })).catch((error) => {
  if (!(error instanceof SkillPackageError)) throw error
  return { ok: false, error: error.message, details: error.details }
})
const published = (push) => push.ok !== false && !push.pending ? {} : { nextAction: '기획 커밋은 이 checkout에 있습니다. 원인을 해결한 뒤 gusta vibe plan-push로 기획 브랜치에 올리세요.' }

async function install(mode, options, injected) {
  const deps = defaults(injected), kit = await loadToolkit(options.path), { manifest } = kit, name = manifest.name
  const root = await openProject(options)
  const recorded = async () => (await readKits(root)).find((entry) => entry.name === name) ?? null
  const guard = (found) => {
    if (mode === 'add' && found) fail(`${name}은 이미 설치돼 있습니다(${found.kit?.version ?? '기록 손상'}) — 새 버전은 gusta toolkit update <path>로 올리세요.`)
    if (mode === 'add') return
    if (!found?.kit) fail(`${name}이 설치돼 있지 않습니다 — gusta toolkit add <path>로 설치하세요.`)
    const order = compareVersions(manifest.version, found.kit.version)
    if (order < 0 || (order === 0 && !found.kit.st?.startsWith('removed@'))) fail(`설치된 버전(${found.kit.version})보다 새 버전이 필요합니다: ${manifest.version}`)
  }
  guard(await recorded())
  const running = await deps.packageVersion()
  if (manifest.requires?.gusta && !satisfies(manifest.requires.gusta, running)) fail(`이 툴킷은 gusta ${manifest.requires.gusta}가 필요합니다 (실행 중 ${running}).`)
  await assertCommitted(root)
  // A dry run changes nothing: no license activation, no merge, no reserved number.
  let license = manifest.hooks?.['license-check'] ? 'skipped (dry-run)' : null, sync = { reason: 'dry-run' }
  if (!options.dryRun) {
    license = await licenseCheck(kit, root, deps)
    sync = await deps.planSync({ targetRoot: root })
    guard(await recorded())
  }
  const installed = await recorded()
  const intake = await resolveIntake({ manifest, given: await readAnswers(options), kept: Object.fromEntries((installed?.intake?.answers ?? []).map((entry) => [entry.id, entry.value])),
    secretsGiven: secretArgs(options.secret), stored: await storedSecrets(root, name, { env: deps.env }), env: deps.env, ask: deps.ask })
  assertComplete(intake)
  const secrets = intake.secrets.map(({ id, env, state, required }) => ({ id, env, state, required }))

  const held = installed ? await heldTasks(root, deps.view) : new Set(), index = await taskIndex(root)
  const bound = await binding(root, index.state, options.bind ?? installed?.kit?.ssot ?? null)
  const existing = new Map()
  // A recorded task that exists nowhere any more is planned again under a new number.
  for (const row of installed?.kit?.tasks ?? []) {
    const now = await taskSt(index, row.task, held)
    if (now.st !== 'missing') existing.set(row.key, { ...row, ...now })
  }
  const keys = manifest.tasks.map((task) => task.key), fresh = keys.filter((key) => !existing.has(key))
  const rewritten = new Set(keys.filter((key) => existing.get(key)?.todo).map((key) => existing.get(key).task))
  const dropped = withoutNeeded([...existing.values()].filter((entry) => !keys.includes(entry.key) && entry.todo), index, rewritten)
  const orphans = [...existing.values()].filter((entry) => !keys.includes(entry.key) && !dropped.includes(entry))
  const agents = policyFromSettings((await readSettings({ root })).settings).tools
  const routed = manifest.tasks.some((task) => task.judgment && (!existing.has(task.key) || existing.get(task.key).todo))
  const catalog = routed ? await Promise.resolve().then(() => (deps.catalog ?? (() => agentCatalog({ targetRoot: root, env: deps.env }, { agents: agents.join(',') })))()).catch(() => null) : null
  const ids = options.dryRun ? [] : await allocateIds(root, fresh.length, { reserve: deps.reserve, planDisabled: sync.reason === 'plan-disabled' })
  const idOf = new Map(keys.map((key) => [key, existing.get(key)?.task ?? ids[fresh.indexOf(key)] ?? null]))
  const planned = manifest.tasks.map((task, position) => {
    const current = existing.get(task.key), action = !current ? 'new' : current.todo ? 'rewrite' : 'keep'
    // serial: each task also waits for the one listed before it, so no two of the kit's tasks run at once.
    const depKeys = [...new Set([...(task.dep ?? []), ...(manifest.serial && position > 0 ? [keys[position - 1]] : [])])]
    return { key: task.key, task, action, id: idOf.get(task.key), depKeys, st: action === 'keep' ? current.st : 'todo', version: action === 'keep' ? current.version : manifest.version,
      run: action === 'keep' ? null : kitRun(task.judgment, agents, catalog) }
  })
  const summary = { schemaVersion: 1, ok: true, action: mode, kit: { name, version: manifest.version, title: manifest.title, ...(installed?.kit ? { from: installed.kit.version } : {}) },
    ...(manifest.license ? { license: manifest.license } : {}), ...(manifest.commerce ? { commerce: manifest.commerce } : {}), ...(license ? { licenseCheck: { command: manifest.hooks['license-check'], result: license } } : {}) }
  if (options.dryRun) return { ...summary, dryRun: true, tasks: planned.map(({ key, action, id, depKeys, run }) => ({ key, action, id, dep: depKeys, ...(run ? { run } : {}) })), dropped: dropped.map(({ key, task }) => ({ key, id: task })), secrets }

  const date = yymmdd(deps.now()), filesDir = kitFilesDir(name), journal = new Journal(root), tasks = [], rows = [], payload = new Map()
  const values = { kit: { name, version: manifest.version, files: filesDir }, intake: Object.fromEntries(intake.answers.map((entry) => [entry.id, entry.value])), task: Object.fromEntries(idOf),
    secret: Object.fromEntries((manifest.secrets ?? []).map((secret) => [secret.id, secret.env])) }
  let commit = null, secretsPath = null, keptFiles = []
  try {
    const before = (await deps.lint({ targetRoot: root })).errors
    for (const entry of planned) {
      const current = existing.get(entry.key)
      if (entry.action === 'keep') { tasks.push({ key: entry.key, id: entry.id, action: 'keep', st: entry.st, version: entry.version, file: current.file }); continue }
      const template = kit.templates.get(entry.key), file = `spec/tasks/${entry.id}.${name}-${entry.key}.md`
      const title = cell(renderText(template.title, values, manifest)), dep = entry.depKeys.map((key) => idOf.get(key)), touches = entry.task.touches ?? manifest.touches ?? []
      const quote = ['st:todo', `ssot:${bound.ssot}`, `base:${bound.base}`, `dep:${dep.join(' ') || '-'}`, `touches:${touches.join(' ') || '-'}`, `explore:${entry.task.explore ?? '-'}`, `run:${entry.run}`, `kit:${name}@${manifest.version}`]
      if (current?.file && current.file !== file) await journal.remove(current.file)
      await journal.write(file, `---\ngusta-kind: task\n---\n# ${entry.id} ${title}\n> ${quote.join(' | ')}\n\n${renderText(template.body, values, manifest)}`)
      rows.push({ id: entry.id, title, domain: bound.domain, dep })
      tasks.push({ key: entry.key, id: entry.id, action: entry.action, st: 'todo', version: entry.version, file, title, dep, run: entry.run })
    }
    for (const entry of dropped) await journal.remove(entry.file)
    const suggest = tasks.filter((task) => task.action !== 'keep' && task.dep.every((id) => index.done.has(id))).map((task) => task.id)
    await journal.write(STATE, editTasks(index.state, { rows, drop: dropped.map((entry) => entry.task), suggest }))
    await journal.write(`${kitDir(name)}/KIT.md`, renderKit({ name, version: manifest.version, st: `installed@${date}`, source: sourceOf(root, kit.root), ssot: bound.ssot === '-' ? null : bound.ssot,
      vendor: oneLine(manifest.commerce?.vendor), sku: oneLine(manifest.commerce?.sku), outputs: manifest.outputs ?? [], verify: manifest.verify?.commands ?? [],
      tasks: [...tasks.map((task) => ({ key: task.key, task: task.id, version: task.version, st: task.st })), ...orphans.map(({ key, task, version, st }) => ({ key, task, version, st }))] }))
    await journal.write(`${kitDir(name)}/INTAKE.md`, renderIntake({ name, version: manifest.version, answers: intake.answers, secrets: intake.secrets }))
    // The payload sits under spec/ so the spec-only planning commit carries it to every device.
    for (const entry of manifest.files ?? []) {
      const from = path.join(kit.root, entry.from), to = entry.to.replace(/\/$/, '')
      if ((await stat(from)).isDirectory()) for (const file of await listFiles(from)) payload.set(`${to}/${file}`, path.join(from, file))
      else payload.set(to, from)
    }
    for (const [target, source] of payload) await journal.write(`${filesDir}/${target}`, await readFile(source), (await stat(source)).mode & 0o777)
    // Files the new version dropped go, unless a started task of an older version may still read them.
    const stale = (await listFiles(path.join(root, filesDir))).filter((file) => !payload.has(file))
    if ([...existing.values()].some((entry) => entry.open && !entry.todo)) keptFiles = stale
    else for (const file of stale) await journal.remove(`${filesDir}/${file}`)
    // No value may reach the repository, whatever an answer or a package file carried.
    const leaked = []
    for (const file of journal.paths) if (findSecretLeaks(await readFile(path.join(root, file), 'utf8').catch(() => ''), intake.secrets).length) leaked.push(file)
    if (leaked.length) fail('secret 값이 저장소에 쓰일 파일에 들어 있어 모두 되돌렸습니다 — intake 답이나 패키지 파일에 값을 넣지 마세요.', leaked)
    const added = (await deps.lint({ targetRoot: root })).errors.filter((error) => !before.includes(error))
    if (added.length) fail('설치한 문서가 spec lint를 통과하지 못해 모두 되돌렸습니다 (예약한 태스크 번호는 다시 쓰지 않습니다).', added)
    const provided = Object.fromEntries(intake.secrets.filter((secret) => secret.value !== null).map((secret) => [secret.env, secret.value]))
    if (Object.keys(provided).length) secretsPath = await writeKitSecrets(root, name, provided, { env: deps.env })
    commit = await commitPlanning(root, journal, `gusta toolkit ${mode} ${name}@${manifest.version}: ${span(tasks.filter((task) => task.action !== 'keep').map((task) => task.id))}`)
  } catch (error) {
    await journal.rollback()
    throw error
  }
  const push = commit ? await publish(root, deps) : { ok: true, pushed: null, reason: 'unchanged' }
  const log = commit ? await deps.log({ targetRoot: root, text: `gusta toolkit ${mode} ${name}@${manifest.version} ${span(tasks.filter((task) => task.action !== 'keep').map((task) => task.id))}` }).then((result) => result.line, () => null) : null
  return { ...summary, tasks, dropped: dropped.map(({ key, task }) => ({ key, id: task })), record: `${kitDir(name)}/KIT.md`, intake: `${kitDir(name)}/INTAKE.md`, payload: { dir: filesDir, files: payload.size, ...(keptFiles.length ? { kept: keptFiles } : {}) },
    secrets, secretsFile: secretsPath, commit, planPush: push, ...published(push), log, next: '/gusta start' }
}

export const toolkitAdd = (options = {}, injected = {}) => install('add', options, injected)
export const toolkitUpdate = (options = {}, injected = {}) => install('update', options, injected)

// gusta toolkit remove <name> [--purge-secrets]: todo tasks go, started and finished ones stay with the record.
export async function toolkitRemove(options = {}, injected = {}) {
  const deps = defaults(injected), name = options.name
  if (!KIT_NAME.test(name ?? '')) fail('gusta toolkit remove <name> [--purge-secrets]')
  const root = await openProject(options)
  await assertCommitted(root)
  if (!options.dryRun) await deps.planSync({ targetRoot: root })
  const installed = (await readKits(root)).find((entry) => entry.name === name)
  if (!installed?.kit) fail(`${name}이 설치돼 있지 않습니다.`)
  const held = await heldTasks(root, deps.view), index = await taskIndex(root), entries = []
  for (const row of installed.kit.tasks) entries.push({ ...row, ...await taskSt(index, row.task, held) })
  const removed = withoutNeeded(entries.filter((entry) => entry.todo), index)
  const kept = entries.filter((entry) => !removed.includes(entry) && entry.st !== 'missing')
  const result = { schemaVersion: 1, ok: true, action: 'remove', kit: { name, version: installed.kit.version }, removed: removed.map(({ key, task }) => ({ key, id: task })), kept: kept.map(({ key, task, st }) => ({ key, id: task, st })), record: kept.length ? 'removed' : 'deleted' }
  if (options.dryRun) return { ...result, dryRun: true }
  const journal = new Journal(root), directory = kitDir(name)
  let commit = null
  try {
    const before = (await deps.lint({ targetRoot: root })).errors
    for (const entry of removed) await journal.remove(entry.file)
    if (removed.length) await journal.write(STATE, editTasks(index.state, { drop: removed.map((entry) => entry.task) }))
    if (!kept.length) for (const file of await listFiles(path.join(root, directory))) await journal.remove(`${directory}/${file}`)
    else {
      await journal.write(`${directory}/KIT.md`, renderKit({ ...installed.kit, st: `removed@${yymmdd(deps.now())}`, tasks: kept.map(({ key, task, version, st }) => ({ key, task, version, st })) }))
      if (!kept.some((entry) => entry.open)) for (const file of await listFiles(path.join(root, kitFilesDir(name)))) await journal.remove(`${kitFilesDir(name)}/${file}`)
    }
    const added = (await deps.lint({ targetRoot: root })).errors.filter((error) => !before.includes(error))
    if (added.length) fail('제거한 결과가 spec lint를 통과하지 못해 모두 되돌렸습니다.', added)
    commit = await commitPlanning(root, journal, `gusta toolkit remove ${name}@${installed.kit.version}: ${span(removed.map((entry) => entry.task))}`)
  } catch (error) {
    await journal.rollback()
    throw error
  }
  const push = commit ? await publish(root, deps) : { ok: true, pushed: null, reason: 'unchanged' }
  if (commit) await deps.log({ targetRoot: root, text: `gusta toolkit remove ${name}@${installed.kit.version} ${span(removed.map((entry) => entry.task))}` }).catch(() => null)
  // Values on this device outlive the record unless the owner says otherwise.
  const purged = options.purgeSecrets ? await removeKitSecrets(root, name, { env: deps.env }) : null
  return { ...result, commit, planPush: push, ...published(push), secrets: purged ? { purged: purged.removed } : { purged: false, hint: '이 기기의 secret 값은 그대로입니다 — 지우려면 --purge-secrets.' } }
}

// gusta toolkit status: installed kits, each task's st now, outputs on disk, secrets on this device, spend against cap. No value is shown.
export async function toolkitStatus(options = {}, injected = {}) {
  const deps = defaults(injected), root = await openProject(options), index = await taskIndex(root)
  const [secrets, spend] = [await readKitSecrets(root, { env: deps.env }), await spendStatus(root, { env: deps.env })]
  const kits = []
  for (const { name, kit, intake } of await readKits(root)) {
    if (!kit) continue
    const tasks = []
    for (const row of kit.tasks) tasks.push({ key: row.key, id: row.task, version: row.version, st: (await taskSt(index, row.task)).st })
    const outputs = await Promise.all(kit.outputs.map(async (entry) => ({ ...entry, present: await stat(path.join(root, entry.path)).then(() => true, () => false) })))
    kits.push({ name, version: kit.version, st: kit.st, source: kit.source, ssot: kit.ssot ?? '-', ...(kit.vendor ? { vendor: kit.vendor } : {}), ...(kit.sku ? { sku: kit.sku } : {}), tasks, outputs, verify: kit.verify, answers: intake?.answers ?? [],
      secrets: secrets.filter((secret) => secret.kit === name).map((secret) => {
        const meter = spend.find((entry) => entry.kit === name && entry.id === secret.id)
        return { id: secret.id, env: secret.env, present: secret.value !== null, ...(meter ? { cap: meter.cap, spent: meter.spent, exceeded: meter.exceeded, ...(meter.error ? { error: meter.error } : {}) } : {}) }
      }) })
  }
  return { schemaVersion: 1, ok: true, kits }
}
