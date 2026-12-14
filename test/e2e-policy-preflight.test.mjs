import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture, git, execute } from './helpers/vibe-fixture.mjs'
import { vibePreflight } from '../src/vibe.mjs'
import { lintSpec } from '../src/spec-lint.mjs'

const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const command = 'playwright test'
const mixed = 'node --version && cypress run'
const save = async (root, arch) => {
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), arch)
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'verification policy')
}
const support = (arch, stage) => arch.replace('\n## chg', `- ARCH-3 [o] Product support\n  - product-stage: ${stage}\n\n## chg`)

test('lint and preflight warn once without requiring skipped or refused executables on PATH', async (t) => {
  const { root, arch } = await fixture(t, 1)
  const tiers = arch.replace('task, before done: `node --version`', 'task, before done: `detox test`')
    .replace('batch, before code push: `node --version`', `batch, before code push: \`${command}\`, \`${mixed}\``)
  await save(root, support(tiers, 'beta'))
  const lint = await lintSpec({ targetRoot: root })
  assert.equal(lint.ok, true, lint.errors.join('\n'))
  const warnings = lint.warnings.filter((line) => line.includes('E2E'))
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /beta.*detox test.*playwright test.*cypress run.*E2E만 분리.*\/gusta update/)
  const check = await vibePreflight({ targetRoot: root, provider: 'codex' })
  const row = check.checks.find((entry) => entry.name === 'e2e-policy')
  assert.deepEqual([row.ok, row.warning, row.needsUser], [true, true, false])
  assert.match(row.detail, /stage beta.*split E2E out of `node --version && cypress run`/)
  assert.equal(check.ok, true, JSON.stringify(check.checks))
  assert.deepEqual(check.needsUser, [])
})

test('a plan below production produces one warning covering batch and CI, while production CI is valid', async (t) => {
  const { root, arch } = await fixture(t, 1)
  const planned = arch.replace(/  - task,[\s\S]+?GitHub Actions\.\n/, '  - plan: `checks.json`.\n')
  await writeFile(path.join(root, 'checks.json'), JSON.stringify({ schemaVersion: 1, checks: [
    { id: 'unit', tier: 'task', command: 'node --version' }, { id: 'ui', tier: 'batch', command }, { id: 'remote', tier: 'ci', command: 'npm run smoke' }] }))
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { smoke: 'cypress run' } }))
  await save(root, planned)
  const lint = await lintSpec({ targetRoot: root })
  const warnings = lint.warnings.filter((line) => line.includes('E2E'))
  assert.equal(lint.ok, true, lint.errors.join('\n'))
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /선언되지 않아 production 이전.*checks.json.*playwright.*npm run smoke.*cypress.*\/gusta update/)
  const flight = await vibePreflight({ targetRoot: root, provider: 'codex' })
  assert.equal(flight.ok, true, JSON.stringify(flight.checks))
  assert.match(flight.checks.find((entry) => entry.name === 'e2e-policy').detail, /stage undeclared.*batch ui.*ci remote.*declare/)
  await save(root, support(planned, 'production'))
  assert.deepEqual((await lintSpec({ targetRoot: root })).warnings.filter((line) => line.includes('E2E')), [])
})

test('the CLI exposes a typed refusal to JSON callers, with exit code 1', async (t) => {
  const { root } = await fixture(t, 1)
  const refusal = await execute(process.execPath, [cli, 'vibe', 'check', '--target', root, '--json', '--', 'playwright', 'test']).catch((error) => error)
  const data = JSON.parse(refusal.stdout)
  assert.deepEqual([refusal.code, data.ok, data.reason, data.stage, data.tier, data.rule, data.runner], [1, false, 'e2e-policy', 'undeclared', 'task', 'task', 'playwright'])
})
