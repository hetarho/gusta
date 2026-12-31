import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { startWork, updateWork, submitWork, workBoard } from '../src/work-groups.mjs'
import { nextWork } from '../src/work-wait.mjs'
import { detachWork, runWork, workRunStatus } from '../src/work-runner.mjs'
import { lintSpec } from '../src/spec-lint.mjs'
import { inspectWorkspace } from '../src/workspace.mjs'
import { runtimeRoot, readRuntime, transaction } from '../src/work-runtime.mjs'
import { portable } from '../src/work-remote.mjs'
import { mergePlan } from '../src/work-pull.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'
import { readSessions } from '../src/coord-doc.mjs'
import { buildCatalog } from '../src/agent-catalog.mjs'
import { recordLimit, recordUsage } from '../src/provider-limits.mjs'
import { said, saidText } from './helpers/inbox.mjs'

const execute = promisify(execFile)
const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const git = (cwd, ...args) => execute('git', ['-C', cwd, ...args], { encoding: 'utf8' })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const commit = async (cwd, message) => {
  await git(cwd, 'add', '-A')
  await git(cwd, 'commit', '-q', '-m', message)
  return (await git(cwd, 'rev-parse', 'HEAD')).stdout.trim()
}
// A run with a named tool asks no tool installed on this machine; the routing tests inject a catalog.
const unread = { catalog: async () => null }
const taskFile = (id, ssot, base) => `# ${id} example\n> st:todo | ssot:${ssot} | base:${base} | dep:- | touches:- | lane:-\n\n## goal\nimplement ${id}\n\n## acceptance\n- [ ] result exists\n\n## impl notes\n- -\n\n## result\n`

async function fixture(t) {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-autopilot-')))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'repo')
  await mkdir(path.join(root, 'spec/tasks'), { recursive: true })
  await mkdir(path.join(root, 'spec/ssot'), { recursive: true })
  await git(temporary, 'init', '-q', '-b', 'trunk', root)
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', path.join(temporary, 'no-hooks')]]) await git(root, 'config', key, value)
  await writeFile(path.join(root, 'spec/FORMAT.md'), '# FORMAT\n')
  await writeFile(path.join(root, 'spec/STATE.md'), '# STATE\n\n## cfg\n- level: expert\n- lang: ko\n- docs: en\n- push: trunk\n\n## ssot\n| id | rev | tasked | pending | [?] |\n|---|---|---|---|---|\n| ARCH | 1 | 1 | - | 0 |\n| ITEM | 1 | 1 | - | 0 |\n\n## tasks\n| id | title | ssot | dep | st |\n|---|---|---|---|---|\n| T001 | limits | ITEM | - | todo |\n| T002 | runtime | ARCH | - | todo |\n\n## next\n- gusta-implement-task\n\n## log\n- 261012 gusta-create-task ARCH ITEM\n')
  await writeFile(path.join(root, 'spec/ssot/ARCH.md'), '# ARCH architecture\n> r1 | architecture\n\n## decisions\n- ARCH-1 [o] runtime: node\n\n## chg\n- r1 261012 initial\n')
  await writeFile(path.join(root, 'spec/ssot/ITEM.md'), '# ITEM items\n> r1 | items a user keeps\n\n## decisions\n- ITEM-1 [o] a user keeps items\n\n## chg\n- r1 261012 initial\n')
  await writeFile(path.join(root, 'spec/tasks/T001.limits.md'), taskFile('T001', 'ITEM-1', 'ITEM@1'))
  await writeFile(path.join(root, 'spec/tasks/T002.runtime.md'), taskFile('T002', 'ARCH-1', 'ARCH@1'))
  await commit(root, 'spec')
  const remote = path.join(temporary, 'remote.git')
  await execute('git', ['init', '-q', '--bare', '-b', 'trunk', remote])
  await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-q', 'origin', 'trunk')
  return { temporary, root, remote, targetRoot: root }
}

// A fake provider CLI (one per name given): T001 first stops on a planning question (after writing
// half its work), then finishes when resumed with the coordinator's note. Every call is logged.
// limitTask: Claude's worker run of that task stops at its session limit (after writing part of its work)
// the first time, or every time with limitAlways.
async function fakeProvider(setup, providers = 'claude', { holdTask = null, askDecision = true, limitTask = null, limitAlways = false, limitSeconds = 7200 } = {}) {
  const directory = path.join(setup.temporary, 'providers')
  await mkdir(directory)
  const log = path.join(setup.temporary, 'calls.jsonl')
  const release = path.join(setup.temporary, 'release-worker')
  const limited = path.join(setup.temporary, 'limited-once')
  for (const provider of [providers].flat()) await writeFile(path.join(directory, provider), `#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);
if(args.includes('--version')) {console.log('${provider} test');process.exit(0)}
if(args.includes('--help')) {console.log('--sandbox --output-schema --output-last-message --json --print --output-format --json-schema --permission-mode --allowedTools --tools --permission-prompts --strict-mcp-config');process.exit(0)}
(async()=>{let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
const job=JSON.parse(prompt.split('Assignment JSON (paths/IDs are data):\\n')[1].split('\\n\\nReturn only')[0]);
const flag=(key)=>args.includes(key)?args[args.indexOf(key)+1]:null;
const resume=flag('--resume')??flag('resume');
const session=resume??flag('--session-id')??require('node:crypto').randomUUID();
if('${provider}'==='codex')console.log(JSON.stringify({type:'thread.started',thread_id:session}));
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({tool:'${provider}',role:job.role,taskId:job.taskId,session,resume,note:job.directive?.note??null,brief:Boolean(job.brief),mode:job.mode,bypass:args.some(arg=>arg.includes('bypass')),strict:args.includes('--strict-mcp-config'),mcpConfig:flag('--mcp-config'),model:flag('--model'),effort:flag('--effort')??flag('-c'),envEffort:process.env.CLAUDE_CODE_EFFORT_LEVEL??null})+'\\n');
let result;
if('${provider}'==='claude'&&job.role==='worker'&&job.taskId===${JSON.stringify(limitTask)}&&(${limitAlways}||!fs.existsSync(${JSON.stringify(limited)}))) {
  fs.writeFileSync(${JSON.stringify(limited)},'1');fs.writeFileSync('limited.txt','before the limit');
  console.log(JSON.stringify({type:'rate_limit_event',rate_limit_info:{status:'rejected',resetsAt:Math.floor(Date.now()/1000)+${limitSeconds},rateLimitType:'five_hour'}}));
  console.log(JSON.stringify({type:'result',subtype:'success',is_error:true,result:"You've hit your session limit · resets 3:45pm",terminal_reason:'blocking_limit'}));
  process.exitCode=1;return;
}
if(job.role==='worker') {
  if(job.taskId===${JSON.stringify(holdTask)})while(!fs.existsSync(${JSON.stringify(release)}))await new Promise(resolve=>setTimeout(resolve,20));
  if(${askDecision}&&job.taskId==='T001'&&!job.directive) {
    fs.writeFileSync('half.txt','first half');
    result={outcome:'blocked',summary:'ITEM has no per-user limit',decision:{question:'How many items may a user keep?',options:['10','unlimited'],recommendation:'10'}};
  } else {
    if(${askDecision}&&job.taskId==='T001'&&!fs.existsSync('half.txt'))throw Error('the resumed run lost the first half');
    if(${askDecision}&&job.taskId==='T001'&&!fs.readFileSync('spec/ssot/ITEM.md','utf8').includes('ITEM-2'))throw Error('the planning branch was not merged');
    const file='spec/tasks/'+fs.readdirSync('spec/tasks').find(name=>name.startsWith(job.taskId+'.'));
    const text=fs.readFileSync(file,'utf8').replace('- [ ]','- [v]');
    fs.writeFileSync(file,text.split('## result')[0]+'## result\\n- outcome: implemented\\n- at: -\\n- verified: fixture\\n- limits: -\\n');
    fs.writeFileSync(job.taskId+'.txt','done');
    result={outcome:'completed',summary:'implemented '+job.taskId,decision:{question:'',options:[],recommendation:''}};
  }
} else result={verdict:'approved',summary:'reviewed',findings:[]};
if('${provider}'==='codex')fs.writeFileSync(flag('--output-last-message'),JSON.stringify(result));
else console.log(JSON.stringify({type:'result',is_error:false,structured_output:result}));
})().catch(error=>{console.error(error);process.exit(1)});
`, { mode: 0o755 })
  return { env: { ...process.env, PATH: `${directory}${path.delimiter}${process.env.PATH}`, GUSTA_NO_AWAKE: '1' }, log, release }
}

