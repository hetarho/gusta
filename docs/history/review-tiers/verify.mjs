import { FIXTURES, load, apply, submitted, defectLines, passes } from './lib.mjs'
let bad = 0
for (const fixture of FIXTURES) {
  const good = fixture.load(await load(fixture.good))
  const row = [fixture.id]
  if (!await passes(good, fixture.base)) { bad++; row.push('BASE FAILS ON GOOD') }
  for (const defect of fixture.defects) {
    if (!await passes(good, defect.check)) { bad++; row.push(`${defect.id}: good fails`) }
    const single = fixture.load(await load(apply(fixture.good, defect.edits)))
    if (await passes(single, defect.check)) { bad++; row.push(`${defect.id}: single passes`) }
    // every other defect's check must still pass with only this defect (independence)
    for (const other of fixture.defects) if (other !== defect && !await passes(single, other.check)) row.push(`${defect.id} also breaks ${other.id}`)
    const all = fixture.load(await load(submitted(fixture)))
    if (await passes(all, defect.check)) { bad++; row.push(`${defect.id}: combined passes`) }
  }
  row.push(JSON.stringify(defectLines(fixture)))
  console.log(row.join(' | '))
}
console.log(bad ? `PROBLEMS: ${bad}` : 'all fixtures verified')
