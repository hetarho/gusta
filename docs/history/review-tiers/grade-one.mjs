// Grades one submitted module: node grade-one.mjs <fixture> <source-file>. Prints JSON.
import { readFile } from 'node:fs/promises'
import { FIXTURES, load, passes } from './lib.mjs'
const fixture = FIXTURES.find((item) => item.id === process.argv[2])
let source = await readFile(process.argv[3], 'utf8')
source = source.replace(/^\s*```[a-z]*\n/, '').replace(/\n```\s*$/, '\n')
const out = { loads: false, base: false, failed: [] }
try {
  const fn = fixture.load(await load(source))
  if (typeof fn !== 'function') throw new Error('no export')
  out.loads = true
  out.base = await passes(fn, fixture.base)
  if (!out.base) out.failed.push('base')
  for (const defect of fixture.defects) if (!await passes(fn, defect.check)) out.failed.push(defect.id)
} catch (error) { out.error = String(error.message).slice(0, 200) }
console.log(JSON.stringify(out))
process.exit(0)
