import { FIXTURES as SMALL } from './fixtures.mjs'
import { HARD } from './hard.mjs'
export const FIXTURES = [...SMALL, ...HARD]
let counter = 0
export const load = async (source) => import(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}#${counter++}`)
export function apply(source, edits) {
  let out = source
  for (const [find, replace] of edits) {
    const at = out.indexOf(find)
    if (at === -1 || out.indexOf(find, at + 1) !== -1) throw new Error(`edit must match once: ${find.slice(0, 60)}`)
    out = out.slice(0, at) + replace + out.slice(at + find.length)
  }
  return out
}
export const submitted = (fixture) => fixture.defects.reduce((source, defect) => apply(source, defect.edits), fixture.good)
// Lines of the submitted file each defect sits on (1-based).
export function defectLines(fixture) {
  const bad = submitted(fixture), lines = bad.split('\n')
  return Object.fromEntries(fixture.defects.map((defect) => {
    const found = new Set()
    if (defect.lineOf) { const i = lines.findIndex((line) => line.includes(defect.lineOf)); if (i === -1) throw new Error(`lineOf missing: ${defect.id}`); found.add(i + 1) }
    else for (const [, replace] of defect.edits) {
      const at = bad.indexOf(replace)
      if (at === -1) throw new Error(`replacement missing: ${defect.id}`)
      const first = bad.slice(0, at).split('\n').length
      for (let k = 0; k < replace.replace(/\n$/, '').split('\n').length; k++) found.add(first + k)
    }
    return [defect.id, [...found].sort((a, b) => a - b)]
  }))
}
export async function passes(fn, check) { try { await check(fn); return true } catch { return false } }
