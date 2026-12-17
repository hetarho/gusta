import { access, mkdir, readFile, writeFile, appendFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tasks, batchPrompt } from './tasks.mjs'
import { invoke } from './invoke.mjs'
import { check } from './check.mjs'

const groups = {
  cheap: [
    ['haiku', [[0], [1], [2], [3], [4], [5]]],
    ['gpt-6-luna', [[0], [1, 2, 3, 4, 5]]],
  ],
  balanced: [
    ['sonnet', [[0], [1], [2], [3]]],
    ['gpt-6.1-terra', [[0, 1, 2, 3]]],
  ],
  premium: [
    ['opus', [[1], [3]]],
    ['gpt-6.3-astra', [[1, 3]]],
  ],
}
const [stage, path] = process.argv.slice(2)
if (!Object.hasOwn(groups, stage) || !path)
  throw Error('Choose cheap, balanced or premium and a private output directory. Uses authenticated model CLIs.')
const dir = resolve(path)
await mkdir(dir, { recursive: true, mode: 0o700 })
const log = join(dir, 'measured.jsonl')
const exists = (file) =>
  access(file).then(
    () => true,
    () => false,
  )
const records = ((await exists(log)) ? await readFile(log, 'utf8') : '')
  .trim()
  .split('\n')
  .filter(Boolean)
  .map((s) => JSON.parse(s))
const spend = (key) => records.reduce((sum, r) => sum + r[key], 0)
const room = () => records.length < 95 && spend('output') < 25000 && spend('processedInput') + spend('output') < 220000
const totals = () => [records.length, spend('processedInput'), spend('output')]

async function lane([model, sets]) {
  for (const [index, ids] of sets.entries()) {
    const set = ids.map((i) => tasks[i])
    const batch = model + '-' + (index + 1)
    const order = (index + (stage === 'balanced' ? 1 : 0)) % 2 === 0 ? 'PFR' : 'PRF'
    let producer
    for (const arm of order) {
      const probe = stage === 'cheap' && index === 0
      const filename = probe ? model + (arm === 'P' ? '' : '-' + arm) : batch + '-' + arm
      const file = join(dir, filename + '.json')
      const seen = records.find((r) => r.batch === batch && r.arm === arm)
      const has = await exists(file)
      if (seen && !has) throw Error('Private answer no longer available. Use a fresh output directory.')
      if (!has && !room()) return
      let r
      if (has) r = JSON.parse(await readFile(file, 'utf8'))
      else {
        r = await invoke(model, batchPrompt(set, arm), { probe: probe && arm === 'P' })
        await writeFile(file, JSON.stringify(r), { mode: 0o600, flag: 'wx' })
      }
      if (arm === 'P') producer = r.answer
      if (!seen) {
        const checked = check(set, arm, r.answer, producer)
        const row = { stage, batch, arm, order, ...r.stats, checked }
        records.push(row)
        await appendFile(log, JSON.stringify(row) + '\n', { mode: 0o600 })
        console.log(batch, arm, r.stats.status, r.stats.processedInput, r.stats.output, checked, 'cumulative', totals())
      }
      if (r.stats.status !== 'complete' || r.stats.tools) return
    }
  }
}
await Promise.all(groups[stage].map(lane))
