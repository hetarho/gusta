import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, access, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { toolkitVerify, VERIFY_TAG } from '../src/toolkit-verify.mjs'
import { git, archiveTask } from './helpers/vibe-fixture.mjs'
import { KIT, SECRET, kitCopy, grepRepo, cli } from './helpers/toolkit-fixture.mjs'

const present = (file) => access(file).then(() => true, () => false)
const SECRETS_MODULE = fileURLToPath(new URL('../src/toolkit-secrets.mjs', import.meta.url))
async function scratch(t) {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'gusta-kit-verify-')))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  return temporary
}
const environment = { ...process.env, SAMPLE_KIT_API_KEY: '', SAMPLE_KIT_EXTRA: '' }

// A unit as a command adapter: it does what an implementing session does for its task — start it,
// write the output, check the acceptance, fill the result, close it through the CLI, commit — and
// notes whether the host put the kit's secret in its environment (never the value).
async function fakeAdapter(temporary) {
  const provider = path.join(temporary, 'fake-provider.cjs'), config = path.join(temporary, 'adapter.json')
  await writeFile(provider, `const fs=require('node:fs'),cp=require('node:child_process');let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',async()=>{const job=JSON.parse(input);
    const id=job.brief.taskId,name=fs.readdirSync('spec/tasks').find(file=>file.startsWith(id+'.'));
    const task=(...args)=>cp.execFileSync(job.cliCommand[0],[...job.cliCommand.slice(1),'vibe','task',...args,'--tag',job.tag],{stdio:'pipe'});
    task('start',id);
    const {readKitSecrets}=await import(${JSON.stringify(`file://${SECRETS_MODULE}`)});
    const key=(await readKitSecrets(process.cwd())).find(secret=>secret.id==='api');
    const label=fs.readFileSync('spec/kits/sample-kit/INTAKE.md','utf8').match(/^- label: (.*)$/m)[1];
    fs.mkdirSync('out',{recursive:true});fs.appendFileSync('out/report.txt',label+' '+id+' key:'+(key&&key.value&&process.env.SAMPLE_KIT_API_KEY===key.value?'in-env':'absent')+'\\n');
    fs.writeFileSync('spec/tasks/'+name,fs.readFileSync('spec/tasks/'+name,'utf8').replaceAll('- [ ]','- [v]').replace(/## result\\n*$/,'## result\\n- outcome: report line written\\n- at: -\\n- verified: node --version\\n- limits: -\\n'));
    task('done',id);
    cp.execFileSync('git',['add','-A']);cp.execFileSync('git',['commit','-q','-m',id+' done']);
    console.log(JSON.stringify({kind:'task',id,outcome:'completed',pushed:false,next:'implementation'}));});`)
  await writeFile(config, JSON.stringify({ command: process.execPath, args: [provider] }))
  return config
}

test('verify installs the kit into a copy of its sample and runs the real unattended loop to done tasks and present outputs', async (t) => {
  const temporary = await scratch(t), out = path.join(temporary, 'result'), work = path.join(temporary, 'work')
  await mkdir(work)
  // Nothing of the loop is replaced: preflight, the session workspace, claims, spec gate and integration are its own.
  // With a command adapter no AI tool is probed, so an author needs none installed.
  const result = await toolkitVerify({ path: KIT, adapter: await fakeAdapter(temporary), out, secret: [`SAMPLE_KIT_API_KEY=${SECRET}`], keep: true }, { tmpdir: work, env: environment })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(result.kit, { name: 'sample-kit', version: '1.0.0' })
  assert.deepEqual(result.tasks.map(({ key, id, st }) => `${key} ${id} ${st.replace(/\d{6}/, 'DATE')}`), ['prepare T001 done@DATE', 'build T002 done@DATE', 'tune T003 done@DATE'])
  assert.deepEqual(result.outputs, [{ id: 'report', path: 'out/report.txt', kind: 'text report', present: true }])
  assert.deepEqual(result.commands.map(({ ok, code }) => ({ ok, code })), [{ ok: true, code: 0 }])
  assert.deepEqual(result.loop, { reason: 'scope-done', units: 3 })

  // --out: the outputs, and no report of the run.
  assert.equal(result.out, out)
  // The answers came from verify.answers; the host handed each unit the secret of the temporary config home in its environment.
  assert.equal(await readFile(path.join(out, 'outputs/out/report.txt'), 'utf8'), 'verify T001 key:in-env\nverify T002 key:in-env\nverify T003 key:in-env\n')
  assert.equal('report' in result, false); assert.equal(await present(path.join(out, 'reports')), false)

  // --keep: the copy is a repository of its own that cannot push anywhere.
  assert.equal(path.dirname(result.project), (await readdir(work)).map((name) => path.join(work, name))[0])
  assert.equal(await git(result.project, 'remote'), '')
  assert.match(await readFile(path.join(result.project, 'spec/SETTINGS.md'), 'utf8'), /- land: main[\s\S]*- push: false[\s\S]*- coord-push: false/)
  assert.equal(await present(path.join(KIT, 'sample/.git')), false)
  assert.equal(await present(path.join(KIT, 'sample/spec/kits')), false)
  // The value is nowhere: not in the kept copy (session worktree and Git directories included), not in --out, not in the result; its temporary home is gone.
  assert.deepEqual(await grepRepo(work, SECRET), []); assert.deepEqual(await grepRepo(out, SECRET), [])
  assert.ok(!JSON.stringify(result).includes(SECRET))
  assert.equal(await present(path.join(path.dirname(result.project), 'secrets')), false)
})

test('a run the loop refuses at its preflight is not ok and names the failed checks', async (t) => {
  const temporary = await scratch(t), work = path.join(temporary, 'work')
  await mkdir(work)
  // The sample's verification names a command this device does not have.
  const kit = await kitCopy(temporary, 'unrunnable', () => {}, { 'sample/spec/ssot/ARCH.md': (await readFile(path.join(KIT, 'sample/spec/ssot/ARCH.md'), 'utf8')).replace('task, before done: `node --version`', 'task, before done: `no-such-verifier-tool --check`') })
  const result = await toolkitVerify({ path: kit, adapter: await fakeAdapter(temporary), secret: [`SAMPLE_KIT_API_KEY=${SECRET}`] }, { tmpdir: work, env: environment })
  assert.equal(result.ok, false)
  assert.deepEqual(result.loop, { reason: 'failed', units: 0, error: '맡김 preflight 실패', details: ['verification: missing commands: no-such-verifier-tool'] })
  assert.deepEqual(result.tasks.map((task) => task.st), ['todo', 'todo', 'todo'])
  assert.deepEqual(await readdir(work), [])
})

// The loop replaced by a function: what toolkit verify does around it, without running sessions.
const stubLoop = (work) => async (options) => { await work(options); return { cwd: options.targetRoot, reason: 'stub', units: 0, report: null } }
const finishAll = (write = true) => async (options) => {
  for (const id of options.tasks) await archiveTask(options.targetRoot, id)
  if (write) { await mkdir(path.join(options.targetRoot, 'out'), { recursive: true }); await writeFile(path.join(options.targetRoot, 'out/report.txt'), 'done\n') }
}

test('verify judges from what is on disk: undone tasks, a missing output or a failing command make it not ok', async (t) => {
  const temporary = await scratch(t), work = path.join(temporary, 'work')
  await mkdir(work)
  const run = (loopWork, options = {}) => toolkitVerify({ path: KIT, secret: [`SAMPLE_KIT_API_KEY=${SECRET}`], adapter: path.join(temporary, 'unused.json'), ...options }, { tmpdir: work, env: environment, loop: stubLoop(loopWork) })
  let seen = null
  const good = await run(async (options) => { seen = options; await finishAll()(options) })
  assert.equal(good.ok, true, JSON.stringify(good))
  // The loop is asked for the kit's tasks only, under the fixed tag, with the adapter passed through.
  assert.deepEqual(seen.tasks, ['T001', 'T002', 'T003']); assert.equal(seen.tag, 'kitv'); assert.equal(seen.adapter, path.join(temporary, 'unused.json')); assert.equal(seen.probe, false)
  // The loop gets the caller's environment with the config home replaced by the temporary one.
  assert.equal(path.dirname(seen.env.GUSTA_SECRETS_HOME), path.dirname(seen.targetRoot)); assert.equal(seen.env.PATH, process.env.PATH)
  // Without --keep nothing is left behind.
  assert.deepEqual(await readdir(work), []); assert.ok(!('project' in good))

  const idle = await run(async () => {})
  assert.equal(idle.ok, false)
  assert.deepEqual(idle.tasks.map((task) => task.st), ['todo', 'todo', 'todo']); assert.equal(idle.outputs[0].present, false)
  assert.equal(idle.commands[0].ok, false); assert.ok(idle.commands[0].tail.length > 0)

  const noOutput = await run(finishAll(false))
  assert.equal(noOutput.ok, false); assert.ok(noOutput.tasks.every((task) => task.st.startsWith('done@'))); assert.equal(noOutput.outputs[0].present, false)

  const failing = await kitCopy(temporary, 'failing', (m) => { m.verify.commands.push('node -e "console.error(\'size over budget\');process.exit(4)"') })
  const failed = await run(finishAll(), { path: failing })
  assert.equal(failed.ok, false); assert.equal(failed.outputs[0].present, true)
  assert.deepEqual(failed.commands.map(({ ok, code }) => ({ ok, code })), [{ ok: true, code: 0 }, { ok: false, code: 4 }]); assert.deepEqual(failed.commands[1].tail, ['size over budget'])
  assert.deepEqual(await readdir(work), [])

  // A kit whose output is all of spec/: --out gets it without the session report the run left there.
  const whole = await kitCopy(temporary, 'whole', (m) => { m.outputs.push({ id: 'spec', path: 'spec', kind: 'folder' }) }), out = path.join(temporary, 'whole-out')
  const exported = await run(async (options) => { await finishAll()(options); await mkdir(path.join(options.targetRoot, 'spec/reports'), { recursive: true }); await writeFile(path.join(options.targetRoot, 'spec/reports/261013-kitv.md'), '# REPORT 261013-kitv\n') }, { path: whole, out })
  assert.equal(exported.ok, true, JSON.stringify(exported))
  assert.equal(await present(path.join(out, 'outputs/spec/reports')), false)
  assert.deepEqual(await Promise.all(['spec/STATE.md', 'spec/ssot/ARCH.md', 'out/report.txt'].map((file) => present(path.join(out, 'outputs', file)))), [true, true, true])

  // A loop that throws still leaves nothing behind.
  await assert.rejects(run(async () => { throw new Error('loop broke') }), /loop broke/)
  assert.deepEqual(await readdir(work), [])
})

test('verify takes --sample over the manifest, and refuses what it cannot run', async (t) => {
  const temporary = await scratch(t), work = path.join(temporary, 'work')
  await mkdir(work)
  const deps = { tmpdir: work, env: environment, loop: stubLoop(finishAll()) }
  const options = { secret: [`SAMPLE_KIT_API_KEY=${SECRET}`], adapter: path.join(temporary, 'unused.json') }
  const bare = await kitCopy(temporary, 'bare', (m) => { delete m.verify.sample })
  await assert.rejects(toolkitVerify({ path: bare, ...options }, deps), /표본 프로젝트가 필요합니다 — toolkit\.json의 verify\.sample 또는 --sample/)
  await assert.rejects(toolkitVerify({ path: bare, ...options, sample: path.join(KIT, 'assets') }, deps), /표본 프로젝트에 spec\/STATE\.md가 없습니다/)
  // A sample that is a repository with a remote: the copy has neither its history nor its remote.
  const sample = path.join(temporary, 'own-sample')
  await mkdir(sample)
  for (const file of ['spec/STATE.md', 'spec/ssot/ARCH.md', 'spec/FORMAT.md']) { await mkdir(path.dirname(path.join(sample, file)), { recursive: true }); await writeFile(path.join(sample, file), await readFile(path.join(KIT, 'sample', file))) }
  // An older version left a session report in it: the copy goes without.
  await mkdir(path.join(sample, 'spec/reports')); await writeFile(path.join(sample, 'spec/reports/261013-k3f9.md'), '# REPORT 261013-k3f9\n')
  await git(sample, 'init', '-q', '-b', 'trunk'); await git(sample, 'remote', 'add', 'origin', 'https://example.invalid/never-pushed.git')
  let remotes = null, branch = null, reports = null
  const seen = await toolkitVerify({ path: bare, ...options, sample }, { ...deps, loop: stubLoop(async (loop) => { remotes = await git(loop.targetRoot, 'remote'); branch = await git(loop.targetRoot, 'branch', '--show-current'); reports = await present(path.join(loop.targetRoot, 'spec/reports')); await finishAll()(loop) }) })
  assert.equal(seen.ok, true); assert.equal(remotes, ''); assert.equal(branch, 'main'); assert.equal(reports, false)
  // Without an adapter the sample needs no agents: the default policy runs it, with the tools probed.
  let asked = null
  const bySetting = await toolkitVerify({ path: KIT, secret: options.secret }, { ...deps, loop: stubLoop(async (loop) => { asked = loop; await finishAll()(loop) }) })
  assert.equal(bySetting.ok, true); assert.equal(asked.adapter, undefined); assert.equal(asked.probe, undefined)
  await assert.rejects(toolkitVerify({ path: KIT, ...options, maxHours: '0' }, deps), /--max-hours/)
  // A required secret that was not given refuses before the loop, like add.
  await assert.rejects(toolkitVerify({ path: KIT, adapter: options.adapter }, { ...deps, loop: () => assert.fail('never reached') }), (error) => { assert.deepEqual(error.details, ['secret api (env SAMPLE_KIT_API_KEY)']); return true })
  assert.deepEqual(await readdir(work), [])
  const refused = await cli(['verify', bare], { env: environment })
  assert.equal(refused.code, 1); assert.match(JSON.parse(refused.stdout).error, /표본 프로젝트가 필요합니다/)
})
