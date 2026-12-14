import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git } from './helpers/vibe-fixture.mjs'
import { vibeBrief, verificationTiers } from '../src/vibe-brief.mjs'
import { renderBrief } from '../src/spec-context.mjs'

// ARCH with verification decisions but no task/batch/CI tier lines: a task-done condition, two
// before-push command lists, prose that keeps the full suite for push, and decisions that must
// stay out (not a check, open, rejected).
const UNDECLARED = `# ARCH Architecture
> r1 | Architecture

## decisions
- ARCH-1 [o] stack: web client and server API in one repository
- ARCH-2 [o] task done: acceptance plus relevant lint, formatter and build/type checks must pass; record the selected commands in the task result
- ARCH-3 [o] before push, web: \`fake web test\`, \`fake web lint\`, \`fake web build\`
- ARCH-4 [o] before push, server: \`fake fmt --check\`, \`fake vet\`, \`fake build\`, \`fake test ./...\`
- ARCH-5 [o] the full suite and the production build run once before push, not per task
  - a task runs the affected tests only
- ARCH-6 [o] rebase onto the target branch before push
- ARCH-7 [?] browser end-to-end checks before push or only in CI
- ARCH-8 [x] every task runs the full suite
- ARCH-9 [o] release flow: work lands on the target branch through review
  - the whole test suite and the build pass before merge

## chg
- r1 261101 initial
`
const GATES = ['- ARCH-3 [o] before push, web:', '- ARCH-4 [o] before push, server:', '- ARCH-5 [o] the full suite', '  - a task runs the affected tests only', '- ARCH-9 [o] release flow:', '  - the whole test suite and the build pass before merge']

test('undeclared tiers: the task condition carries every final-gate decision whole, and says what it left out', () => {
  const tiers = verificationTiers(UNDECLARED)
  assert.equal(tiers.declared, false); assert.equal(tiers.partial, false)
  assert.ok(tiers.guidance.some((line) => line.startsWith('- ARCH-2 [o] task done')))
  for (const gate of GATES) assert.ok(tiers.guidance.some((line) => line.startsWith(gate)), gate)
  // a gate block is prose: its backticked commands are not tier commands
  assert.deepEqual([tiers.task, tiers.batch, tiers.ci], [[], [], []])
  assert.ok(!tiers.guidance.some((line) => /ARCH-[168]\b/.test(line)))
  assert.deepEqual(tiers.excluded, [{ id: 'ARCH-7', reason: 'open' }, { id: 'ARCH-8', reason: 'rejected' }])
})

test('declared tiers keep the keyword scan: a before-push block outside it is not added', async (t) => {
  const { arch } = await fixture(t, 1)
  const tiers = verificationTiers(arch.replace('\n## chg', '- ARCH-3 [o] before push, web: `fake web build`\n\n## chg'))
  assert.equal(tiers.declared, true)
  assert.deepEqual([tiers.task, tiers.batch, tiers.ci], [['node --version'], ['node --version'], []])
  assert.deepEqual(tiers.guidance, ['- ARCH-2 [o] Verification runs in three tiers.', '  - UI changes additionally run only affected Chromium specs.', '  - CI, after push: GitHub Actions.'])
  assert.deepEqual(tiers.excluded, [])
})

async function undeclaredProject(t, cfg) {
  const { root } = await fixture(t, 1)
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), UNDECLARED)
  await writeFile(path.join(root, 'spec/ssot/WEB.md'), '# WEB web client\n> r1 | pages\n\n## decisions\n- WEB-1 [o] the home page lists recent items\n\n## chg\n- r1 261101 initial\n')
  await writeFile(path.join(root, 'spec/tasks/T001.example.md'), '# T001 Example\n> st:todo | ssot:WEB-1 | base:WEB@1 | dep:- | touches:src/\n\n## goal\nList items.\n\n## acceptance\n- [ ] Works with a regression test.\n\n## impl notes\n- -\n\n## result\n')
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { lint: 'fake lint', 'format:check': 'fake format', test: 'fake test' } }))
  const state = path.join(root, 'spec/STATE.md')
  if (cfg) await writeFile(state, (await readFile(state, 'utf8')).replace(/^- always: .*$/m, cfg))
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', 'undeclared')
  return root
}

