import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { vibeLoop } from './helpers/unit-policy.mjs'
import { fixture, git, execute } from './helpers/vibe-fixture.mjs'
import { ADAPTER_INPUT_LIMIT, COMMAND_ADAPTER_ENV, WRAPPED_ADAPTER, adapterInput } from '../src/adapter-input.mjs'
import { renderBrief } from '../src/spec-context.mjs'
import { vibeBrief } from '../src/vibe-brief.mjs'
import { agentPrompt } from '../src/agent-adapter.mjs'
import { vibeInbox } from '../src/vibe-inbox.mjs'

const adapterBin = fileURLToPath(new URL('../bin/gusta-agent-adapter.mjs', import.meta.url))
const cli = fileURLToPath(new URL('../bin/gusta.mjs', import.meta.url))
const passed = async () => ({ ok: true, checks: [] })

// The adapter as a host runs it: the job on stdin, the exit code and stderr back.
function runAdapter(input, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [adapterBin, '--provider', 'claude'], { stdio: ['pipe', 'ignore', 'pipe'], env })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', (code) => resolve({ code, stderr }))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}
// A JSON job exactly `length` characters long, its brief one character repeated.
const sized = (char, length) => `{"brief":"${char.repeat(length - '{"brief":""}'.length)}"}`

// A rule over the limit: by default ARCH-3, a global rule (every ARCH decision is one when cfg
// always is unset) that T001 does not cite; with cited, ARCH-1, which every task cites.
async function largeProject(t, { cited = false } = {}) {
  const made = await fixture(t)
  const rules = Array.from({ length: 11000 }, (_, index) => `  - rule ${index}: ${'x'.repeat(90)}`).join('\n')
  const arch = cited ? made.arch.replace('- ARCH-1 [o] runtime: node\n', `- ARCH-1 [o] runtime: node\n${rules}\n`)
    : made.arch.replace('\n## chg', `- ARCH-3 [o] logging conventions every module follows\n${rules}\n\n## chg`)
  await writeFile(path.join(made.root, 'spec/ssot/ARCH.md'), arch)
  await git(made.root, 'add', '-A'); await git(made.root, 'commit', '-q', '-m', 'large rule')
  return made
}
// A command adapter that records what it read, then finishes the task the way vibe task done would.
async function recordingAdapter(temporary) {
  const file = path.join(temporary, 'recording-provider.cjs'), config = path.join(temporary, 'adapter.json'), records = path.join(temporary, 'records.jsonl')
  await writeFile(file, `const fs=require('node:fs'),cp=require('node:child_process');let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{const job=JSON.parse(input);
    const id=job.brief.taskId;fs.appendFileSync(${JSON.stringify(records)},JSON.stringify({chars:input.length,task:id,paged:job.brief.paged??null,decisions:job.brief.decisions.map(d=>d.id)})+'\\n');
    let state=fs.readFileSync('spec/STATE.md','utf8');state=state.split('\\n').filter(line=>!line.startsWith('| '+id+' |')).join('\\n');fs.writeFileSync('spec/STATE.md',state);
    fs.writeFileSync('spec/tasks/done/'+id+'.example.md',fs.readFileSync('spec/tasks/'+id+'.example.md','utf8').replace('st:todo','st:done@261112').replaceAll('- [ ]','- [v]'));fs.rmSync('spec/tasks/'+id+'.example.md');
    cp.execFileSync('git',['add','spec']);cp.execFileSync('git',['commit','-q','-m',id+' done']);
    console.log(JSON.stringify({kind:'task',id,outcome:'completed',pushed:false,next:'implementation'}));});`)
  await writeFile(config, JSON.stringify({ command: process.execPath, args: [file] }))
  return { config, records: async () => (await readFile(records, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) }
}
// A command adapter that only hands its job to the built-in one and drops everything it prints.
async function wrappingAdapter(temporary) {
  const file = path.join(temporary, 'wrapping-provider.cjs'), config = path.join(temporary, 'wrapping.json')
  await writeFile(file, `const cp=require('node:child_process');let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{
    const run=cp.spawnSync(process.execPath,[${JSON.stringify(adapterBin)},'--provider','claude'],{input,stdio:['pipe','ignore','ignore']});process.exit(run.status??1)});`)
  await writeFile(config, JSON.stringify({ command: process.execPath, args: [file] }))
  return config
}
const events = async (result) => (await readFile(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line))

test('adapter: the limit counts decoded characters, not bytes; at the limit the job is read whole, one over is refused with its real size', async () => {
  // Korean is three UTF-8 bytes a character, so chunk edges fall inside characters.
  for (const char of ['x', '가']) {
    const at = await runAdapter(sized(char, ADAPTER_INPUT_LIMIT))
    // Read and parsed whole: what stops it is the job itself (no role), not its size.
    assert.equal(at.code, 1)
    assert.doesNotMatch(at.stderr, /adapter input/)
    assert.match(at.stderr, /실행기 작업 입력이 올바르지 않습니다/)
    const over = await runAdapter(sized(char, ADAPTER_INPUT_LIMIT + 1))
    assert.equal(over.code, 1)
    assert.match(over.stderr, new RegExp(`^adapter input is ${ADAPTER_INPUT_LIMIT + 1} chars, over the ${ADAPTER_INPUT_LIMIT}-char limit: no model ran`))
  }
})

test('adapter: under a command adapter the built-in adapter runs no model and writes the way out where the host reads it', async (t) => {
  const made = await fixture(t)
  const file = path.join(made.temporary, 'wrapped')
  const refused = await runAdapter('{}', { ...process.env, [COMMAND_ADAPTER_ENV]: file })
  assert.equal(refused.code, 1)
  assert.equal(refused.stderr, `${WRAPPED_ADAPTER}\n`)
  assert.equal(await readFile(file, 'utf8'), WRAPPED_ADAPTER)
})

test('vibe loop: a command adapter that hands its job to the built-in one ends the run with the way out, even when it drops the output', async (t) => {
  const made = await fixture(t)
  const result = await vibeLoop({ targetRoot: made.root, tag: 'wrap1', maxUnits: 3, adapter: await wrappingAdapter(made.temporary) }, { preflight: passed, push: async () => ({ ok: true, pushed: null }) })
  assert.equal(result.ok, false)
  assert.equal(result.error, WRAPPED_ADAPTER)
  assert.equal(result.units ?? 0, 0)
})

const source = { source: { kind: 'commit', commit: 'a'.repeat(40), dirty: [] }, complete: true, domains: [], issues: [], inbox: [], refs: { related: [], unfollowed: [], rejected: [], changed: [] } }

test('a job within the limit is sent as it is; at one character over, its brief goes paged', () => {
  const job = { role: 'unit', brief: { ...source, roots: ['T001'], tasks: [{ id: 'T001', content: '' }], decisions: [{ id: 'ARCH-1', via: [{ kind: 'always' }], text: 'x'.repeat(500) }], sections: [], history: [], referrers: [] } }
  const length = JSON.stringify(job).length
  assert.deepEqual(adapterInput(job, { limit: length }), { input: JSON.stringify(job), job })
  const paged = adapterInput(job, { limit: length - 1 })
  assert.deepEqual([paged.job.brief.decisions, paged.job.brief.paged.held.decisions, paged.paged.chars], [[], 1, length])
  // Without a brief there is nothing to page: nothing is sent.
  const request = adapterInput({ role: 'unit', recovery: { reason: 'request', request: 'x'.repeat(64) } }, { limit: 32 })
  assert.equal(request.input, null)
  assert.match(request.error, /is \d+ chars, over the 32-char limit: nothing was sent and no model ran\. Shorten the request/)
})

test('optional rule selectors never push a previously sendable page over the transport limit', () => {
  const job = { role: 'worker', brief: { ...source, roots: ['T001'], tasks: [{ id: 'T001', content: 'task' }],
    decisions: [{ id: 'ARCH-1', domain: 'ARCH', via: [{ kind: 'always' }], text: 'x'.repeat(2000) }], sections: [], history: [], referrers: [] } }
  const end = '\n'
  const page = adapterInput(job, { limit: JSON.stringify(job).length, end }).job.brief
  const { always, referrer, sections, ...paged } = page.paged
  assert.equal(always, 'ARCH-1')
  const legacy = JSON.stringify({ ...job, brief: { ...page, paged } }) + end
  const sent = adapterInput(job, { limit: legacy.length, end })
  assert.equal(sent.input, legacy)
  assert.deepEqual(sent.job, JSON.parse(legacy))
  const rendered = renderBrief(sent.job.brief)
  assert.match(rendered, /--only always/)
  assert.equal(sent.paged.bytes, Buffer.byteLength(rendered))
  assert.equal(adapterInput(job, { limit: legacy.length - 1, end }).input, null)
})

test('a refused job names its way out: split a task whose own decisions fill it, narrow the references that chain the rest in', () => {
  const decision = (id, via, size) => ({ id, domain: id.split('-')[0], via, text: 'x'.repeat(size) })
  const job = (cited, chained) => ({ role: 'unit', brief: { ...source, taskId: 'T001', roots: ['T001'], tasks: [{ id: 'T001', content: '' }], sections: [], history: [], referrers: [],
    decisions: [decision('ARCH-1', [{ kind: 'cited', from: 'T001' }], cited), decision('SEC-2', [{ kind: 'requires', from: 'ARCH-1' }], chained), decision('API-3', [{ kind: 'requires', from: 'SEC-2' }], chained)] } })
  assert.match(adapterInput(job(4000, 10), { limit: 1000 }).error, /no model ran\. Split T001 so it cites fewer decisions/)
  const chained = adapterInput(job(10, 4000), { limit: 1000 })
  assert.match(chained.error, /no model ran\. T001 cites 1 decision, but their →! and →= references chain in 2 more across 2 domains, so splitting T001 will not help\. Inspect →! and →= .*Keep every required rule/)
  assert.deepEqual([chained.tooLarge.cited, chained.tooLarge.chained, chained.tooLarge.domains], [1, 2, 2])
})

test('a brief over the limit keeps the task, the decisions it pulls and verification; the session reads the rest page by page from the same source', async (t) => {
  const { root } = await largeProject(t)
  const brief = await vibeBrief({ targetRoot: root, task: 'T001' })
  assert.ok(JSON.stringify(brief).length > ADAPTER_INPUT_LIMIT)
  const sent = adapterInput({ schemaVersion: 1, role: 'unit', workspace: root, tag: 'big1', brief })
  assert.ok(sent.input.length <= ADAPTER_INPUT_LIMIT)
  assert.equal(sent.input, JSON.stringify(sent.job))
  const { decisions, tasks, verify, paged } = sent.job.brief
  assert.deepEqual([decisions.map((entry) => entry.id), tasks.map((task) => task.id), verify.task], [['ARCH-1'], ['T001'], ['node --version']])
  assert.equal(sent.paged.limit, ADAPTER_INPUT_LIMIT)
  assert.equal(sent.paged.chars, JSON.stringify({ schemaVersion: 1, role: 'unit', workspace: root, tag: 'big1', brief }).length)
  assert.deepEqual(paged.held, { decisions: 2 })
  assert.equal(paged.read, `vibe brief T001 --ref ${brief.source.head}`)
  assert.equal(sent.job.brief.readingComplete, false)
  assert.equal(sent.job.brief.sourceComplete, true)
  const prompt = await agentPrompt(sent.job)
  assert.match(prompt, /Deferred whole blocks: 2 decisions/)
  assert.ok(prompt.includes(paged.read))
  assert.match(prompt, /always: --only ARCH-2,ARCH-3/)
  assert.match(prompt, /- ARCH-1 \[o\] runtime: node/)
  assert.doesNotMatch(prompt, /rule 0: x/)
  // ARCH-2, the verification rule, is held back as a decision but still reaches the session as guidance.
  assert.match(prompt, /- guidance: UI changes additionally run only affected Chromium specs\./)
  // The read the prompt names reaches the held rules from the same source.
  const run = async (...args) => JSON.parse((await execute(process.execPath, [cli, 'vibe', 'brief', 'T001', ...args, '--json', '--target', root], { maxBuffer: 16 * 1024 * 1024 })).stdout)
  const summary = await run('--ref', brief.source.head, '--summary')
  assert.equal(summary.counts.decisions, 3)
  const page = await run('--ref', brief.source.head, '--section', 'decisions', '--offset', '2', '--limit', '1', '--snapshot', summary.snapshot)
  assert.equal(page.entries[0].id, 'ARCH-3')
})

test('vibe loop: a task whose brief is over the limit reaches its implementation unit with the brief paged', async (t) => {
  const made = await largeProject(t)
  const adapter = await recordingAdapter(made.temporary)
  const result = await vibeLoop({ targetRoot: made.root, tag: 'big1', maxUnits: 1, adapter: adapter.config }, { preflight: passed, push: async () => ({ ok: true, pushed: null }) })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.units, 1)
  const [record] = await adapter.records()
  assert.equal(record.task, 'T001')
  assert.ok(record.chars <= ADAPTER_INPUT_LIMIT)
  assert.deepEqual([record.decisions, record.paged.held.decisions], [['ARCH-1'], 2])
  const seen = await events(result)
  const pagedEvent = seen.find((event) => event.type === 'brief-paged')
  assert.deepEqual([pagedEvent.task, pagedEvent.sent], ['T001', record.chars])
  assert.ok(!seen.some((event) => ['route-escalated', 'input-too-large'].includes(event.type)))
  assert.equal(JSON.parse(await readFile(result.manifest, 'utf8')).dispatches[0].result.outcome, 'completed')
})

