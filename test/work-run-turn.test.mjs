import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { laneFixture } from './helpers/work-fixture.mjs'
import { watchTurn } from '../src/chat-progress.mjs'
import { startWork, finishWork } from '../src/work-groups.mjs'
import { runWork } from '../src/work-runner.mjs'

async function reached(file, text) {
  for (let i = 0; i < 400; i++) {
    if ((await readFile(file, 'utf8').catch(() => '')).includes(text)) return
    await wait(30)
  }
  assert.fail(`${text} never started`)
}

test('a work run shows the host checks of a task as verification and its session checks name the task', async (t) => {
  const setup = await laneFixture(t, [['T001', '-', '-']])
  const events = [], controller = new AbortController()
  const tracker = await watchTurn({ root: setup.root, env: {}, signal: controller.signal, notify: (event) => events.push(event), interval: 60000 })
  t.after(() => tracker.close())
  const started = path.join(setup.temporary, 'started'), seen = path.join(setup.temporary, 'seen.json')
  const release = (tier) => path.join(setup.temporary, `release-${tier}`)
  // A check that tells its tier and runs until the test lets it go.
  const held = `node -e "const fs=require('fs'),tier=process.env.GUSTA_TIER;fs.appendFileSync('${started}',tier+' ');const timer=setInterval(()=>{if(fs.existsSync('${setup.temporary}/release-'+tier))clearInterval(timer)},20)"`
  // The worker's own check reporter, as `vibe check` uses it inside the session.
  const reporter = JSON.stringify(new URL('../src/chat-progress.mjs', import.meta.url).href)
  const session = path.join(setup.temporary, 'session.mjs'), adapter = path.join(setup.temporary, 'adapter.json')
  await writeFile(session, `import fs from 'node:fs'; import {execFileSync} from 'node:child_process';
let input=''; for await(const chunk of process.stdin) input+=chunk;
const job=JSON.parse(input);
if(job.role==='worker') {
 const {checkProgress}=await import(${reporter});
 const check=checkProgress({GUSTA_CHAT_PROGRESS:process.env.GUSTA_CHAT_PROGRESS,GUSTA_TIER:'task'});
 const folder=process.env.GUSTA_CHAT_PROGRESS, name=fs.readdirSync(folder).find(n=>n.startsWith('check-'));
 fs.writeFileSync(${JSON.stringify(seen)},fs.readFileSync(folder+'/'+name));
 check.close();
 const file='spec/tasks/'+job.taskId+'.lane.md';
 fs.writeFileSync(file, fs.readFileSync(file,'utf8').replace('- [ ]','- [v]')+'- outcome: implemented\\n- at: -\\n- verified: fixture\\n- limits: -\\n');
 fs.writeFileSync(job.taskId+'.txt','done');
 execFileSync('git',['add','.']);execFileSync('git',['commit','-m','implement '+job.taskId]);
 process.stdout.write(JSON.stringify({outcome:'completed',summary:'done'}));
} else process.stdout.write(JSON.stringify({verdict:'approved',summary:'reviewed',findings:[]}));`)
  await writeFile(adapter, JSON.stringify({ command: process.execPath, args: [session] }))
  const group = await startWork({ ...setup, name: 'turn' })
  const shown = async () => { await tracker.refresh(); return events.at(-1).delegated.map(({ task, phase }) => [task, phase]) }
  const finish = async (options) => {
    await writeFile(started, 'group ', { flag: 'a' })
    await reached(release('group'), '')
    return finishWork(options)
  }
  const running = runWork({ ...setup, work: group.id, adapter, taskVerify: [held], verify: [held], groupVerify: ['node --version'],
    env: { ...process.env, GUSTA_CHAT_PROGRESS: tracker.directory } }, { finishWork: finish })
  try {
    for (const tier of ['task', 'unit', 'group']) {
      await reached(started, tier)
      assert.deepEqual(await shown(), [['T001', 'verification']], tier)
      await writeFile(release(tier), 'go')
    }
  } finally { for (const tier of ['task', 'unit', 'group']) await writeFile(release(tier), 'go') }
  const result = await running
  assert.equal(result.outcome, 'completed', JSON.stringify(result))
  assert.equal(JSON.parse(await readFile(seen, 'utf8')).task, 'T001')
  assert.deepEqual(await shown(), [])
})
