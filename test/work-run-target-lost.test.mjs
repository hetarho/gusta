import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { startWork } from '../src/work-groups.mjs'
import { readRuntime } from '../src/work-runtime.mjs'
import { runWork } from '../src/work-runner.mjs'
import { git, checkFile, fixture, providerStubs } from './helpers/work-fixture.mjs'

test('a run whose checkout vanishes keeps the finished worker change doing, and the run after the restore integrates it', async (t) => {
  const setup = await fixture(t)
  // The coordinator's session worktree, adopted by its work group (work start --workspace current).
  const session = path.join(setup.temporary, 'session')
  await git(setup.root, 'worktree', 'add', '-q', '-b', 'session-branch', session)
  const sessionHead = (await git(session, 'rev-parse', 'HEAD')).stdout.trim()
  const group = await startWork({ targetRoot: session, name: 'lost-target', workspace: 'current', tasks: 'T002' })
  const marker = path.join(setup.temporary, 'swept')
  // The first worker finishes T002 without committing; meanwhile another session's sweep removes the
  // run's checkout and its branch. The next worker only reports what the workspace already holds.
  const env = await providerStubs(setup, `
if(job.role==='worker' && !fs.existsSync(process.env.GUSTA_TEST_MARKER)) {
 const file='spec/tasks/'+fs.readdirSync('spec/tasks').find(name=>name.startsWith(job.taskId+'.'));
 const text=fs.readFileSync(file,'utf8').replace('- [ ]','- [v]');
 fs.writeFileSync(file,text.split('## result')[0]+'## result\\n- outcome: implemented\\n- at: -\\n- verified: fixture\\n- limits: -\\n');
 fs.writeFileSync(job.taskId+'.txt','done');
 fs.writeFileSync(process.env.GUSTA_TEST_MARKER,'1');
 // The sweep runs outside this worker: the runner may stop it once the checkout is gone, never the sweep.
 const sweep=require('node:child_process').spawn('sh',['-c','git -C "$R" worktree remove --force "$S" && git -C "$R" branch -D session-branch'],{detached:true,stdio:'ignore',env:{...process.env,R:process.env.GUSTA_TEST_ROOT,S:process.env.GUSTA_TEST_SESSION}});
 await new Promise((resolve)=>sweep.on('close',resolve));
}
const result=job.role==='worker'?{outcome:'completed',summary:'implemented '+job.taskId}:{verdict:'approved',summary:'reviewed',findings:[]};
if(args.includes('--output-last-message'))fs.writeFileSync(args[args.indexOf('--output-last-message')+1],JSON.stringify(result));
else process.stdout.write(JSON.stringify({type:'result',subtype:'success',is_error:false,result:JSON.stringify(result),structured_output:result}));
`)
  const options = { targetRoot: session, work: group.id, providers: 'codex', verify: [checkFile('spec/ssot/ARCH.md')], env: { ...env, GUSTA_TEST_MARKER: marker, GUSTA_TEST_ROOT: setup.root, GUSTA_TEST_SESSION: session } }
  const stopped = await runWork(options)
  assert.equal(stopped.outcome, 'target-lost', JSON.stringify(stopped))
  const state = await readRuntime(path.join(setup.root, '.git/gusta/v1'))
  const attempt = Object.values(state.attempts).find((entry) => entry.group === group.id)
  assert.equal(attempt.status, 'doing', JSON.stringify(attempt))
  assert.equal(attempt.directive.kind, 'restored')
  assert.equal((await git(attempt.workspace, 'status', '--porcelain')).stdout.trim(), '')
  assert.equal(await readFile(path.join(attempt.workspace, 'T002.txt'), 'utf8'), 'done')
  // The run may stop between the sweep's two steps: the branch is then still there, and the command names it.
  const { restore } = stopped.targetLost
  assert.deepEqual([restore.path, restore.branch, restore.head], [session, 'session-branch', sessionHead])
  assert.equal(restore.command, restore.branchExists ? `git worktree add ${session} session-branch` : `git worktree add -b session-branch ${session} ${sessionHead}`)
  for (let tries = 0; (await git(setup.root, 'branch', '--list', 'session-branch')).stdout.trim() && tries < 100; tries++) await new Promise((resolve) => setTimeout(resolve, 50))
  await git(setup.root, 'worktree', 'add', '-q', '-b', 'session-branch', session, restore.head)
  const resumed = await runWork(options)
  assert.equal(resumed.outcome, 'completed', JSON.stringify(resumed))
  assert.deepEqual(resumed.attempts.map(({ taskId, status }) => [taskId, status]), [['T002', 'integrated']])
  assert.equal(await readFile(path.join(session, 'T002.txt'), 'utf8'), 'done')
})