test('vibe loop: a task whose own part is over the limit even paged starts no adapter and costs no unit; it is parked with its size and the way out', async (t) => {
  const made = await largeProject(t, { cited: true })
  const adapter = await recordingAdapter(made.temporary)
  const result = await vibeLoop({ targetRoot: made.root, tag: 'big2', maxUnits: 3, adapter: adapter.config }, { preflight: passed, push: async () => ({ ok: true, pushed: null }) })
  assert.deepEqual(await adapter.records(), [])
  assert.equal(result.units, 0)
  assert.notEqual(result.reason, 'session-failures')
  const seen = await events(result)
  assert.deepEqual(seen.filter((event) => event.type === 'input-too-large').map((event) => event.task), ['T001', 'T002', 'T003'])
  assert.ok(seen.filter((event) => event.type === 'input-too-large').every((event) => event.paged > event.limit && event.limit === ADAPTER_INPUT_LIMIT))
  const parked = seen.filter((event) => event.type === 'task-parked')
  assert.deepEqual(parked.map((event) => event.task), ['T001', 'T002', 'T003'])
  assert.match(parked[0].why, new RegExp(`^adapter input for T001 is \\d+ chars even with its brief paged to the task's own part, over the ${ADAPTER_INPUT_LIMIT}-char limit: nothing was sent and no model ran\\. Split T001`))
  // The owner's line (cfg.lang ko) says the refusal and the way out in Korean, its identifiers as written.
  const line = (await vibeInbox({ targetRoot: result.cwd, step: 'list' })).inbox.find(({ refs }) => refs.includes('T001'))
  assert.match(line.detail, /^T001의 어댑터 입력이 .*모델도 실행하지 않았다\. T001: 인용하는 결정이 줄도록 태스크를 나눈 뒤\(gusta-create-task 3\)/)
  assert.ok(!seen.some((event) => event.type === 'route-escalated'))
})