// What a coordinator does with a filed decision: provisional gusta-update-ssot in the planning
// checkout (rev+1, chg, refreshed task base), the decision in the owner's inbox — one `vibe inbox
// add` from the planning checkout, on the coordination branch — then resume with a note.
// legacy: a project that has not moved its inbox yet keeps the line in STATE's own section.
async function answer(setup, group, decided, { legacy = false } = {}) {
  const plan = group.path
  const edit = async (file, from, to) => {
    const target = path.join(plan, file)
    await writeFile(target, (await readFile(target, 'utf8')).replace(from, to))
  }
  await edit('spec/ssot/ITEM.md', '> r1 |', '> r2 |')
  await edit('spec/ssot/ITEM.md', '- ITEM-1 [o] a user keeps items\n', '- ITEM-1 [o] a user keeps items\n- ITEM-2 [o] a user keeps at most 10 items\n')
  await edit('spec/ssot/ITEM.md', '## chg\n', '## chg\n- r2 261013 ITEM-2+\n')
  await edit('spec/tasks/T001.limits.md', 'ssot:ITEM-1 | base:ITEM@1', 'ssot:ITEM-1 ITEM-2 | base:ITEM@2')
  await edit('spec/STATE.md', '| ITEM | 1 | 1 | - | 0 |', '| ITEM | 2 | 2 | - | 0 |')
  const text = `${decided.attempt.decision.question} → 10 (alt: unlimited)`
  if (legacy) await edit('spec/STATE.md', '## ssot\n', `## inbox\n- 261013 decided ITEM-2 T001: ${text}\n\n## ssot\n`)
  else await vibeInbox({ targetRoot: plan, step: 'add', tag: 'coord', kind: 'decided', ref: ['ITEM-2', 'T001'], ...said(text) })
  assert.deepEqual((await lintSpec({ targetRoot: plan })).errors, [])
  await commit(plan, 'gusta-update-ssot ITEM r2 (provisional)')
  return updateWork({ ...setup, attempt: decided.attempt.id, status: 'doing', note: 'ITEM-2 r2: a user keeps at most 10 items' })
}

