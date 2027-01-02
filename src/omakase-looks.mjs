// The looks at a product of an omakase project (ARCH-59): after a feature landed the participants see the product, and the
// orchestrator settles the rest of the plan. These functions read and change the record that omakase.mjs loads and writes, and
// answer the name of a refusal, or null where they made the change. Every check comes before the first change.
import path from 'node:path'

const iso = (ms) => new Date(ms).toISOString()
const isText = (value) => typeof value === 'string' && value.trim().length > 0
const areTexts = (value) => Array.isArray(value) && value.every(isText)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// What the owner approved, which no look changes.
const APPROVED = ['who', 'instead', 'better']
const CONCEPT = ['purpose', 'vision', 'without']

// A new feature at the end of the record. `revises`: the landed feature that it changes.
export function addFeature(record, { title, want, revises }) {
  const feature = { id: `f${record.features.length + 1}`, cycle: record.cycle, title, want, state: 'planned', reason: null, proposal: null, commit: null, at: null, ...(revises ? { revises } : {}) }
  record.features.push(feature)
  return feature
}

// The look that is open, or the one that would begin now: { id, feature } without `at`. null: none is due. features: those of
// the cycle, in the order in which they begin. mayBegin: whether a look may still begin. A record of before the looks has no
// `looks` until its next feature lands, so that what had landed gets none.
export function lookDue(record, features, mayBegin) {
  const last = features.findLast(({ state }) => ['landed', 'left'].includes(state))
  if (!record.looks || last?.state !== 'landed') return null
  const look = record.looks.find(({ feature }) => feature === last.id)
  if (look) return look.state === 'open' ? look : null
  return mayBegin ? { id: `l${record.looks.length + 1}`, feature: last.id } : null
}

const isAddress = (address) => isText(address) && address.startsWith('/')
const isPicture = (id) => (picture) => isAddress(picture?.path) && Number.isInteger(picture.width) && isText(picture.file)
  && path.posix.dirname(picture.file) === `looks/${id}` && /^[\w-]+\.png$/.test(path.posix.basename(picture.file))
// Only the plan supplies question numbers. The command decides met and cannot supply a failure reason.
export function productTrial(questions, commit, results, reason = null) {
  const failed = (why) => ({ commit, results: [], reason: why })
  if (['no-command', 'no-serve', 'failed', 'time', 'machine'].includes(reason)) return failed(reason)
  if (reason !== null || !Array.isArray(results) || results.length !== questions.length ||
    !results.every((item, index) => (isText(item?.value) || Number.isFinite(item?.value)) &&
      (typeof item.met === 'boolean' || item.met === null && questions[index].by === 'sessions'))) return failed('bad-output')
  return { commit, results: results.map(({ value, met }, question) => ({ question, value, met })), reason: null }
}

// The look begins with its pictures, whose files are relative to the runtime folder. Without one the product was not seen.
// missed: the addresses that could not be shown.
export function beginLook(record, { id, feature }, { pictures = [], missed = [], tried }, at) {
  if (!Array.isArray(pictures) || !pictures.every(isPicture(id)) || !Array.isArray(missed) || !missed.every(isAddress)) return 'value'
  const questions = record.plan.questions
  const evidence = questions?.length ? { tried: productTrial(questions, tried?.commit ?? null, tried?.results, tried ? tried.reason : 'no-serve') } : {}
  record.looks.push({ id, feature, ...evidence, at: iso(at), seen: pictures.length > 0, pictures: pictures.map(({ path, width, file }) => ({ path, width, file })), missed: [...missed], words: [], changes: [], state: 'open', failures: 0 })
  return null
}

// What those who spoke at a look said of the bar (ARCH-71): how many judged, how many said that the product reaches it,
// whether those are more than half, and what stands in the way by the others. An entry without `ready` judged nothing.
export function judgement(words, tried, questions = []) {
  const blocked = questions.length > 0 && tried?.reason !== 'machine' && (tried?.reason !== null ||
    questions.some(({ by }, index) => {
      const result = tried.results[index]
      return result?.question !== index || !(result.met === true || by === 'sessions' && result.met === null)
    }))
  const judged = words.filter(({ ready }) => typeof ready === 'boolean'), ready = judged.filter((word) => word.ready).length
  return { judged: judged.length, ready, blocked, reached: !blocked && ready * 2 > judged.length, gaps: judged.filter((word) => !word.ready).map(({ gap }) => gap) }
}

