import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { startWork, inspectWork } from '../../src/work-groups.mjs'
import { runWork } from '../../src/work-runner.mjs'
import { checkFile, cli, laneFixture } from './work-fixture.mjs'

const verify = [checkFile('spec/ssot/ARCH.md')]
export const COMMAND = 'node --test a.test.mjs'
export const run = (ok, ...failedNames) => ({ tier: 'task', command: COMMAND, ok, exitCode: ok ? 0 : 1, failedNames })
// What the comparison answers, which no test here runs for real.
export const answers = {
  added: ({ runs, before }) => ({ before, added: runs.map(({ command }) => ({ command, test: 'mine' })), older: [], notCompared: [] }),
  older: ({ runs, before }) => ({ before, added: [], older: runs.flatMap(({ command, failedNames }) => failedNames.map((test) => ({ command, test, commit: before }))), notCompared: [] }),
}

// compare: null runs the real comparison. turns: per task, the check records each turn of its worker leaves. A record that is a string is a command
// the worker runs through the real vibe check.
export async function project(t, specs, turns, { compare = answers.added, review = [], options = {}, tasks } = {}) {
  const setup = await laneFixture(t, specs)
  const group = await startWork({ ...setup, name: 'checks', workers: 1, ...(tasks ? { tasks } : {}) })
  const jobs = path.join(setup.temporary, 'jobs.jsonl'), adapter = path.join(setup.temporary, 'adapter.mjs'), config = path.join(setup.temporary, 'adapter.json')
  await writeFile(jobs, '')
  await writeFile(adapter, `import fs from 'node:fs'; import {execFileSync, spawnSync} from 'node:child_process';
let input=''; for await(const chunk of process.stdin) input+=chunk;
const job=JSON.parse(input), before=fs.readFileSync(${JSON.stringify(jobs)},'utf8').split('\\n').filter(Boolean).map(line=>JSON.parse(line)).filter(entry=>entry.role===job.role&&entry.taskId===job.taskId).length;
fs.appendFileSync(${JSON.stringify(jobs)}, JSON.stringify({role:job.role,taskId:job.taskId,attempt:job.attempt,workspace:job.workspace,log:process.env.GUSTA_CHECK_LOG,finding:job.correction?.findings[0].message,earlier:job.earlierRepairs})+'\\n');
if(job.role==='worker') {
 const file='spec/tasks/'+fs.readdirSync('spec/tasks').find(name=>name.startsWith(job.taskId+'.'));
 const text=fs.readFileSync(file,'utf8');
 if(text.includes('- [ ]')) fs.writeFileSync(file,text.replace('- [ ]','- [v]').trimEnd()+'\\n- outcome: implemented\\n- at: -\\n- verified: fixture\\n- limits: -\\n');
 fs.writeFileSync(job.taskId+'.txt','turn '+before);
 execFileSync('git',['add','.']);execFileSync('git',['commit','-m','implement '+job.taskId]);
 for(const record of (${JSON.stringify(turns)}[job.taskId]??[])[before]??[]) {
  if(typeof record==='string') spawnSync(process.execPath,[${JSON.stringify(cli)},'vibe','check','--tier','task','--diff-base','HEAD~1','--',record]);
  else fs.appendFileSync(process.env.GUSTA_CHECK_LOG,JSON.stringify(record)+'\\n');
 }
 process.stdout.write(JSON.stringify({outcome:'completed',summary:'done'}));
} else {
 const fix=${JSON.stringify(review)}[before]==='fix';
 process.stdout.write(JSON.stringify({verdict:fix?'changes_requested':'approved',summary:'reviewed',findings:fix?[{priority:'P2',where:'a:1',message:'fix it'}]:[]}));
}`)
  await writeFile(config, JSON.stringify({ command: process.execPath, args: [adapter] }))
  const compared = []
  const result = await runWork({ ...setup, work: group.id, adapter: config, verify, ...options }, compare ? { compare: async (asked) => { compared.push(asked); return compare(asked) } } : {})
  const read = async (role = 'worker') => (await readFile(jobs, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.role === role)
  const status = Object.fromEntries((await inspectWork(setup)).attempts.map((entry) => [entry.taskId, entry]))
  const open = (await readdir(path.join(group.path, 'spec/tasks'))).filter((name) => name.endsWith('.md'))
  return { setup, group, result, compared, read, status, open, notes: (result.taskChecks ?? []).map(({ taskId, note }) => `${taskId} ${note}`) }
}
