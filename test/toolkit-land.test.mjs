import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fixture, git, execute } from './helpers/vibe-fixture.mjs'
import { KIT, SECRET, ANSWERS, injected } from './helpers/toolkit-fixture.mjs'
import { toolkitAdd, toolkitStatus } from '../src/toolkit.mjs'
import { vibeLoop } from '../src/vibe-loop.mjs'
import { vibeTask } from '../src/vibe-task.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { secretForms } from '../src/toolkit-secrets.mjs'

// The gate's own executor for agent acceptance: it observes every check handed to it.
const RUNNER = `import { readFileSync, writeFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(process.env.GUSTA_AGENT_CHECKS, 'utf8'))
writeFileSync(process.env.GUSTA_AGENT_RESULTS, JSON.stringify({ checks: input.checks.map((entry) => ({ id: entry.id, status: 'pass', observed: 'read: ' + entry.expected, evidence: [process.env.GUSTA_AGENT_EVIDENCE + '/' + entry.id + '.txt'] })) }))
`
// A project that lands on the remote's main, which is also its planning branch, and pushes — with the
// sample kit installed and its intake answered once.
async function project(t) {
  const value = await fixture(t, 0), { root, temporary } = value, remote = path.join(temporary, 'origin.git')
  await writeFile(path.join(root, 'spec/SETTINGS.md'), '# SETTINGS\n- land: main\n- land-via: merge\n- push: true\n- plan: main\n- coord: session-ledger\n')
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), '# ARCH Architecture\n> r1 | Architecture\n\n## decisions\n- ARCH-1 [o] Verification.\n  - task: `node --version`.\n  - batch: `node --version`.\n  - CI: workflow.\n  - agent-runner: `node tools/agent-runner.mjs`.\n\n## chg\n- r1 261101 initial\n')
  await mkdir(path.join(root, 'tools')); await writeFile(path.join(root, 'tools/agent-runner.mjs'), RUNNER)
  await git(root, 'add', '-A'); await git(root, 'commit', '-qm', 'project verification')
  await execute('git', ['init', '--bare', '-q', '-b', 'main', remote]); await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', '-u', 'origin', 'main')
  process.env.GUSTA_SECRETS_HOME = path.join(temporary, 'config-home')
  const added = await toolkitAdd({ path: KIT, targetRoot: root, answersValue: ANSWERS, secret: [`SAMPLE_KIT_API_KEY=${SECRET}`] }, injected(temporary))
  return { ...value, remote, added, kit: Object.fromEntries(added.tasks.map((task) => [task.key, task.id])) }
}
const base = { preflight: async () => ({ ok: true, checks: [] }), catalog: async () => null, ci: async (options) => ({ ok: true, outcome: 'success', commit: options.commit, ms: 1 }) }
const events = async (result) => (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
const taskFile = async (root, id) => path.join(root, 'spec/tasks', (await readdir(path.join(root, 'spec/tasks'))).find((name) => name.startsWith(`${id}.`)))

test('a kit added with its intake answered is run to its last task by one unattended loop and lands on the remote main — the gate runs its agent check and an outside job is waited for', async (t) => {
  const { root, remote, temporary, added, kit } = await project(t), artifact = path.join(temporary, 'job.done')
  // The install itself went to the planning branch: the tasks are on the remote main before any session starts.
  assert.equal(added.planPush.ok, true); assert.ok(!added.nextAction); assert.equal(added.next, '/gusta start')
  assert.match(await git(remote, 'ls-tree', '-r', '--name-only', 'main', 'spec/'), /spec\/kits\/sample-kit\/INTAKE\.md[\s\S]*spec\/tasks\/T001\.sample-kit-prepare\.md[\s\S]*T003\.sample-kit-tune\.md/)

  const units = []
  let polls = 0
  // A unit does what an implementing session does for its kit task: it reads the fixed intake answer and the
  // secret from its environment, never asks anyone, and closes the task.
  const implement = async (options, job, extra = {}) => {
    const id = job.brief.taskId, source = options.targetRoot
    await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'start' })
    const label = (await readFile(path.join(source, 'spec/kits/sample-kit/INTAKE.md'), 'utf8')).match(/^- label: (.*)$/m)[1]
    await mkdir(path.join(source, 'out'), { recursive: true })
    await writeFile(path.join(source, 'out/report.txt'), `${await readFile(path.join(source, 'out/report.txt'), 'utf8').catch(() => '')}${label} ${id} key:${options.env?.SAMPLE_KIT_API_KEY === SECRET ? 'in-env' : 'absent'}\n`)
    const file = await taskFile(source, id)
    await writeFile(file, (await readFile(file, 'utf8')).replaceAll('- [ ]', '- [v]').replace(/## result\n*$/, '## result\n- outcome: report line written\n- at: -\n- verified: node --version\n- limits: -\n'))
    await vibeTask({ targetRoot: source, tag: options.tag, task: id, step: 'done' })
    await git(source, 'add', '.'); await git(source, 'commit', '-qm', `${id} done`)
    return { exitCode: 0, result: { kind: 'task', id, outcome: 'completed', pushed: false, next: '', ...extra } }
  }
  const result = await vibeLoop({ targetRoot: root, tag: 'kitrun01', provider: 'codex', maxUnits: 6, waitPollMs: 1, integrationPollMs: 1 }, { ...base,
    execute: async (options, job) => {
      const id = job.brief.taskId
      units.push(`${id}${job.recovery ? ` (${job.recovery.reason})` : ''}`)
      // prepare leaves a check only the finished candidate can show: it goes to the gate's runner, not to a person.
      if (id === kit.prepare) return implement(options, job, { agentChecks: [{ id: 'report-reads', scenario: 'Open the report', steps: ['Read out/report.txt of the candidate'], expected: 'Three labelled lines', status: 'not-run', reason: 'Needs the finished candidate', owner: 'runner' }] })
      // build starts a long job outside the session and names the command that says it is over.
      if (id === kit.build && !job.recovery) {
        await vibeTask({ targetRoot: options.targetRoot, tag: options.tag, task: id, step: 'start' })
        await writeFile(path.join(options.targetRoot, 'launch.txt'), 'job launched\n'); await git(options.targetRoot, 'add', '.'); await git(options.targetRoot, 'commit', '-qm', `${id} launch the job`)
        return { exitCode: 0, result: { kind: 'task', id, outcome: 'blocked', pushed: false, next: '', blocker: { dependency: 'the long build job', resume: 'collect its output and close the task', until: `test -f ${artifact}` } } }
      }
      return implement(options, job)
    },
    // The job ends while the host waits; no session runs meanwhile.
    sleep: async () => { if (++polls === 3) await writeFile(artifact, 'done\n') } })

  // One run, no person: every kit task in listed order, the waited one resumed once.
  assert.deepEqual(units, [kit.prepare, kit.build, `${kit.build} (interrupted)`, kit.tune])
  assert.equal(result.integration?.ok, true, JSON.stringify({ reason: result.reason, error: result.error, integration: result.integration }))
  // Nothing is left to run and nothing waits for the owner.
  assert.equal(result.reason, 'no-work')
  const log = await events(result)
  assert.equal(log.filter((entry) => entry.type === 'needs-judgment' || entry.type === 'integration-attention').length, 0)
  assert.deepEqual(log.filter((entry) => ['external-wait', 'wait-over'].includes(entry.type)).map((entry) => [entry.type, entry.task]), [['external-wait', kit.build], ['wait-over', kit.build]])
  assert.equal((await vibeInbox({ targetRoot: root, step: 'list' })).inbox.length, 0)
  // The gate's runner observed the deferred check on the candidate that landed.
  assert.deepEqual(result.integration.gate.agentChecks.map(({ id, status, owner }) => [id, status, owner]), [['report-reads', 'pass', 'runner']])

  // The remote main holds the finished work: outputs, every kit task archived as done, the install record.
  const landed = (await git(remote, 'rev-parse', 'main')).trim()
  assert.equal(landed, result.integration.landed)
  const files = await git(remote, 'ls-tree', '-r', '--name-only', 'main')
  for (const id of Object.values(kit)) assert.match(files, new RegExp(`spec/tasks/done/${id}\\.sample-kit-`))
  assert.doesNotMatch(files, /spec\/tasks\/T\d+\./)
  assert.equal(await git(remote, 'show', 'main:out/report.txt'), `weekly digest ${kit.prepare} key:in-env\nweekly digest ${kit.build} key:in-env\nweekly digest ${kit.tune} key:in-env`)
  // The value went nowhere: no ref of the remote carries it in any form.
  const published = await git(remote, 'log', '--all', '-p', '--text', '--format=%H %B')
  assert.ok(!secretForms(SECRET).some((form) => published.includes(form)))
  // The planning checkout sees the same after a pull: every task done, the output present.
  await git(root, 'pull', '-q', '--ff-only', 'origin', 'main')
  const status = await toolkitStatus({ targetRoot: root }, injected(temporary))
  assert.deepEqual(status.kits[0].tasks.map((task) => task.st.replace(/\d{6}/, 'DATE')), ['done@DATE', 'done@DATE', 'done@DATE'])
  assert.deepEqual(status.kits[0].outputs.map((output) => output.present), [true])
})