test('unit brief with narrowed global rules: gates ride in the guidance, inferred tiers and left-out decisions are named', async (t) => {
  const root = await undeclaredProject(t, '- always: ARCH-1 ARCH-2')
  const brief = await vibeBrief({ targetRoot: root, task: 'T001' })
  assert.deepEqual(brief.decisions.map((entry) => entry.id), ['WEB-1', 'ARCH-1', 'ARCH-2'])
  assert.deepEqual(brief.verify.inferred, ['task', 'batch'])
  const text = renderBrief(brief)
  const verify = text.slice(text.indexOf('\n## verify'))
  assert.match(verify, /\n- declared: no — task, batch inferred from package\.json scripts\n- task: `npm run lint` `npm run format:check`\n- batch: `npm run test`\n/)
  // the task condition is shown once (in decisions), each gate line once (in guidance)
  assert.equal(text.split('- ARCH-2 [o] task done').length, 2)
  for (const gate of GATES) assert.ok(verify.includes(`- guidance: ${gate.trim().replace(/^- /, '')}`), gate)
  assert.ok(!text.includes('rebase onto'))
  assert.match(verify, /\n- not in guidance: ARCH-7\(open\) ARCH-8\(rejected\)\n/)
  const summary = await vibeBrief({ targetRoot: root, task: 'T001', summary: true })
  assert.deepEqual([summary.verify.declared, summary.verify.inferred, summary.verify.excluded.map((entry) => entry.id)], [false, ['task', 'batch'], ['ARCH-7', 'ARCH-8']])
})

test('unit brief with the whole ARCH as global rules repeats no gate line in the guidance', async (t) => {
  const root = await undeclaredProject(t)
  const text = renderBrief(await vibeBrief({ targetRoot: root, task: 'T001' }))
  for (const gate of ['- ARCH-3 [o] before push, web:', '- ARCH-5 [o] the full suite']) assert.equal(text.split(gate).length, 2, gate)
  assert.ok(!text.includes('- guidance: ARCH-'))
  assert.match(text, /\n- declared: no — task, batch inferred from package\.json scripts\n/)
})

// The product stage rides in every task brief, and a declared check that is E2E is named with what
// happens to it — the session never runs it, whatever the tier line above it says.
const staged = (arch, stage) => stage ? arch.replace('\n## chg', `- ARCH-3 [o] Product stage and support scope\n  - product-stage: ${stage}\n\n## chg`) : arch
async function stagedProject(t, stage, { batch = 'node --version', scripts } = {}) {
  const { root, arch } = await fixture(t, 1)
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), staged(arch, stage).replace('batch, before code push: `node --version`.', `batch, before code push: ${batch}.`))
  if (scripts) await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts }))
  await git(root, 'add', '-A'); await git(root, 'commit', '-q', '-m', `stage ${stage}`)
  return root
}
const verifyBlock = (brief) => { const text = renderBrief(brief); return text.slice(text.indexOf('\n## verify') + 1, text.indexOf('\n\nend ')) }

test('a task brief opens verify with the product stage and its E2E rule', async (t) => {
  const lines = { beta: '- stage: beta — no automated E2E before production; never start a browser test in this session',
    production: '- stage: production — automated E2E runs in CI only; never start a browser test in this session',
    undeclared: '- stage: undeclared — treated as before production: no automated E2E; never start a browser test in this session. The owner declares the stage in the ARCH product-support decision (/gusta update)' }
  for (const [stage, line] of Object.entries(lines)) {
    const root = await stagedProject(t, stage === 'undeclared' ? null : stage)
    const brief = await vibeBrief({ targetRoot: root, task: 'T001' })
    assert.deepEqual([brief.verify.stage, brief.verify.e2e], [stage, undefined])
    assert.deepEqual(verifyBlock(brief).split('\n').slice(0, 3), ['## verify', `- diff-base: ${brief.diffBase}`, line], stage)
    assert.ok(!verifyBlock(brief).includes('- e2e'), 'no E2E declared, no E2E line')
    const summary = await vibeBrief({ targetRoot: root, task: 'T001', summary: true })
    assert.deepEqual([summary.verify.stage, 'e2e' in summary.verify], [stage, false])
    // The stage is read from the same commit as the rest of a --ref brief.
    assert.equal((await vibeBrief({ targetRoot: root, task: 'T001', ref: 'HEAD' })).verify.stage, stage)
  }
})

