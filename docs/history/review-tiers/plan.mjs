// Writes the session plans. usage: node plan.mjs
import { writeFile } from 'node:fs/promises'
import { FIXTURES } from './lib.mjs'
import { BUNDLES } from './bundles.mjs'
export const COMBOS = [
  ['claude', 'haiku', 'high'], ['claude', 'sonnet', 'medium'], ['claude', 'sonnet', 'high'], ['claude', 'opus', 'medium'], ['claude', 'opus', 'high'], ['claude', 'fable', 'medium'], ['claude', 'fable', 'high'],
  ['codex', 'gpt-6-luna', 'high'], ['codex', 'gpt-6.1-terra', 'medium'], ['codex', 'gpt-6.1-terra', 'high'], ['codex', 'gpt-6.2-sol', 'medium'], ['codex', 'gpt-6.2-sol', 'high'], ['codex', 'gpt-6.3-astra', 'medium'], ['codex', 'gpt-6.3-astra', 'high'],
]
const dir = new URL('./prompts/', import.meta.url).pathname
const jobs = (kind, ids, reps) => {
  const out = []
  // Repetitions outermost and combinations innermost, so every combination advances together.
  for (let rep = 1; rep <= reps; rep++) for (const id of ids) for (const [provider, model, effort] of COMBOS) {
    out.push({ key: `${kind}/${id}/${provider}/${model}/${effort}/${rep}`, kind, fixture: id, provider, model, effort, rep, prompt: `${dir}${kind}-${id}.md` })
  }
  return out
}
const review = jobs('review', [...FIXTURES.map((item) => item.id), ...BUNDLES.map((item) => item.id)], 2)
const code = jobs('code', FIXTURES.map((item) => item.id), 1)
await writeFile('plan-review.json', JSON.stringify(review))
await writeFile('plan-code.json', JSON.stringify(code))
console.log('review', review.length, 'code', code.length)