// The rest of the plan as the orchestrator settles it. features: all that are ahead from now on, in their order, a planned one
// by its id in `feature` and a new one without. dropped: the planned ones that are not built. Each change needs its reason:
// `reason` of a feature, `order` for another order of those that stay, `concept` for `purpose`, `vision` or `without`, which
// may be left out. most: { ahead }. t: the words of the decisions in the owner's language.
export function reshape(record, look, input, { at, most, t }) {
  const { features, dropped = [], order = '', concept = '' } = input
  if (APPROVED.some((key) => input[key] !== undefined && input[key] !== record.plan[key])) return 'approved'
  if (!Array.isArray(features) || !Array.isArray(dropped) || !features.every((entry) => isText(entry?.title) && isText(entry.want))) return 'reshape'
  const mine = record.features.filter(({ cycle }) => cycle === record.cycle), planned = mine.filter(({ state }) => state === 'planned')
  if (features.length > most.ahead) return 'ahead'
  // The building ends only where most of those who judged say that the product reaches the bar.
  const { judged, reached, blocked } = judgement(look.words, look.tried, record.plan.questions)
  if (!features.length && (blocked || judged && !reached)) return 'bar'

  const known = (id) => planned.find((feature) => feature.id === id), landed = (id) => record.features.find((feature) => feature.id === id && feature.state === 'landed')
  const isEdited = ({ feature, title, want }) => known(feature).title !== title.trim() || known(feature).want !== want.trim()
  const stay = features.filter(({ feature }) => feature).map(({ feature }) => feature), named = [...stay, ...dropped.map((entry) => entry?.feature)]
  // Each planned feature is named exactly once.
  if (named.length !== planned.length || !planned.every(({ id }) => named.includes(id))) return 'reshape'
  if (!dropped.every(({ reason }) => isText(reason))) return 'reshape'
  if (!features.every((entry) => entry.feature ? !isEdited(entry) || isText(entry.reason) : isText(entry.reason) && (!entry.revises || landed(entry.revises)))) return 'reshape'
  const moved = stay.find((id, index) => id !== planned.filter((feature) => stay.includes(feature.id))[index].id)
  if (moved && !isText(order)) return 'reshape'
  const changed = CONCEPT.filter((key) => input[key] !== undefined && !same(input[key], record.plan[key] ?? (key === 'purpose' ? '' : [])))
  if (changed.length && !isText(concept)) return 'reshape'
  if (!changed.every((key) => key === 'purpose' ? isText(input.purpose) : areTexts(input[key]) && (key !== 'vision' || input.vision.length))) return 'reshape'

  const decide = (kind, feature, about, choice, reason) => {
    const decision = { id: `d${record.decisions.length + 1}`, at: iso(at), about, choice, reason: reason.trim() }
    record.decisions.push(decision)
    look.changes.push({ kind, feature, reason: decision.reason, decision: decision.id })
  }
  if (changed.length) {
    for (const key of changed) record.plan[key] = structuredClone(input[key])
    record.product.purpose = record.plan.purpose
    const told = { purpose: () => record.plan.purpose, vision: () => record.plan.vision.join(' '),
      without: () => t(`Not built: ${record.plan.without.join(', ') || 'nothing is named'}`, `만들지 않는 것: ${record.plan.without.join(', ') || '없음'}`) }
    decide('concept', null, t('Concept', '콘셉트'), changed.map((key) => told[key]()).join('\n'), concept)
  }
  for (const { feature: id, reason } of dropped) {
    Object.assign(known(id), { state: 'dropped', reason: reason.trim(), at: iso(at) })
    decide('drop', id, record.features.find((feature) => feature.id === id).title, t('Dropped from the plan', '계획에서 뺌'), reason)
  }
  const ahead = features.map(({ feature: id, title, want, revises, reason }) => {
    const next = { title: title.trim(), want: want.trim() }
    if (!id) {
      const feature = addFeature(record, { ...next, revises }), old = revises && landed(revises).title
      decide(revises ? 'revisit' : 'add', feature.id, next.title, revises ? t(`A change of "${old}": ${next.want}`, `"${old}" 기능을 고침: ${next.want}`) : t(`Added to the plan: ${next.want}`, `계획에 더함: ${next.want}`), reason)
      return feature
    }
    const feature = known(id)
    if (feature.title !== next.title || feature.want !== next.want) {
      decide('change', id, feature.title, t(`Changed to "${next.title}": ${next.want}`, `"${next.title}" 기능으로 바꿈: ${next.want}`), reason)
      Object.assign(feature, next)
    }
    return feature
  })
  if (moved) decide('reorder', moved, t('Order of the features', '기능 순서'), ahead.map(({ title }) => title).join(' → '), order)
  // The first planned one is the next that begins.
  record.features = [...record.features.filter((feature) => !ahead.includes(feature)), ...ahead]
  look.state = 'done'
  return null
}

// A session of the look failed. The second time the work goes on without the rest of it.
export function failLook(look, most) {
  look.failures += 1
  if (look.failures >= most) look.state = 'skipped'
}
