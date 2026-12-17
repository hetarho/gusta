import { readFile, appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { invoke } from './invoke.mjs'
import { check } from './check.mjs'
import { tasks, header, view } from './tasks.mjs'

const dir = process.argv[2]
if (!dir) throw Error('Supply the private primary run directory. Uses authenticated model CLIs.')
const log = join(dir, 'extra.jsonl')
const readRows = async (path) =>
  (
    await readFile(path, 'utf8').catch((e) => {
      if (e.code === 'ENOENT') return ''
      throw e
    })
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
const rows = [...(await readRows(join(dir, 'measured.jsonl'))), ...(await readRows(log))]
const sum = (key) => rows.reduce((s, r) => s + r[key], 0)
for (const [model, index, order] of [
  ['haiku', 1, 'DIS'],
  ['sonnet', 3, 'SID'],
  ['sonnet', 1, 'DIS'],
  ['haiku', 3, 'SID'],
]) {
  const task = tasks[index]
  const batch = model + '-' + (index + 1)
  const { answer } = JSON.parse(await readFile(join(dir, batch + '-P.json'), 'utf8'))
  const reference = 'prepare(items) produces an array of strings. ' + task.contract + '\nPrior draft:\n' + answer
  const done = (arm) => rows.some((r) => r.batch === batch && r.arm === arm)
  const available = () => 220000 - sum('processedInput') - sum('output')
  if (!done(order[0]) && available() < 8000) break
  for (const arm of order) {
    if (done(arm)) continue
    if (available() < 0 || sum('output') >= 25000 || rows.length >= 96) process.exit(0)
    const source =
      arm === 'D'
        ? 'Read draft.txt for the contract and prior draft.'
        : 'Here are the contract and prior draft.\n' + reference
    const what =
      arm === 'S'
        ? 'The host supplies prepare unchanged. Write ONLY function view(items).'
        : 'Write function prepare(items) followed by function view(items).'
    const prompt =
      header +
      source +
      '\nKeep the helper behavior. Replace the view. view(items) must call prepare(items) once to get rows. ' +
      view[1] +
      ' ' +
      what
    const result = await invoke(model, prompt, { reference })
    const checked = check([task], arm === 'S' ? 'R' : 'F', result.answer, answer)
    const row = { stage: 'supplemental', batch, arm, order, ...result.stats, checked }
    rows.push(row)
    await appendFile(log, JSON.stringify(row) + '\n', { mode: 0o600 })
    console.log(batch, arm, row.tools, row.processedInput, row.output, checked, 'available', available())
    if (row.status !== 'complete') process.exit(1)
  }
}
