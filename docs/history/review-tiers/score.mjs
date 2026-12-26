// Scores review answers against the seeded defects. usage: node score.mjs <out.jsonl>
import { readFile } from 'node:fs/promises'
import { targets } from './bundles.mjs'
// A finding may stand for a defect when it cites one of its lines or words it; without either, the
// nearest defect within one line. Findings and defects are then paired one to one, as many as possible.
export function scoreAnswer(id, proposals) {
  const files = targets(id), names = Object.keys(files)
  const all = names.flatMap((name) => files[name].defects)
  const candidates = proposals.map((proposal) => {
    const text = `${proposal.title} ${proposal.problem} ${proposal.evidence}`
    const where = String(proposal.where ?? '')
    const name = names.find((item) => where.includes(item)) ?? (names.length === 1 ? names[0] : null)
    const file = name ? files[name] : null
    if (!file?.defects.length) return []
    const line = Number(/:(\d+)/.exec(where)?.[1] ?? NaN)
    const near = (defect) => Math.min(...file.lines[defect.id].map((at) => Math.abs(at - line)))
    const strong = file.defects.filter((defect) => near(defect) === 0 || defect.keywords.test(text))
    const list = strong.length ? strong : file.defects.filter((defect) => near(defect) <= 1).sort((a, b) => near(a) - near(b)).slice(0, 1)
    return list.map((defect) => defect.id)
  })
  const owner = new Map()
  const assign = (index, seen) => {
    for (const defect of candidates[index]) {
      if (seen.has(defect)) continue
      seen.add(defect)
      if (!owner.has(defect) || assign(owner.get(defect), seen)) { owner.set(defect, index); return true }
    }
    return false
  }
  const order = candidates.map((list, index) => index).sort((a, b) => candidates[a].length - candidates[b].length)
  for (const index of order) assign(index, new Set())
  // A second finding about a defect that is already paired is a repeat, not an extra one.
  const unmatched = proposals.filter((proposal, index) => !candidates[index].length).map((proposal) => ({ where: proposal.where, title: proposal.title }))
  return { total: all.length, found: [...owner.keys()], missed: all.filter((defect) => !owner.has(defect.id)).map((defect) => defect.id), unmatched }
}
if (process.argv[1]?.endsWith('score.mjs')) {
  const rows = (await readFile(process.argv[2], 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.ok && row.kind === 'review')
  for (const row of rows) {
    const score = scoreAnswer(row.fixture, row.proposals)
    console.log(row.key, 'found', score.found.join(','), '| missed', score.missed.join(','), '| unmatched', score.unmatched.map((p) => `${p.where} ${p.title}`).join(' ; '))
  }
}
