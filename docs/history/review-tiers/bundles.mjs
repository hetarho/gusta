// A bundle is one larger submission: several modules, most of them correct, a few seeded defects.
import { FIXTURES, apply, defectLines } from './lib.mjs'
const fixture = (id) => FIXTURES.find((item) => item.id === id)
const plan = {
  b1: { cache: ['cache-3'], duration: [], queue: ['queue-3'], bound: [], versions: [] },
  b2: { intervals: ['intervals-3'], ledger: ['ledger-3'], wrap: [], pages: [], retry: [] },
  b3: { retry: ['retry-2'], router: ['router-2'], csv: [], allocate: [], limiter: [] },
  b4: { limiter: ['limiter-3'], versions: ['versions-3'], order: [], cache: [], ledger: [] },
  b5: { pages: ['pages-2'], allocate: ['allocate-3'], queue: [], intervals: [], csv: [] },
  b6: { csv: ['csv-3'], order: ['order-3'], duration: ['duration-3'], router: [], bound: [] },
  b7: { wrap: [], retry: [], ledger: [], duration: [], order: [] },
}
export const BUNDLES = Object.entries(plan).map(([id, files]) => ({
  id,
  files: Object.entries(files).map(([name, ids]) => {
    const base = fixture(name), defects = base.defects.filter((defect) => ids.includes(defect.id))
    if (defects.length !== ids.length) throw new Error(`unknown defect in ${id}/${name}`)
    const part = { ...base, defects }
    return { name: `${name}.js`, fixture: part, source: defects.reduce((source, defect) => apply(source, defect.edits), base.good), lines: defectLines(part) }
  }),
}))
// What a review prompt of a single fixture or a bundle is scored against: file name -> { defects, lines }.
export function targets(id) {
  const bundle = BUNDLES.find((item) => item.id === id)
  if (bundle) return Object.fromEntries(bundle.files.map((file) => [file.name, { defects: file.fixture.defects, lines: file.lines }]))
  const single = fixture(id)
  return { 'submission.js': { defects: single.defects, lines: defectLines(single) } }
}
