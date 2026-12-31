import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCatalog, familyTier } from '../src/agent-catalog.mjs'
import { routeAgent, routeNamed, routeRecord, runLabel } from '../src/agent-route.mjs'
import { workModeFromSettings } from '../src/agent-policy.mjs'
import { SETTINGS, RUN_KEYS } from '../src/settings.mjs'
import { workerRetry, workRouteRow } from '../src/work-runner.mjs'
import { runWorkCLI } from '../src/work-cli.mjs'

const agents = ['claude', 'codex']
const probe = names => ({ installed: true, loggedIn: true, models: names.map(model => ({ model, efforts: ['low', 'medium', 'high', 'xhigh'] })) })
const catalog = buildCatalog({ claude: probe(['haiku', 'sonnet', 'opus', 'fable']), codex: probe(['luna-mini', 'terra', 'sol', 'astra']) }, agents)
const route = options => routeAgent({ agents, catalog, ...options })
const modes = ['speed', 'economy']

test('worker starts by mode and difficulty, leaving the default route unchanged', () => {
  for (const [difficulty, auto, speed, economy] of [
    ['simple', 'haiku@high', 'fable@low', 'haiku@medium'],
    [null, 'opus@high', 'fable@medium', 'sonnet@medium'],
    ['hard', 'opus@high', 'fable@high', 'opus@medium'],
  ]) {
    assert.deepEqual(route({ difficulty, mode: 'auto' }), route({ difficulty }))
    for (const [mode, expected] of Object.entries({ auto, speed, economy })) {
      const result = route({ difficulty, mode })
      assert.equal(runLabel(result.chosen), 'claude/' + expected)
      assert.equal(routeRecord(result).mode, mode === 'auto' ? undefined : mode)
    }
  }
})

test('explicit choices and non-worker starts take precedence', () => {
  for (const options of [
    { explicit: { model: 'sonnet' } }, { explicit: { effort: 'low' } },
    { models: { claude: 'sonnet' } }, { preferred: [{ tool: 'codex', model: 'terra' }] },
    { recommended: 'claude/haiku@medium' }, { role: 'reviewer' }, { role: 'scout' }, { role: 'gaps' },
  ]) for (const mode of modes) assert.deepEqual(route({ mode, ...options }).chosen, route(options).chosen)
})

test('a named planning worker takes its class from the mode and economy scores no class above', async () => {
  const request = { role: 'worker', kind: 'plan', explicit: { tool: 'codex' }, agents }
  for (const [mode, expected] of [['auto', 'sol@high'], ['speed', 'astra@medium'], ['economy', 'terra@medium']]) {
    const options = { ...request, mode }
    const named = await routeNamed(options, () => catalog)
    assert.equal(runLabel(named.chosen), 'codex/' + expected)
    assert.deepEqual(named.chosen, route(options).chosen)
    assert.equal(named.candidates.some(candidate => candidate.neededTier), mode === 'auto')
  }
  const writing = route({ ...request, kind: 'write', mode: 'economy' })
  assert.equal(writing.candidates.some(candidate => candidate.neededTier), false)
})

test('account, preference, role effort and another tool’s model leave the worker class open', () => {
  const accounts = { ...catalog, tools: catalog.tools.map(tool => ({ ...tool, accounts: [{ label: 'desk' }] })) }
  for (const [mode, model] of [['economy', 'terra'], ['speed', 'astra']]) {
    const explicit = { tool: 'codex', account: 'desk' }
    const pinned = route({ mode, explicit, catalog: accounts, efforts: { worker: 'low' } })
    assert.equal(runLabel(pinned.chosen), 'codex[desk]/' + model + '@low')
    const options = { mode, preferred: [{ tool: 'codex' }], models: { claude: 'opus' } }
    assert.equal(runLabel(route(options).chosen), 'codex/' + model + '@medium')
    const limited = { mode, agents: ['codex'], efforts: { worker: 'low' } }
    const workerRoute = routeRecord(route(limited))
    assert.equal(workerRoute.model, model)
    assert.equal(route({ ...limited, ...workerRetry({ workerRoute }, 1) }).chosen.effort, 'low')
  }
})

test('retry starts at hard and passes even an equal option on another tool when a higher one runs', () => {
  // A retry may switch tools. Compare the class and effort the work needs across catalogs.
  const level = ({ chosen: { tool, model, effort } }) => [familyTier(tool, model).tier, effort]
  const hard = level(route({ mode: 'auto', difficulty: 'hard' }))
  for (const mode of modes) {
    const retry = { mode, difficulty: 'simple', recovery: true }
    assert.deepEqual(level(route(retry)), hard)
    for (const difficulty of [null, 'hard']) {
      const failed = route({ mode, difficulty })
      const next = route({ ...retry, avoid: [failed.chosen] })
      assert.ok(next.score > failed.score)
      if (mode === 'economy') assert.deepEqual(level(next), hard)
    }
  }
})

