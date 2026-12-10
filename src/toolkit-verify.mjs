// gusta toolkit verify <path>: the author's end-to-end proof. A sample project is copied into a
// fresh Git repository with no remote, the kit is installed there with verify.answers, the
// unattended loop runs the kit's tasks, and the result is judged from what is on disk: every task
// done, every output present, every verify command passing. Nothing can be pushed — the copy has
// no remote and its settings forbid it — and the copy is deleted unless --keep.
import { cp, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { git } from './workspace.mjs'
import { writeSettings, readSettings, agentList } from './settings.mjs'
import { vibeLoop } from './vibe-loop.mjs'
import { loadToolkit } from './toolkit-manifest.mjs'
import { toolkitAdd } from './toolkit.mjs'
import { STATE, runShell, taskIndex, taskSt, listFiles } from './toolkit-project.mjs'
import { SkillPackageError } from './errors.mjs'

export const VERIFY_TAG = 'kitv'
const fail = (message, details = []) => { throw new SkillPackageError(message, details) }
const present = (file) => stat(file).then(() => true, () => false)

async function copyInto(from, to) {
  await mkdir(path.dirname(to), { recursive: true })
  await cp(from, to, { recursive: true })
}

export async function toolkitVerify(options = {}, injected = {}) {
  const deps = { loop: vibeLoop, loopInjected: {}, add: toolkitAdd, addInjected: {}, shell: runShell, env: process.env, ...injected }
  const kit = await loadToolkit(options.path), { manifest } = kit
  const sample = options.sample ? path.resolve(options.sample) : manifest.verify?.sample ? path.join(kit.root, manifest.verify.sample) : null
  if (!sample) fail('표본 프로젝트가 필요합니다 — toolkit.json의 verify.sample 또는 --sample <project dir>.')
  if (!await present(path.join(sample, STATE))) fail('표본 프로젝트에 spec/STATE.md가 없습니다 — gusta spec이 있는 프로젝트여야 합니다.', [sample])
  const maxHours = options.maxHours === undefined ? undefined : Number(options.maxHours)
  if (maxHours !== undefined && !(maxHours > 0)) fail('--max-hours에는 0보다 큰 수가 필요합니다.')
  const temporary = await mkdtemp(path.join(deps.tmpdir ?? os.tmpdir(), 'gusta-toolkit-verify-'))
  const project = path.join(temporary, 'project'), secretsHome = path.join(temporary, 'secrets'), env = { ...deps.env, GUSTA_SECRETS_HOME: secretsHome }
  try {
    // A copy without the sample's Git history: no remote to push to, no runtime state of another run.
    await cp(sample, project, { recursive: true, filter: (source) => path.basename(source) !== '.git' })
    await git(project, ['init', '--quiet', '-b', 'main'])
    await mkdir(path.join(temporary, 'no-hooks'))
    for (const [key, value] of [['user.name', 'gusta toolkit verify'], ['user.email', 'toolkit-verify@localhost'], ['commit.gpgsign', 'false'], ['core.hooksPath', path.join(temporary, 'no-hooks')]]) await git(project, ['config', key, value])
    const sampled = (await readSettings({ root: project })).values
    await writeSettings(project, { land: 'main', 'land-via': 'merge', plan: 'main', deploy: '-', push: false, 'coord-push': false, 'prune-branches': false, ...(sampled.version === undefined || sampled.version === '?' ? { version: 'off' } : {}), ...(sampled['agent-block'] === undefined || sampled['agent-block'] === '?' ? { 'agent-block': false } : {}) })
    await git(project, ['add', '-A'])
    await git(project, ['commit', '--quiet', '-m', 'toolkit verify sample'])
    if (!options.adapter && !agentList((await readSettings({ root: project })).values.agents)) fail('표본 프로젝트의 SETTINGS agents가 정해져 있지 않습니다 — 표본에 agents를 정하거나 --adapter <json>을 주세요.')
    const added = await deps.add({ path: kit.root, targetRoot: project, answersValue: manifest.verify?.answers ?? {}, secret: options.secret }, { ...deps.addInjected, env, ask: null })
    const ids = added.tasks.map((task) => task.id)
    // The host reads the kit's secrets from the temporary config home only and hands them to its units;
    // the rest of the environment is the caller's (the loop's preflight looks its commands up in it).
    // A command adapter is the whole session: no AI tool is probed for permissions it will not use.
    const loop = await deps.loop({ targetRoot: project, tag: VERIFY_TAG, tasks: ids, env, ...(options.adapter ? { adapter: path.resolve(options.adapter), probe: false } : {}), ...(maxHours ? { maxHours } : {}) }, deps.loopInjected)
    // The session's own checkout holds what its tasks left (it is kept: prune-branches false).
    const session = loop.cwd && await present(path.join(loop.cwd, STATE)) ? loop.cwd : project
    const index = await taskIndex(session), tasks = []
    for (const task of added.tasks) tasks.push({ key: task.key, id: task.id, st: (await taskSt(index, task.id)).st })
    const outputs = []
    for (const output of manifest.outputs ?? []) outputs.push({ id: output.id, path: output.path, kind: output.kind, present: await present(path.join(session, output.path)) })
    const commands = []
    for (const command of manifest.verify?.commands ?? []) {
      const run = await deps.shell(command, { cwd: session, env })
      commands.push({ command, code: run.code, ok: run.code === 0, ...(run.code === 0 ? {} : { tail: run.tail }) })
    }
    const report = loop.report && await present(path.join(session, loop.report)) ? loop.report : null
    // A run refused at its preflight says which checks failed (the loop keeps them next to its manifest).
    const refused = loop.error && loop.manifest ? await readFile(path.join(path.dirname(loop.manifest), 'preflight.json'), 'utf8').then((text) => JSON.parse(text).checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.detail}`), () => []) : []
    let out = null
    if (options.out) {
      out = path.resolve(options.out)
      for (const output of outputs.filter((entry) => entry.present)) await copyInto(path.join(session, output.path), path.join(out, 'outputs', output.path))
      for (const file of await listFiles(path.join(session, 'spec/reports'))) await copyInto(path.join(session, 'spec/reports', file), path.join(out, 'reports', file))
    }
    const ok = tasks.every((task) => task.st.startsWith('done')) && outputs.every((output) => output.present) && commands.every((command) => command.ok)
    return { schemaVersion: 1, ok, kit: { name: manifest.name, version: manifest.version }, tasks, outputs, commands, report: report && out ? path.join(out, 'reports', path.basename(report)) : report,
      loop: { reason: loop.reason ?? null, units: loop.units ?? 0, ...(loop.error ? { error: loop.error } : {}), ...(refused.length ? { details: refused } : {}) }, ...(out ? { out } : {}), ...(options.keep ? { project, session } : {}) }
  } finally {
    // Secret values never outlive the run, kept project or not.
    await rm(secretsHome, { recursive: true, force: true })
    if (!options.keep) await rm(temporary, { recursive: true, force: true, maxRetries: 3 })
  }
}