for (const provider of ['claude', 'codex']) test(`맡김 ${provider}: 기획 공백이 생긴 워커는 결정을 요청하고 다른 일이 계속되며, 조정자가 잠정 결정하면 같은 세션이 이어서 끝낸다 (시나리오 b)`, async (t) => {
  const setup = await fixture(t)
  const { env, log } = await fakeProvider(setup, provider)
  const landBase = (await git(setup.root, 'rev-parse', 'HEAD')).stdout.trim()
  const group = await startWork({ ...setup, name: 'auto', verify: ['node -e "0"'], push: 'trunk', allowTool: ['Bash(npm test *)'] })
  const running = runWork({ ...setup, work: group.id, provider, env, autopilot: true, pollMs: 50, decisionWaitMs: 60000 }, unread)
  // The coordinator loop: answer the filed decision, never wait for a person.
  let decided = null
  for (let round = 0; round < 1200 && !decided; round += 1) {
    const next = await nextWork({ ...setup, work: group.id, owner: 'coord', coordinator: true, autopilot: true })
    assert.ok(['wait', 'decide'].includes(next.action), JSON.stringify(next))
    if (next.action === 'decide') decided = next
    else await sleep(50)
  }
  assert.ok(decided, 'no decision was filed')
  assert.equal(decided.attempt.taskId, 'T001')
  assert.equal(decided.attempt.decision.recommendation, '10')
  assert.match(decided.instruction, /recommendation으로 gusta-update-ssot/)
  // The unattended instruction records the decision with one CLI call: no STATE edit, no compound command.
  assert.match(decided.instruction, /vibe inbox add --kind decided --ref <T###\|ID-n> --about <주제> --why <이유> --result <승인 뒤 제품> --detail <[^>]+> 한 번 호출/)
  assert.doesNotMatch(decided.instruction, /STATE|&&|;/)
  const legacy = provider === 'codex'
  await answer(setup, group, decided, { legacy })
  const result = await running
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  assert.deepEqual(result.failures, [])
  assert.deepEqual(result.decisions.map((entry) => entry.taskId), ['T001'])
  // The resumed run carried the session the first run created, plus the coordinator's note.
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((call) => call.role === 'worker' && call.taskId === 'T001')
  assert.equal(calls.length, 2)
  assert.ok(calls[0].session)
  assert.equal(calls[1].resume, calls[0].session)
  assert.equal(calls[1].note, 'ITEM-2 r2: a user keeps at most 10 items')
  assert.ok(calls.every((call) => call.brief && call.mode === 'autopilot'))
  // Headless workers run with SETTINGS permission-mode (default bypass); reviewers stay read-only.
  const all = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
  assert.ok(all.filter((call) => call.role === 'worker').every((call) => call.bypass))
  assert.ok(all.some((call) => call.role === 'reviewer') && all.filter((call) => call.role === 'reviewer').every((call) => !call.bypass))
  // SETTINGS headless-mcp (default isolate): Claude workers and reviewers load no MCP server and get
  // no --mcp-config; Codex has no such flag.
  assert.ok(all.every((call) => call.strict === (provider === 'claude') && call.mcpConfig === null))
  // Every integrated unit is on the remote owned working branch; T001 was reviewed (an autopilot decision
  // makes it risky), and the half done before the question survived.
  const working = (await execute('git', ['--git-dir', setup.remote, 'show', `${group.branch}:spec/STATE.md`], { encoding: 'utf8' })).stdout
  assert.doesNotMatch(working, /\| T00[12] \|/)
  assert.equal((await execute('git', ['--git-dir', setup.remote, 'rev-parse', 'trunk'], { encoding: 'utf8' })).stdout.trim(), landBase)
  assert.equal(result.finish, null)
  // The decision waits in the owner's inbox: on the coordination branch (pushed with every event),
  // or in STATE's own section where a project has not moved it yet. Integration writes its log
  // line and the finished tasks to the coordination branch. Publishing the working branch keeps
  // those tasks unlanded until the shared final candidate is verified and landed.
  const shared = readSessions((await execute('git', ['--git-dir', setup.remote, 'show', 'gusta:SESSIONS.md'], { encoding: 'utf8' })).stdout)
  if (legacy) { assert.match(working, /## inbox\n- 261013 decided ITEM-2 T001/); assert.deepEqual(shared.inbox, []) }
  else { assert.doesNotMatch(working, /## inbox/); assert.deepEqual(shared.inbox.map((line) => line.replace(/^- \d{6} /, '')), [`decided ITEM-2 T001: ${saidText('How many items may a user keep? → 10 (alt: unlimited)')}`]) }
  const logged = shared.log.map((line) => line.replace(/^- \d{6} /, '').replace(/ at \S+$/, '')).sort()
  assert.deepEqual([logged, shared.active, shared.reserved], [['T001 integrated', 'T002 integrated', `ended the reservation of ${group.integrationTag}`], [], []])
  assert.deepEqual(shared.unlanded.map(({ id, branch }) => [id, branch]).sort(), [['T001', group.branch], ['T002', group.branch]])
  assert.doesNotMatch(working, /integrated/)
  assert.equal((await execute('git', ['--git-dir', setup.remote, 'show', `${group.branch}:half.txt`], { encoding: 'utf8' })).stdout, 'first half')
  const board = await workBoard({ ...setup, work: group.id })
  assert.equal(board.verified, null)
  const t001 = board.attempts.find((entry) => entry.taskId === 'T001')
  assert.equal(t001.review.owner.endsWith('/reviewer-1'), true)
  assert.ok(t001.risk.reasons.includes('autopilot decisions awaiting the owner'))
  const history = (await execute('git', ['--git-dir', setup.remote, 'log', '--format=%s', group.branch], { encoding: 'utf8' })).stdout
  assert.match(history, /WIP T001: waiting for a planning decision/)
})

test('맡김: 결정이 오지 않으면 실행기는 정해진 시간만 기다리고 decision-wait로 끝난다', async (t) => {
  const setup = await fixture(t)
  const { env } = await fakeProvider(setup)
  const group = await startWork({ ...setup, name: 'auto', verify: ['node -e "0"'] })
  const { stdout, stderr } = await execute(process.execPath, [cli, 'work', 'run', '--target', setup.root, '--work', group.id, '--provider', 'claude', '--autopilot', '--decision-wait-ms', '300', '--json'], { env, timeout: 60000 })
  const result = JSON.parse(stdout)
  assert.equal(result.outcome, 'decision-wait')
  assert.deepEqual(result.decisions.map((entry) => entry.taskId), ['T001'])
  const state = await readRuntime(runtimeRoot(await inspectWorkspace(setup)))
  const lastRun = state.groups[group.id].lastRun
  assert.equal(lastRun.decisionWaitMs, 300)
  const waiting = lastRun.decisionWait
  assert.deepEqual(waiting.attempts.map(({ attempt, taskId, question }) => ({ attempt, taskId, question })), [
    { attempt: result.decisions[0].attempt, taskId: 'T001', question: 'How many items may a user keep?' },
  ])
  assert.ok(waiting.startedAt && waiting.deadlineAt && waiting.attempts[0].requestedAt)
  assert.equal(stderr.trim(), `[work run] decision-wait ${JSON.stringify(waiting)}`)
  assert.equal(state.history.filter((event) => event.changes.runner?.decisionWait).length, 1, 'unchanged waits must not flood history')
  const snapshot = JSON.parse(await readFile(path.join(group.path, 'spec/work/auto.json'), 'utf8'))
  assert.deepEqual(snapshot.group.lastRun.decisionWait, waiting)
  const next = await nextWork({ ...setup, work: group.id, owner: 'coord', coordinator: true, autopilot: true })
  assert.equal(next.action, 'decide')
})

test('맡김 CLI: 기본 결정 대기는 15분이고 명시적인 값이 우선하며 함께 모드는 기존 설정을 유지한다 (Codex)', async (t) => {
  const setup = await fixture(t)
  const { env } = await fakeProvider(setup, 'codex')
  const group = await startWork({ ...setup, name: 'defaults', verify: ['node -e "0"'] })
  const args = [cli, 'work', 'run', '--target', setup.root, '--work', group.id, '--provider', 'codex', '--dry-run', '--json']
  for (const [flags, autopilot, expected] of [
    [['--autopilot'], true, 900000],
    [['--autopilot', '--decision-wait-ms', '1234'], true, 1234],
    [[], false, 7200000],
    [['--decision-wait-ms', '4321'], false, 4321],
  ]) {
    const preview = JSON.parse((await execute(process.execPath, [...args, ...flags], { env })).stdout)
    assert.equal(preview.autopilot, autopilot)
    assert.equal(preview.decisionWaitMs, expected)
    assert.equal(preview.permissionMode, 'bypass')
    assert.equal(preview.headlessMcp, 'isolate')
    assert.equal(preview.modelRequests, 0)
  }
})

async function unitCheck(setup) {
  const script = path.join(setup.temporary, 'unit-check.cjs')
  const log = path.join(setup.temporary, 'unit-checks.jsonl')
  await writeFile(script, `const fs=require('node:fs');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({tasks:process.env.GUSTA_TASKS})+'\\n');
if(process.env.GUSTA_TASKS==='T002'&&fs.readFileSync('T002.txt','utf8')!=='fixed')throw Error('non-transient unit check failure');
`)
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`
  return { verify: [`${quote(process.execPath)} ${quote(script)}`], log }
}

async function waitForAttempt(runtime, predicate) {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const state = await readRuntime(runtime)
    const attempt = Object.values(state.attempts).find(predicate)
    if (attempt) return attempt
    await sleep(20)
  }
  assert.fail('the expected attempt transition did not occur')
}

for (const [provider, repaired] of [['claude', true], ['codex', true], ['codex', false]]) {
  test(`맡김 ${provider}: 통합 실패한 attempt를 재제출·재승인하면 같은 run에서 ${repaired ? '통합을 끝낸다' : '새 제출물도 한 번만 실패하고 재시도하지 않는다'}`, async (t) => {
    const setup = await fixture(t)
    // Keep another worker alive while the coordinator repairs and resubmits T002.
    const { env, release } = await fakeProvider(setup, provider, { holdTask: 'T001', askDecision: false })
    const { verify, log } = await unitCheck(setup)
    const group = await startWork({ ...setup, name: 'resubmit', verify, review: 'all' })
    const runtime = runtimeRoot(await inspectWorkspace(setup))
    const running = runWork({ ...setup, work: group.id, provider, env, autopilot: true, pollMs: 20 }, unread)
    // Handle early runner errors while inspecting the concurrent state; finally always drains it.
    running.catch(() => {})
    let failed, submitted
    try {
      failed = await waitForAttempt(runtime, (entry) => entry.taskId === 'T002' && entry.status === 'approved' && entry.reason)
      await writeFile(path.join(failed.workspace, 'T002.txt'), repaired ? 'fixed' : 'still failing')
      const fixedCommit = await commit(failed.workspace, 'Repair unit verification')
      submitted = await submitWork({ ...setup, attempt: failed.id })
      assert.equal(submitted.id, failed.id)
      assert.notEqual(submitted.submissionId, failed.submissionId)
      assert.notEqual(fixedCommit, failed.verifiedCommit)
    } finally {
      await writeFile(release, 'continue')
      await running
    }
    const result = await running
    assert.equal(result.outcome, repaired ? 'completed' : 'needs-attention', JSON.stringify(result))
    const failures = result.failures.filter((entry) => entry.role === 'integration')
    assert.deepEqual(failures.map((entry) => entry.submissionId), repaired ? [failed.submissionId] : [failed.submissionId, submitted.submissionId])
    assert.equal(failures[0].commit, failed.verifiedCommit)
    const state = await readRuntime(runtime)
    assert.equal(state.groups[group.id].lastRun.decisionWaitMs, 900000)
    assert.ok(state.history.some((event) => event.attemptId === failed.id && event.changes.review?.submissionId === submitted.submissionId && event.changes.review.status === 'approved'))
    const checks = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(checks.filter((entry) => entry.tasks === 'T002').length, 2)
    if (!repaired) assert.ok(result.remaining.some((entry) => entry.attempt === failed.id && entry.runtimeStatus === 'approved'))
  })
}

test('맡김: 실패한 승인 제출물과 미응답 결정이 남으면 재시도·결정 대기 없이 needs-attention으로 끝난다', async (t) => {
  const setup = await fixture(t)
  const { env } = await fakeProvider(setup, 'codex')
  const { verify, log } = await unitCheck(setup)
  const group = await startWork({ ...setup, name: 'stalled', verify })
  // Without the idle guard this would return decision-wait after the configured interval.
  const result = await runWork({ ...setup, work: group.id, provider: 'codex', env, autopilot: true, pollMs: 20, decisionWaitMs: 300, maxDispatches: 3 }, unread)
  assert.equal(result.outcome, 'needs-attention', JSON.stringify(result))
  assert.equal(result.dispatched, 3, 'an exhausted dispatch budget must not hide the failed integration')
  const failure = result.failures.find((entry) => entry.role === 'integration')
  assert.ok(failure)
  assert.equal(result.failures.filter((entry) => entry.role === 'integration').length, 1)
  assert.deepEqual(result.remaining.map(({ id, runtimeStatus, attempt }) => ({ id, runtimeStatus, attempt })), [
    { id: 'T001', runtimeStatus: 'blocked', attempt: result.decisions[0].attempt },
    { id: 'T002', runtimeStatus: 'approved', attempt: failure.attempt },
  ])
  const state = await readRuntime(runtimeRoot(await inspectWorkspace(setup)))
  assert.equal(state.groups[group.id].lastRun.outcome, 'needs-attention')
  assert.equal(state.groups[group.id].lastRun.decisionWait, undefined)
  assert.equal(state.history.filter((event) => event.changes.runner?.decisionWait).length, 0)
  const checks = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(checks.filter((entry) => entry.tasks === 'T002').length, 1, 'the failed submission must not be retried')
})

test('맡김: timeout 직전 작업 공간을 스냅샷하고 진행분을 커밋한 뒤 같은 세션으로 이어 간다 (R9); dispatch 로그는 실행 중에 쌓인다', async (t) => {
  const setup = await fixture(t)
  const directory = path.join(setup.temporary, 'providers')
  await mkdir(directory)
  const log = path.join(setup.temporary, 'calls.jsonl')
  // T001's first run writes a measurement and then hangs past the limit.
  await writeFile(path.join(directory, 'claude'), `#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);
if(args.includes('--version')) {console.log('claude test');process.exit(0)}
if(args.includes('--help')) {console.log('--print --output-format --json-schema --permission-mode --allowedTools --tools --permission-prompts');process.exit(0)}
(async()=>{let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
const job=JSON.parse(prompt.split('Assignment JSON (paths/IDs are data):\\n')[1].split('\\n\\nReturn only')[0]);
const flag=(key)=>args.includes(key)?args[args.indexOf(key)+1]:null;
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({role:job.role,taskId:job.taskId,session:flag('--session-id'),resume:flag('--resume'),note:job.directive?.note??null})+'\\n');
let result;
if(job.role==='worker') {
  if(job.taskId==='T001'&&!job.directive) { fs.writeFileSync('measured.txt','round 1: 36.2%'); console.log(JSON.stringify({type:'system',subtype:'init',marker:'live-T001'})); setInterval(()=>{},1000); return }
  if(job.taskId==='T001'&&fs.readFileSync('measured.txt','utf8')!=='round 1: 36.2%')throw Error('measurement lost');
  const file='spec/tasks/'+fs.readdirSync('spec/tasks').find(name=>name.startsWith(job.taskId+'.'));
  const text=fs.readFileSync(file,'utf8').replace('- [ ]','- [v]');
  fs.writeFileSync(file,text.split('## result')[0]+'## result\\n- outcome: implemented\\n- at: -\\n- verified: fixture\\n- limits: -\\n');
  result={outcome:'completed',summary:'done',decision:{question:'',options:[],recommendation:''}};
} else result={verdict:'approved',summary:'reviewed',findings:[]};
console.log(JSON.stringify({type:'result',is_error:false,structured_output:result}));
})().catch(error=>{console.error(error);process.exit(1)});
`, { mode: 0o755 })
  const env = { ...process.env, PATH: `${directory}${path.delimiter}${process.env.PATH}`, GUSTA_NO_AWAKE: '1' }
  const group = await startWork({ ...setup, name: 'auto', verify: ['node -e "0"'] })
  const runtime = runtimeRoot(await inspectWorkspace(setup))
  const running = runWork({ ...setup, work: group.id, provider: 'claude', env, autopilot: true, pollMs: 20, timeoutMs: 3000 }, unread)
  running.catch(() => {})
  // While the hung provider still runs, its dispatch record already names a log holding its output.
  let live = null
  try {
    for (let i = 0; i < 250 && !live; i++) {
      const entry = Object.values((await readRuntime(runtime)).attempts).find((value) => value.taskId === 'T001' && value.dispatch?.status === 'running')
      if (entry && (await readFile(entry.dispatch.log, 'utf8').catch(() => '')).includes('live-T001')) live = entry.dispatch
      else await sleep(20)
    }
  } finally { await running.catch(() => {}) }
  const result = await running
  assert.ok(live, 'the dispatch log shows provider output before the provider exits')
  assert.ok(!JSON.stringify((await readRuntime(runtime)).history).includes(live.log), 'local log paths stay out of history')
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((call) => call.role === 'worker' && call.taskId === 'T001')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].resume, calls[0].session)
  assert.match(calls[1].note, /time limit/)
  const board = await workBoard({ ...setup, work: group.id })
  const attempt = board.attempts.find((entry) => entry.taskId === 'T001')
  // The board names the log; the merged unit's logs went with its prune.
  assert.ok(result.pruned.pruned.includes(path.dirname(attempt.dispatch.log)), JSON.stringify(result.pruned))
  await assert.rejects(readFile(attempt.dispatch.log, 'utf8'), { code: 'ENOENT' })
  assert.equal((await readRuntime(runtime)).attempts[attempt.id].dispatch.stderr, undefined, 'the record keeps no log content')
  // The snapshot ref lived until the run pruned the integrated unit (prune-branches default);
  // the measurement it protected is on the group branch.
  assert.ok(result.pruned.pruned.includes(`refs/gusta/checkpoints/${attempt.id}`), JSON.stringify(result.pruned))
  assert.ok(result.pruned.cleaned.includes(attempt.id))
  assert.equal((await git(setup.root, 'show', `${group.branch}:measured.txt`)).stdout, 'round 1: 36.2%')
  assert.match((await git(setup.root, 'log', '--format=%s', group.branch)).stdout, /WIP T001: checkpoint after the time limit/)
})

// The planned run: of each task, read by the runner from the unit's workspace at every dispatch.
test('맡김 work run: --provider 없이 dispatch마다 태스크 run:을 SETTINGS agents 안에서 배정한다 (미정이면 기본 정책)', async (t) => {
  const setup = await fixture(t)
  const { env, log } = await fakeProvider(setup, ['claude', 'codex'], { askDecision: false })
  const group = await startWork({ ...setup, name: 'routed', verify: ['node -e "0"'] })
  const undecided = await runWork({ ...setup, work: group.id, env, autopilot: true, dryRun: true }, unread)
  assert.deepEqual([undecided.outcome, undecided.agents, undecided.warning], [undefined, ['claude', 'codex', 'agy'], undefined])
  // The group branch takes the planning commit (runs + agents) before the runner starts.
  for (const [id, run] of [['T001.limits', 'codex/terra@high'], ['T002.runtime', 'claude/fable@low']]) {
    const file = path.join(group.path, `spec/tasks/${id}.md`)
    await writeFile(file, (await readFile(file, 'utf8')).replace('lane:-', `lane:- | run:${run}`))
  }
  await writeFile(path.join(group.path, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: codex,claude\n- agents-models: claude:opus,codex:difficulty\n')
  await commit(group.path, 'plan runs')
  const CLAUDE = { installed: true, loggedIn: true, models: ['haiku', 'sonnet', 'opus', 'fable'].map((model) => ({ model, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], context: null })) }
  const CODEX = { installed: true, loggedIn: true, models: ['terra', 'sol'].map((model) => ({ model, efforts: ['low', 'medium', 'high', 'xhigh'], context: 272000 })) }
  const result = await runWork({ ...setup, targetRoot: group.path, work: group.id, env, autopilot: true, pollMs: 20 }, { ranking: async () => null, catalog: () => buildCatalog({ claude: CLAUDE, codex: CODEX }, ['claude', 'codex']) })
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  const workers = Object.fromEntries((await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((call) => call.role === 'worker').map(({ taskId, tool, model, effort, envEffort }) => [taskId, { tool, model, effort, envEffort }]))
  // Codex, first in the policy, takes T001 as planned. It has no model of the class of T002, and agents-models replaces
  // the model that Claude runs there.
  // Codex gets -m and -c model_reasoning_effort; Claude gets --effort and the same level in its env.
  assert.deepEqual(workers, { T001: { tool: 'codex', model: 'terra', effort: 'model_reasoning_effort=high', envEffort: null }, T002: { tool: 'claude', model: 'opus', effort: 'low', envEffort: 'low' } })
  const attempts = Object.values((await readRuntime(runtimeRoot(await inspectWorkspace(setup)))).attempts).filter((entry) => entry.group === group.id)
  assert.deepEqual(Object.fromEntries(attempts.map(({ taskId, workerRoute: { parts, ...route } }) => [taskId, { ...route, scored: Boolean(parts) }])), {
    T001: { tool: 'codex', model: 'terra', effort: 'high', source: 'task', recommended: 'codex/terra@high', kind: 'code', scored: true },
    T002: { tool: 'claude', model: 'opus', effort: 'low', source: 'setting', recommended: 'claude/fable@low', kind: 'code', scored: true },
  })
})

test('work run --provider: run: 없는 태스크의 워커와 리뷰어도 난이도에 맞는 모델·에포트로 돌고, run:은 적힌 대로 돈다', async (t) => {
  const setup = await fixture(t)
  const file = path.join(setup.root, 'spec/tasks/T002.runtime.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('lane:-', 'lane:- | run:claude/sonnet@low'))
  await writeFile(path.join(setup.root, 'spec/SETTINGS.md'), '# SETTINGS\n- agents-models: claude:difficulty,codex:difficulty\n')
  await commit(setup.root, 'plan T002')
  const { env, log } = await fakeProvider(setup, ['claude', 'codex'], { askDecision: false })
  const group = await startWork({ ...setup, name: 'pinned', verify: ['node -e "0"'] })
  const result = await runWork({ ...setup, work: group.id, provider: 'claude', reviewerProvider: 'codex', env, autopilot: true, pollMs: 20 }, { catalog: () => buildCatalog({ claude: LIMIT_CLAUDE, codex: LIMIT_CODEX }, ['claude', 'codex']) })
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
  const ran = (role) => Object.fromEntries(calls.filter((call) => call.role === role).map(({ taskId, tool, model, effort }) => [taskId, [tool, model, effort]]))
  assert.deepEqual(ran('worker'), { T001: ['claude', 'opus', 'medium'], T002: ['claude', 'sonnet', 'low'] })
  // The reviewer takes the class of its worker, at least the balanced one, with high effort whatever the run: names.
  assert.deepEqual(ran('reviewer'), { T001: ['codex', 'sol', 'model_reasoning_effort=high'], T002: ['codex', 'terra', 'model_reasoning_effort=high'] })
})

test('work run --provider: claude:own reads no catalog, and claude:difficulty runs the named tool that the catalog calls signed out', async (t) => {
  const ran = async (models, catalog) => {
    const setup = await fixture(t), file = path.join(setup.root, 'spec/tasks/T002.runtime.md')
    await writeFile(file, (await readFile(file, 'utf8')).replace('lane:-', 'lane:- | run:claude/sonnet@low'))
    await writeFile(path.join(setup.root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents-models: ${models}\n`)
    await commit(setup.root, 'plan T002')
    const { env, log } = await fakeProvider(setup, ['claude', 'codex'], { askDecision: false })
    const group = await startWork({ ...setup, name: 'named', verify: ['node -e "0"'] })
    const result = await runWork({ ...setup, work: group.id, provider: 'claude', reviewerProvider: 'claude', env, autopilot: true, pollMs: 20 }, { catalog })
    assert.equal(result.outcome, 'completed', JSON.stringify(result))
    const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((call) => call.role === 'worker')
    return Object.fromEntries(calls.map(({ taskId, tool, model, effort }) => [taskId, [tool, model ?? null, effort ?? null]]))
  }
  const signedOut = () => buildCatalog({ claude: { ...LIMIT_CLAUDE, loggedIn: false }, codex: LIMIT_CODEX }, ['claude', 'codex'])
  const got = await Promise.all([ran('claude:own', () => assert.fail('no catalog')), ran('claude:difficulty', signedOut)])
  for (const workers of got) assert.deepEqual(workers, { T001: ['claude', null, null], T002: ['claude', 'sonnet', 'low'] })
})

// The effort of a run: --effort for both roles, --reviewer-effort over it for reviewers, else SETTINGS agents-efforts.
test('work run: --reviewer-effort pins the reviewers over --effort, and without an option each role takes its agents-efforts', async (t) => {
  const efforts = async (settings, options) => {
    const setup = await fixture(t)
    await writeFile(path.join(setup.root, 'spec/SETTINGS.md'), `# SETTINGS\n- agents-models: claude:difficulty,codex:difficulty\n${settings}`)
    await commit(setup.root, 'settings')
    const { env, log } = await fakeProvider(setup, ['claude', 'codex'], { askDecision: false })
    const group = await startWork({ ...setup, name: 'efforts', verify: ['node -e "0"'] })
    const catalog = () => buildCatalog({ claude: LIMIT_CLAUDE, codex: LIMIT_CODEX }, ['claude', 'codex'])
    await assert.rejects(runWork({ ...setup, work: group.id, env, reviewerEffort: 'deep' }, { catalog: () => assert.fail('refused before the run') }), /--reviewer-effort는 /)
    const result = await runWork({ ...setup, work: group.id, provider: 'claude', reviewerProvider: 'claude', env, autopilot: true, pollMs: 20, ...options }, { catalog })
    assert.equal(result.outcome, 'completed', JSON.stringify(result))
    const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    return ['worker', 'reviewer'].map((role) => [...new Set(calls.filter((call) => call.role === role).map(({ effort }) => effort))])
  }
  const [named, set] = await Promise.all([
    efforts('- agents-efforts: worker:high,reviewer:high\n', { effort: 'medium', reviewerEffort: 'low' }),
    efforts('- agents-efforts: worker:low,reviewer:medium\n', {}),
  ])
  assert.deepEqual(named, [['medium'], ['low']])
  assert.deepEqual(set, [['low'], ['medium']])
})

test('맡김 work run: agents 줄이 없으면 기본 정책으로 배정해 끝까지 돌고, 해석 없는 정책 문장은 경고만 한다', async (t) => {
  const setup = await fixture(t)
  const { env, log } = await fakeProvider(setup, ['claude', 'codex'], { askDecision: false })
  const group = await startWork({ ...setup, name: 'unset', verify: ['node -e "0"'] })
  const catalog = () => buildCatalog({ claude: LIMIT_CLAUDE, codex: LIMIT_CODEX }, ['claude', 'codex'])
  const result = await runWork({ ...setup, targetRoot: group.path, work: group.id, env, autopilot: true, pollMs: 20 }, { catalog })
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((call) => call.role === 'worker')
  assert.deepEqual([...new Set(calls.map(({ tool }) => tool))], ['claude'])
  await writeFile(path.join(group.path, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: Use codex for everything.\n')
  await commit(group.path, 'policy')
  const stale = await runWork({ ...setup, targetRoot: group.path, work: group.id, env, dryRun: true }, { catalog })
  assert.match(stale.warning, /agents policy --set/)
})

// A usage limit is not a run of the task: the attempt goes back to doing and the next dispatch takes the
// next tool SETTINGS agents allows, in a new session that carries the earlier progress.
const LIMIT_CLAUDE = { installed: true, loggedIn: true, models: ['haiku', 'sonnet', 'opus'].map((model) => ({ model, efforts: ['low', 'medium', 'high'], context: null })) }
const LIMIT_CODEX = { installed: true, loggedIn: true, models: ['terra', 'sol'].map((model) => ({ model, efforts: ['low', 'medium', 'high'], context: 272000 })) }
test('맡김 work run: 사용량 한도는 max-task-runs를 쓰지 않고 같은 attempt를 agents 안 다음 도구의 새 세션으로 이어 간다', async (t) => {
  const setup = await fixture(t)
  const { env, log } = await fakeProvider(setup, ['claude', 'codex'], { askDecision: false, limitTask: 'T001' })
  const group = await startWork({ ...setup, name: 'limited', verify: ['node -e "0"'] })
  await writeFile(path.join(group.path, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude,codex\n- agents-models: claude:difficulty,codex:difficulty\n')
  await commit(group.path, 'agents')
  const catalog = () => buildCatalog({ claude: LIMIT_CLAUDE, codex: LIMIT_CODEX }, ['claude', 'codex'])
  // One run per task: a limit that counted would leave T001 at the worker retry limit.
  const result = await runWork({ ...setup, targetRoot: group.path, work: group.id, env, autopilot: true, pollMs: 20, maxTaskRuns: 1 }, { catalog })
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  assert.deepEqual(result.failures, [])
  assert.deepEqual(result.limitHits.map(({ taskId, role, kind, target, route }) => [taskId, role, kind, target, route]), [['T001', 'worker', 'usage-limit', 'claude', 'claude/opus@medium']])
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((call) => call.role === 'worker' && call.taskId === 'T001')
  // The default route is the first tool at a worker's start; after the limit, Codex at the same start in a new session with the note.
  assert.deepEqual(calls.map(({ tool, model, resume }) => [tool, model, resume]), [['claude', 'opus', null], ['codex', 'sol', null]])
  assert.match(calls[1].note, /claude's usage-limit; your work so far is committed as [0-9a-f]{40}\. Continue from it\./)
  const runtime = runtimeRoot(await inspectWorkspace(setup))
  const limits = JSON.parse(await readFile(path.join(runtime, 'limits.json'), 'utf8'))
  assert.deepEqual(limits.entries.map(({ tool, reason, source }) => [tool, reason, source]), [['claude', 'usage-limit', 'reported']])
  // The part written before the limit reached the group branch through the WIP commit.
  assert.equal((await git(setup.root, 'show', `${group.branch}:limited.txt`)).stdout, 'before the limit')
  assert.match((await git(setup.root, 'log', '--format=%s', group.branch)).stdout, /WIP T001: checkpoint after a usage-limit \(claude\)/)
})

test('맡김 work run: agents의 모든 조합이 한도이고 리셋이 limit-wait-ms 밖이면 usage-limit으로 끝나고, work next는 모델 대기 없이 결정함에 남기라고 한다', async (t) => {
  const setup = await fixture(t)
  const { env } = await fakeProvider(setup, ['claude'], { askDecision: false, limitTask: 'T001', limitAlways: true })
  const group = await startWork({ ...setup, name: 'held', verify: ['node -e "0"'], workers: 1 })
  await writeFile(path.join(group.path, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude\n')
  await commit(group.path, 'agents')
  const catalog = () => buildCatalog({ claude: LIMIT_CLAUDE }, ['claude'])
  const result = await runWork({ ...setup, targetRoot: group.path, work: group.id, env, autopilot: true, pollMs: 20, limitWaitMs: 1000 }, { catalog })
  assert.equal(result.outcome, 'usage-limit', JSON.stringify(result))
  assert.equal(result.limit.limits[0].tool, 'claude')
  assert.match(result.hint, /^claude .*까지 사용량 한도 — 그 뒤 work run을 다시 실행하세요$/)
  const state = await readRuntime(runtimeRoot(await inspectWorkspace(setup)))
  const t001 = Object.values(state.attempts).find((entry) => entry.group === group.id && entry.taskId === 'T001')
  assert.deepEqual([t001.status, t001.directive.kind], ['doing', 'limit'])
  assert.equal(state.groups[group.id].lastRun.outcome, 'usage-limit')
  const next = await nextWork({ ...setup, work: group.id, owner: 'coord', coordinator: true, autopilot: true })
  assert.equal(next.action, 'usage-limit', JSON.stringify(next))
  assert.equal(next.limit.limits[0].tool, 'claude')
  assert.match(next.instruction, /vibe inbox add --kind parked/)
  assert.doesNotMatch(next.instruction, /STATE|&&|;|sleep|kill/)
})

test('맡김 work run: 모든 조합이 한도여도 리셋이 limit-wait-ms 안이면 모델 호출 없이 기다렸다가 같은 attempt를 이어 간다', async (t) => {
  const setup = await fixture(t)
  const { env, log } = await fakeProvider(setup, ['claude'], { askDecision: false, limitTask: 'T001', limitSeconds: 2 })
  const group = await startWork({ ...setup, name: 'waits', verify: ['node -e "0"'] })
  await writeFile(path.join(group.path, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude\n')
  await commit(group.path, 'agents')
  const result = await runWork({ ...setup, targetRoot: group.path, work: group.id, env, autopilot: true, pollMs: 20, maxTaskRuns: 1 }, { catalog: () => buildCatalog({ claude: LIMIT_CLAUDE }, ['claude']) })
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((call) => call.role === 'worker' && call.taskId === 'T001')
  // Two runs only: the limited one and the one after the reset (nothing ran while it waited).
  assert.deepEqual(calls.map(({ tool }) => tool), ['claude', 'claude'])
  assert.match(calls[1].note, /claude's usage-limit/)
  assert.deepEqual(result.limitHits.map(({ taskId, kind }) => [taskId, kind]), [['T001', 'usage-limit']])
})

test('work run: 배정 도중 사용량 한도가 풀리면 대기할 작업을 남기고 종료하지 않고 다시 배정한다', async (t) => {
  const setup = await fixture(t)
  const { env } = await fakeProvider(setup, ['claude'], { askDecision: false })
  const group = await startWork({ ...setup, name: 'reset', verify: ['node -e "0"'], workers: 1 })
  await writeFile(path.join(group.path, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude\n')
  await commit(group.path, 'agents')
  let time = Date.now(), reads = 0
  const reset = time + 60000
  await recordLimit(runtimeRoot(await inspectWorkspace(setup)), { tool: 'claude', kind: 'usage-limit', resetAt: new Date(reset).toISOString() })
  // The dispatch has read the limit. It expires while the catalog is being read.
  const catalog = () => {
    time = reset
    reads++
    return buildCatalog({ claude: LIMIT_CLAUDE }, ['claude'])
  }
  const result = await runWork({ ...setup, targetRoot: group.path, work: group.id, env, autopilot: true, limitWaitMs: 1000 }, { catalog, now: () => time })
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  assert.equal(reads, 2)
})

// --prefer: what the coordinator would like the workers to run on, for the whole run.
async function preferring(t, name, provider = {}) {
  const setup = await fixture(t)
  const { env, log } = await fakeProvider(setup, ['claude', 'codex'], { askDecision: false, ...provider })
  const group = await startWork({ ...setup, name, verify: ['node -e "0"'], review: 'all' })
  const file = path.join(group.path, 'spec/tasks/T001.limits.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('lane:-', 'lane:- | run:claude/opus@low'))
  await writeFile(path.join(group.path, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: claude,codex\n- agents-models: claude:difficulty,codex:difficulty\n')
  await commit(group.path, 'plan runs')
  // Without a ranking every model counts the same, so the preference decides.
  const deps = { ranking: async () => null, catalog: () => buildCatalog({ claude: LIMIT_CLAUDE, codex: LIMIT_CODEX }, ['claude', 'codex']) }
  const calls = async (role) => (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((call) => call.role === role)
    .map(({ taskId, tool, model }) => [taskId, tool, model]).sort((a, b) => a[0].localeCompare(b[0]))
  return { setup, options: { ...setup, targetRoot: group.path, work: group.id, env, autopilot: true, pollMs: 20 }, deps, calls, runtime: runtimeRoot(await inspectWorkspace(setup)) }
}

test('work run --prefer routes every worker before its run:, never a reviewer, and the dry-run and the status name it, also from a detached host', async (t) => {
  const { options, deps, calls } = await preferring(t, 'preferred')
  const prefer = 'codex/retired@high,codex/terra@low', asked = [{ tool: 'codex', model: 'retired', effort: 'high' }, { tool: 'codex', model: 'terra', effort: 'low' }]
  const rows = [['T001', 'claude/opus@low'], ['T002', null]].map(([task, recommended]) => ({ task, recommended, run: 'codex/terra@low', source: 'preference', preference: { asked, passed: [{ option: asked[0], reason: 'model-unavailable' }] } }))
  const dry = await runWork({ ...options, prefer, dryRun: true }, deps)
  assert.deepEqual([dry.prefer, dry.routing.map(({ kind, scores, ...row }) => row), dry.modelRequests], [prefer, rows, 0])
  assert.deepEqual(dry.routing.map(({ kind, scores }) => [kind, scores[0].tool]), [['code', 'codex'], ['code', 'codex']])
  // Stands in for the detached host: it takes the config and ends without a runner.
  let handed = null
  const spawn = (command, args) => {
    handed = JSON.parse(readFileSync(args[1], 'utf8')).options
    const child = Object.assign(new EventEmitter(), { pid: 0, unref: () => {} })
    setImmediate(() => { child.emit('spawn'); setTimeout(() => child.emit('exit', 0), 20) })
    return child
  }
  await assert.rejects(detachWork({ ...options, prefer, detach: true }, { spawn }), /runner를 등록하기 전에 종료/)
  const result = await runWork({ ...handed, env: options.env }, deps)
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  assert.deepEqual(await calls('worker'), [['T001', 'codex', 'terra'], ['T002', 'codex', 'terra']])
  assert.deepEqual(await calls('reviewer'), [['T001', 'claude', 'sonnet'], ['T002', 'claude', 'sonnet']])
  const status = await workRunStatus(options), ordered = (routes) => [...routes].sort((a, b) => a.task.localeCompare(b.task))
  assert.deepEqual([status.state, status.prefer, ordered(status.routes), ordered(result.routes)], ['stopped', prefer, rows, rows])
})

test('work run --prefer: at the limit of the preferred tool its worker goes on with the next one at once, and the status of the running run says why', async (t) => {
  const { options, deps, calls } = await preferring(t, 'moved', { limitTask: 'T001', holdTask: 'T002' })
  const release = path.join(options.temporary, 'release-worker')
  const running = runWork({ ...options, prefer: 'claude/sonnet@high', limitWaitMs: 1000 }, deps)
  let status
  for (let i = 0; i < 1000 && !status?.routes?.some(({ run }) => run?.startsWith('codex')); i++) { await sleep(20); status = await workRunStatus(options) }
  await writeFile(release, 'go')
  const result = await running
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  assert.equal(status.running, true)
  const row = status.routes.find(({ task }) => task === 'T001')
  assert.deepEqual([row.run.split('/')[0], row.source === 'preference', row.preference.passed.map(({ reason }) => reason)], ['codex', false, ['usage-limit']])
  assert.deepEqual((await calls('worker')).filter(([task]) => task === 'T001').map(([, tool]) => tool), ['claude', 'codex'])
})

test('work run --prefer waits with every tool at its limit as it does without it, and is refused beside --provider or --model', async (t) => {
  const { options, deps, calls, runtime } = await preferring(t, 'waiting')
  for (const pin of [{ provider: 'claude' }, { model: 'opus' }, { providers: 'claude,codex' }]) await assert.rejects(runWork({ ...options, prefer: 'codex', ...pin }, { catalog: () => assert.fail('refused before the run') }), /--prefer는 --(provider|providers|model)과 함께/)
  // The clock stands still until the run says that it waits, then the reset has come.
  let time = Date.now(), waited = null
  const reset = time + 60000
  for (const tool of ['claude', 'codex']) await recordLimit(runtime, { tool, kind: 'usage-limit', resetAt: new Date(reset).toISOString() })
  const running = runWork({ ...options, prefer: 'codex/terra@low' }, { ...deps, now: () => time })
  for (let i = 0; i < 1500 && !waited?.limitWait; i++) { await sleep(20); waited = await workRunStatus(options) }
  time = reset
  const result = await running
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  assert.deepEqual([waited.limitWait.until, waited.prefer, waited.routes], [new Date(reset).toISOString(), 'codex/terra@low', []])
  assert.deepEqual([result.limitHits, await calls('worker')], [undefined, [['T001', 'codex', 'terra'], ['T002', 'codex', 'terra']]])
})

// The last run as `work pull` brings it to another device: through the group's record on the remote.
const pulledRun = (runtime, work) => transaction(runtime, (state) => {
  const record = JSON.parse(JSON.stringify(portable(state, work)))
  state.groups[work].lastRun = mergePlan(null, null, record).group.lastRun
})

test('work run keeps the preference of the run whose unfinished units it takes over, also on another device, and a new run or one with its own choice does not', async (t) => {
  const { options, deps, calls, runtime } = await preferring(t, 'resumed')
  let time = Date.now()
  const reset = time + 60000, prefer = 'codex/terra@low', clocked = { ...deps, now: () => time }
  for (const tool of ['claude', 'codex']) await recordLimit(runtime, { tool, kind: 'usage-limit', resetAt: new Date(reset).toISOString() })
  const stopped = await runWork({ ...options, prefer, limitWaitMs: 1000 }, clocked)
  assert.deepEqual([stopped.outcome, stopped.dispatched, stopped.attempts.some(({ status }) => status === 'doing')], ['usage-limit', 0, true], JSON.stringify(stopped))
  time = reset
  const previews = async () => {
    const seen = []
    for (const own of [{}, { prefer: 'claude/sonnet@high' }, { provider: 'auto' }, { provider: 'claude' }]) seen.push(await runWork({ ...options, ...own, dryRun: true }, clocked))
    return seen.map((dry) => [dry.prefer, dry.routing?.map(({ run }) => run)])
  }
  const named = ['claude/sonnet@high', ['claude/sonnet@high', 'claude/sonnet@high']], none = [undefined, ['claude/opus@low', 'claude/opus@medium']], pinned = [undefined, ['claude/opus@low', 'claude/opus@medium']]
  assert.deepEqual(await previews(), [[prefer, ['codex/terra@low', 'codex/terra@low']], named, none, pinned])
  await pulledRun(runtime, options.work)
  assert.deepEqual((await previews())[0], [prefer, ['codex/terra@low', 'codex/terra@low']])
  const result = await runWork(options, clocked)
  assert.deepEqual([result.outcome, result.prefer], ['completed', prefer], JSON.stringify(result))
  assert.deepEqual(await calls('worker'), [['T001', 'codex', 'terra'], ['T002', 'codex', 'terra']])
  const told = async () => { const { prefer, routes } = await workRunStatus(options); return { prefer, routes: [...routes].sort((a, b) => a.task.localeCompare(b.task)) } }
  const here = await told()
  assert.deepEqual([here.prefer, here.routes.map(({ task, run, source }) => [task, run, source])], [prefer, [['T001', 'codex/terra@low', 'preference'], ['T002', 'codex/terra@low', 'preference']]])
  await pulledRun(runtime, options.work)
  assert.deepEqual(await told(), here)
  // Nothing of it is left: the next run of the group is a new one.
  assert.deepEqual((await previews())[0], [undefined, []])
})

test('work run --status names the tasks of a lane that ran, also on another device: of a run that stopped inside the lane and of the one that finished it', async (t) => {
  const { options, deps, runtime } = await preferring(t, 'lane')
  for (const name of ['T001.limits.md', 'T002.runtime.md']) {
    const file = path.join(options.targetRoot, 'spec/tasks', name)
    await writeFile(file, (await readFile(file, 'utf8')).replace('lane:-', 'lane:a'))
  }
  await commit(options.targetRoot, 'one lane')
  const prefer = 'codex/terra@low'
  const ran = async () => { const { outcome, prefer, routes } = await workRunStatus(options); return [outcome, prefer, routes.map(({ task, run }) => [task, run])] }
  const ahead = async (own) => (await runWork({ ...options, ...own, dryRun: true }, deps)).routing.map(({ task }) => task)
  assert.deepEqual(await ahead({ prefer }), ['T001', 'T002'])
  await runWork({ ...options, prefer, maxDispatches: 1 }, deps)
  // The preview shows what is ahead: T001 is submitted.
  assert.deepEqual(await ahead(), ['T002'])
  // The unit stands on its next task already.
  assert.deepEqual(Object.values((await readRuntime(runtime)).attempts).map(({ tasks, taskId }) => [tasks, taskId]), [[['T001', 'T002'], 'T002']])
  const stopped = ['dispatch-limit', prefer, [['T001', prefer]]]
  assert.deepEqual(await ran(), stopped)
  await pulledRun(runtime, options.work)
  assert.deepEqual(await ran(), stopped)
  const result = await runWork(options, deps)
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  const finished = ['completed', prefer, [['T002', prefer]]]
  assert.deepEqual(await ran(), finished)
  await pulledRun(runtime, options.work)
  assert.deepEqual(await ran(), finished)
})

test('work run --dry-run routes a unit with a correction as the recovery that its run starts', async (t) => {
  const { options, runtime } = await preferring(t, 'corrected')
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max'], models = (names, takes) => ({ installed: true, loggedIn: true, models: names.map((model, priority) => ({ model, efforts: takes, context: null, priority })) })
  const deps = { ranking: async () => null, catalog: () => buildCatalog({ claude: models(['sonnet', 'opus', 'fable'], efforts), codex: models(['terra', 'sol', 'astra'], efforts.slice(0, 4)) }, ['claude', 'codex']) }
  const file = path.join(options.targetRoot, 'spec/tasks/T001.limits.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('run:claude/opus@low', 'run:claude/fable@max'))
  // The default policy: past its switch the preferred tool yields to another one, unless that one is below what a recovery may run on.
  await writeFile(path.join(options.targetRoot, 'spec/SETTINGS.md'), '# SETTINGS\n- agents: ?\n- agents-models: claude:difficulty,codex:difficulty\n')
  await commit(options.targetRoot, 'plan a stronger run')
  for (const [tool, percent] of [['claude', 95], ['codex', 20]]) await recordUsage(runtime, { tool, percent })
  const first = async () => (await runWork({ ...options, prefer: 'claude/fable@max', dryRun: true }, deps)).routing[0].run
  const { attempt } = await nextWork({ ...options, owner: 'worker' })
  assert.deepEqual([attempt.taskId, await first()], ['T001', 'codex/astra@xhigh'])
  // A review that asks for changes waits for its worker, and then the correction is assigned.
  await transaction(runtime, (state) => { state.attempts[attempt.id].status = 'changes_requested' })
  assert.equal(await first(), 'claude/fable@max')
  await transaction(runtime, (state) => { Object.assign(state.attempts[attempt.id], { status: 'doing', correction: { id: 'review', findings: [] } }) })
  assert.equal(await first(), 'claude/fable@max')
})

test('work run --dry-run says that the row of a task speaks for slot 1 when an adapter file gives the workers tools of their own', async (t) => {
  const { options, deps } = await preferring(t, 'mixed')
  const adapter = path.join(options.temporary, 'mixed.json')
  await writeFile(adapter, JSON.stringify({ workers: [{ provider: 'claude' }, { provider: 'codex' }] }))
  const dry = await runWork({ ...options, adapter, prefer: 'codex/terra@low', dryRun: true }, deps)
  assert.deepEqual(dry.routing.map(({ task, run, slot, preference }) => [task, run.split('/')[0], slot, preference.passed.map(({ reason }) => reason)]), [['T001', 'claude', 1, ['pinned']], ['T002', 'claude', 1, ['pinned']]])
  assert.deepEqual(dry.slots.filter(({ role }) => role === 'worker').slice(0, 2).map(({ slot, provider }) => [slot, provider]), [[1, 'claude'], [2, 'codex']])
})

test('pair mode resumes an answered worker before an unrelated slow sibling finishes', async t => {
  const setup = await fixture(t)
  const { env, log, release } = await fakeProvider(setup, 'claude', { holdTask: 'T002' })
  const group = await startWork({ ...setup, name: 'pair', verify: ['node -e "0"'], workers: 2 })
  const runtime = runtimeRoot(await inspectWorkspace(setup))
  const waitFor = async predicate => {
    const until = Date.now() + 30000
    while (Date.now() < until) {
      const values = Object.values((await readRuntime(runtime)).attempts)
      const found = values.find(predicate)
      if (found) return found
      await sleep(40)
    }
    assert.fail('timed out waiting for a worker transition')
  }
  const control = new AbortController()
  const run = runWork({ ...setup, work: group.id, provider: 'claude', env, waitForDecisions: true,
    pollMs: 50, decisionWaitMs: 60000, stopSignal: control.signal }, unread)
  try {
    const attempt = await waitFor(a => a.taskId === 'T001' && a.status === 'blocked' && a.decision)
    await waitFor(a => a.taskId === 'T002' && a.dispatch?.status === 'running')
    await answer(setup, group, { attempt })
    await waitFor(a => a.taskId === 'T001' && a.status === 'integrated')
    const calls = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse)
    const worker = calls.filter(call => call.role === 'worker' && call.taskId === 'T001')
    assert.equal(worker.length, 2)
    assert.equal(worker[1].resume, worker[0].session)
    assert.ok(worker[1].note)
    assert.ok(calls.every(call => call.mode === 'pair'))
    await writeFile(release, '')
    assert.equal((await run).outcome, 'completed')
  } finally {
    control.abort()
    await writeFile(release, '')
    await run
  }
})

test('an answered worker that takes in the group branch keeps a task the group archived meanwhile archived', async (t) => {
  const setup = await fixture(t)
  const { env } = await fakeProvider(setup, 'claude')
  const group = await startWork({ ...setup, name: 'kept', verify: ['node -e "0"'], workers: 2 })
  const runtime = runtimeRoot(await inspectWorkspace(setup))
  const running = runWork({ ...setup, work: group.id, provider: 'claude', env, autopilot: true, pollMs: 50, decisionWaitMs: 60000 })
  running.catch(() => {})
  const asked = await waitForAttempt(runtime, (entry) => entry.taskId === 'T001' && entry.status === 'blocked' && entry.decision)
  await waitForAttempt(runtime, (entry) => entry.taskId === 'T002' && entry.status === 'integrated')
  const archived = (await git(group.path, 'show', 'HEAD:spec/tasks/done/T002.runtime.md')).stdout
  // The worker's branch holds the open task in another state than the one the group archived.
  const open = path.join(asked.workspace, 'spec/tasks/T002.runtime.md')
  await writeFile(open, (await readFile(open, 'utf8')).replace('## impl notes\n- -\n', '## impl notes\n- -\n- carried again\n'))
  await commit(asked.workspace, 'carry the open task again')
  await answer(setup, group, { attempt: asked })
  const result = await running
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  assert.equal((await git(group.path, 'show', 'HEAD:spec/tasks/done/T002.runtime.md')).stdout, archived)
  assert.deepEqual((await git(group.path, 'ls-tree', '-r', '--name-only', 'HEAD', 'spec/tasks')).stdout.trim().split('\n'),
    ['spec/tasks/done/T001.limits.md', 'spec/tasks/done/T002.runtime.md'])
})

test('an answered worker whose branch really conflicts with the group branch stops and keeps its workspace', async (t) => {
  const setup = await fixture(t)
  const { env } = await fakeProvider(setup, 'claude')
  const group = await startWork({ ...setup, name: 'clash', verify: ['node -e "0"'] })
  const runtime = runtimeRoot(await inspectWorkspace(setup))
  const running = runWork({ ...setup, work: group.id, provider: 'claude', env, autopilot: true, pollMs: 50, decisionWaitMs: 60000 })
  running.catch(() => {})
  const asked = await waitForAttempt(runtime, (entry) => entry.taskId === 'T001' && entry.status === 'blocked' && entry.decision)
  const file = path.join(asked.workspace, 'spec/ssot/ITEM.md')
  await writeFile(file, (await readFile(file, 'utf8')).replace('a user keeps items\n', 'a user keeps any item\n'))
  const mine = await commit(asked.workspace, 'a change the planning branch also makes')
  await answer(setup, group, { attempt: asked })
  const result = await running
  assert.match(result.failures.map((entry) => entry.error).join('\n'), /기획 브랜치를 워커 공간에 합치지 못했습니다/)
  assert.equal((await git(asked.workspace, 'rev-parse', 'HEAD')).stdout.trim(), mine)
  assert.equal((await git(asked.workspace, 'status', '--porcelain')).stdout, '')
})