test('a tool-only pin keeps retries on the tool and raises capability across modes', async () => {
  for (const kind of ['code', 'plan']) {
    const options = { agents, kind, explicit: { tool: 'codex' } }
    for (const [from, mode] of [['speed', 'speed'], ['auto', 'auto'], ['speed', 'auto']]) {
      const first = route({ ...options, mode: from })
      const workerRoute = routeRecord(first)
      assert.equal(runLabel(workerRoute), from === 'speed' ? 'codex/astra@medium' : 'codex/sol@high')
      const retry = { ...options, mode, ...workerRetry({ workerRoute }, 1) }
      for (const next of [route(retry), await routeNamed(retry, () => catalog), route({ ...options, mode, avoid: [workerRoute] })]) {
        assert.equal(next.chosen.tool, 'codex')
        assert.ok(next.score > first.score, runLabel(next.chosen))
        if (from === 'speed') assert.equal(runLabel(next.chosen), 'codex/astra@high')
      }
    }
  }
})

test('a task run keeps the higher scoring class available in every mode', async () => {
  for (const kind of ['plan', 'write']) {
    const ranking = { [kind]: { 'sonnet@5.6': 60, 'opus@5.6': 80 } }
    for (const mode of ['auto', ...modes]) {
      const options = { agents, kind, mode, ranking, recommended: 'claude/sonnet@medium', explicit: { tool: 'claude' } }
      assert.equal(runLabel(route(options).chosen), 'claude/opus@medium')
      assert.equal(runLabel((await routeNamed(options, () => catalog)).chosen), 'claude/opus@medium')
    }
  }
})

test('work retries preserve higher-priority starts in every mode', () => {
  for (const choice of [
    { recommended: 'claude/haiku@medium' }, { models: { claude: 'sonnet' } },
    { preferred: [{ tool: 'claude', model: 'sonnet' }] }, { explicit: { tool: 'claude', model: 'sonnet' } },
  ]) {
    const options = { policy: { tools: ['claude'] }, ...choice }
    const workerRoute = routeRecord(route(options))
    const retry = { ...options, ...workerRetry({ workerRoute }, 1) }
    for (const mode of modes) assert.deepEqual(route({ ...retry, mode }).chosen, route(retry).chosen)
  }
})

test('unlisted and out-of-policy model choices leave mode starts intact', () => {
  for (const mode of modes) {
    const options = { mode, policy: { tools: ['claude'] } }
    const stale = route({ ...options, models: { claude: 'retired' } })
    assert.match(stale.warning, /retired/)
    assert.deepEqual(stale.chosen, route(options).chosen)
    assert.deepEqual(route({ ...options, models: { codex: 'sol' } }).chosen, route(options).chosen)
  }
})

test('answered work resumes at its start, failures escalate and result rows report non-default modes', () => {
  for (const mode of modes) {
    const first = route({ mode })
    const workerRoute = routeRecord(first)
    const resumed = route({ mode, ...workerRetry({ workerRoute, directive: { note: 'Plan updated' } }, 1) })
    assert.deepEqual(resumed.chosen, first.chosen)
    const retry = route({ mode, ...workerRetry({ workerRoute }, 1) })
    assert.ok(retry.score > first.score)
    assert.equal(workRouteRow('task', retry).mode, mode)
  }
  assert.deepEqual(workRouteRow('task', route({})), { task: 'task', run: 'claude/opus@high' })
})

test('worker setting, one-run override and refusal before dispatch', async () => {
  const settings = [{ key: 'work-mode', value: 'economy' }]
  assert.ok(RUN_KEYS.includes('work-mode'))
  assert.equal(workModeFromSettings([]), SETTINGS['work-mode'].default)
  assert.equal(runLabel(route({ mode: workModeFromSettings(settings) }).chosen), 'claude/sonnet@medium')
  assert.equal(runLabel(route({ mode: workModeFromSettings(settings, 'speed') }).chosen), 'claude/fable@medium')
  assert.equal(workModeFromSettings(settings, 'auto'), 'auto')
  assert.equal(SETTINGS['work-mode'].accepts('unknown'), false)
  await assert.rejects(runWorkCLI(['run', '--work-mode', 'unknown']), /auto.*speed.*economy/)
})

test('agents lists the effective work mode without saving the override', t => {
  const root = mkdtempSync(join(tmpdir(), 'work-mode-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'spec'))
  writeFileSync(join(root, 'spec', 'SETTINGS.md'), '# SETTINGS\n- work-mode: economy\n')
  // Isolate the listing from installed tools, accounts and user settings.
  const env = { HOME: root, USERPROFILE: root, PATH: root, XDG_CONFIG_HOME: root, XDG_STATE_HOME: root }
  const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
  const list = (...args) => spawnSync(process.execPath, [cli, 'agents', ...args], { cwd: root, env, encoding: 'utf8' })
  const preview = list('--work-mode', 'speed', '--json')
  assert.equal(preview.status, 0, preview.stderr)
  assert.equal(JSON.parse(preview.stdout).workMode, 'speed')
  assert.match(list().stdout, /work-mode: economy/)
  const invalid = list('--work-mode=unknown')
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /auto.*speed.*economy/)
})