test('a declared check that is E2E is listed in the brief with what the policy does, in markdown and --json', async (t) => {
  const root = await stagedProject(t, 'beta', { batch: '`node --version`, `npm run e2e`, `npm run check`', scripts: { unit: 'node --version', e2e: 'playwright test', check: 'npm run unit && npm run e2e' } })
  const brief = await vibeBrief({ targetRoot: root, task: 'T001' })
  assert.deepEqual(brief.verify.e2e.map(({ level, action, tier, command, runner, pure, split }) => [level, action, tier, command, runner, pure, split ?? false]),
    [['warning', 'skip', 'batch', 'npm run e2e', 'playwright', true, false], ['warning', 'run', 'batch', 'npm run check', 'playwright', false, true]])
  const block = verifyBlock(brief)
  assert.ok(block.includes('\n- batch: `node --version` `npm run e2e` `npm run check`\n'), block)
  assert.ok(block.includes('\n- e2e: batch `npm run e2e` — do not run it in this session; the final gate skips it\n- e2e: batch `npm run check` — do not run it in this session; mixes E2E with other work, so the final gate runs it whole'), block)
  const summary = await vibeBrief({ targetRoot: root, task: 'T001', summary: true })
  assert.deepEqual(summary.verify.e2e, brief.verify.e2e)
  // At production the final gate runs it: said as a hint, and still not this session's to run.
  const production = await vibeBrief({ targetRoot: await stagedProject(t, 'production', { batch: '`npx playwright test`' }), task: 'T001' })
  assert.deepEqual(production.verify.e2e.map(({ level, action }) => [level, action]), [['hint', 'run']])
  assert.ok(verifyBlock(production).includes('- e2e: batch `npx playwright test` — do not run it in this session; the final gate runs it; it belongs to the CI tier'))
})

test('undeclared tiers: the inferred batch gate is never one that runs E2E when another script can stand in, and the guidance keeps E2E out of local tiers', async (t) => {
  const root = await undeclaredProject(t)
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { lint: 'fake lint', test: 'fake test', verify: 'fake test && playwright test' } }))
  const brief = await vibeBrief({ targetRoot: root, task: 'T001' })
  assert.deepEqual([brief.verify.batch, brief.verify.inferred, brief.verify.e2e], [['npm run test'], ['task', 'batch'], undefined])
  assert.ok(brief.verify.guidance.includes('`npm run verify` was not inferred as the batch gate: it runs E2E, and the local final gate has none.'))
  const rule = brief.verify.guidance.find((line) => line.startsWith('No explicit tiers:'))
  assert.match(rule, /batch = the full deterministic suite and the build once on the fixed candidate before a target-branch code push or final completion, with no E2E; CI = once per code push, and the only place automated E2E runs \(product stage production only\)/)
  assert.ok(!/integration and e2e/.test(rule))
  // With no other candidate the guess stands, and the policy says what happens to it.
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { verify: 'fake test && playwright test' } }))
  const only = await vibeBrief({ targetRoot: root, task: 'T001' })
  assert.deepEqual([only.verify.batch, only.verify.e2e.map(({ action, inferred, split }) => [action, inferred, split])], [['npm run verify'], [['run', true, true]]])
})

test('a commit brief infers commands and resolves scripts exclusively from its own package.json', async (t) => {
  const root = await undeclaredProject(t)
  const committed = await vibeBrief({ targetRoot: root, task: 'T001', ref: 'HEAD' })
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ packageManager: 'pnpm@9', scripts: { verify: 'playwright test' } }))
  const local = await vibeBrief({ targetRoot: root, task: 'T001' })
  assert.deepEqual(local.verify.batch, ['pnpm run verify'])
  assert.equal(local.verify.e2e[0].action, 'skip')
  assert.deepEqual((await vibeBrief({ targetRoot: root, task: 'T001', ref: 'HEAD' })).verify, committed.verify)
})
