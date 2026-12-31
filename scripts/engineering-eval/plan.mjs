// The frozen manifest of one bounded engineering or coordination comparison (maintainer study, not
// part of the published kit). Pure: no clock, provider or file system, so a plan never starts work.
import { createHash } from 'node:crypto'
import { parseRun } from '../../src/spec-format.mjs'

export const SCHEMA_VERSION = 1
export const STUDIES = Object.freeze(['engineering', 'coordination'])

// What each engineering condition adds to the same visible inputs. direct and current are the controls.
export const ENGINEERING_CONDITIONS = Object.freeze({
  'direct': Object.freeze({ method: 'direct', aids: Object.freeze([]) }),
  'current': Object.freeze({ method: 'workflow', aids: Object.freeze([]) }),
  'current-context': Object.freeze({ method: 'workflow', aids: Object.freeze(['context']) }),
  'context-checks': Object.freeze({ method: 'workflow', aids: Object.freeze(['context', 'checks']) }),
  'context-index': Object.freeze({ method: 'workflow', aids: Object.freeze(['context', 'index']) }),
  'context-both': Object.freeze({ method: 'workflow', aids: Object.freeze(['context', 'checks', 'index']) }),
})
const CONTROLS = ['direct', 'current']
// The two conditions of one referral policy differ only in the coordinator.
export const COORDINATION_CONDITIONS = Object.freeze(Object.fromEntries(['ondemand', 'prescribed']
  .flatMap((referral) => ['fast', 'reference'].map((coordinator) => [`${coordinator}-${referral}`, Object.freeze({ coordinator, referral })]))))
export const DEFAULT_IMPLEMENTER = Object.freeze({ tool: 'codex', model: 'astra', effort: 'high' })

// Settings that can be frozen. The free text of `agents` and `agents-route` may name accounts.
const SETTING_KEYS = ['ab-mode', 'agents-efforts', 'agents-min-pace', 'agents-models', 'headless-mcp', 'permission-mode']

const fail = (message) => { throw new Error(`engineering-eval: ${message}`) }
export const isObject = (value) => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))

// Sorted keys, JSON values only: what JSON would drop or rewrite must not vanish from a digest.
export function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return `[${Array.from(value, canonicalJson).join(',')}]`
  if (isObject(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  return fail(`not a JSON value: ${typeof value}`)
}
export const sha256 = (data) => createHash('sha256').update(data).digest('hex')
export const digest = (value) => sha256(canonicalJson(value))
// The digest of shipped files, from { relativePath: text or bytes } that the caller read.
export const filesDigest = (files) => digest(Object.fromEntries(Object.entries(files).map(([name, content]) => [name, sha256(content)])))

export function only(value, keys, what) {
  if (!isObject(value)) fail(`${what} must be an object`)
  const unknown = Object.keys(value).filter((key) => !keys.includes(key))
  if (unknown.length) fail(`${what} has unknown fields: ${unknown.join(', ')}`)
  return value
}
const positive = (value, what) => Number.isSafeInteger(value) && value > 0 ? value : fail(`${what} must be a positive integer`)

export function route(value, what) {
  only(value, ['tool', 'model', 'effort'], what)
  const { tool, model, effort } = value
  if (![tool, model, effort].every((part) => typeof part === 'string') || !parseRun(`${tool}/${model}@${effort}`)) fail(`${what} must name a known tool, a model and an effort`)
  return { tool, model, effort }
}

function freezeKit(kit) {
  only(kit, ['version', 'revision', 'digest'], 'kit')
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(kit.version)) fail('kit.version must be a version number')
  if (!/^[0-9a-f]{7,64}$/.test(kit.revision)) fail('kit.revision must be a commit SHA')
  if (!/^[0-9a-f]{64}$/.test(kit.digest)) fail('kit.digest must be the SHA-256 of the shipped files')
  return { version: kit.version, revision: kit.revision, digest: kit.digest }
}

function freezeBounds(bounds) {
  only(bounds, ['calls', 'elapsedMs', 'fileBytes'], 'bounds')
  return Object.fromEntries(['calls', 'elapsedMs', 'fileBytes'].map((key) => [key, positive(bounds[key], `bounds.${key}`)]))
}

// The policy and desired settings of the current workflow, with its normal routing including extra roles.
function freezeWorkflow(workflow, implementer) {
  if (workflow === undefined) fail('workflow (policy, settings, routing) is required for a workflow condition')
  only(workflow, ['policy', 'settings', 'routing'], 'workflow')
  only(workflow.policy, ['tools', 'switchAt'], 'workflow.policy')
  const { tools, switchAt = null } = workflow.policy
  if (!Array.isArray(tools) || !tools.length || tools.some((tool) => !parseRun(`${tool}/model@low`))) fail('workflow.policy.tools must list known tools')
  if (switchAt !== null && !(positive(switchAt, 'workflow.policy.switchAt') <= 100)) fail('workflow.policy.switchAt must be at most 100')
  const settings = only(workflow.settings ?? {}, SETTING_KEYS, 'workflow.settings')
  for (const [key, value] of Object.entries(settings)) {
    if (typeof value !== 'string' || !/^[\w.:,[\]?-]{1,200}$/.test(value)) fail(`workflow.settings.${key} must be a plain setting value`)
  }
  const routing = workflow.routing ?? {}
  if (!isObject(routing)) fail('workflow.routing must be an object')
  const roles = { worker: implementer }
  for (const [role, pinned] of Object.entries(routing)) {
    if (!/^[a-z][a-z-]*$/.test(role)) fail(`workflow.routing has an invalid role name: ${role}`)
    roles[role] = route(pinned, `workflow.routing.${role}`)
  }
  for (const [role, pinned] of Object.entries(roles)) {
    if (!tools.includes(pinned.tool)) fail(`workflow.policy forbids ${pinned.tool} for ${role}; name a permitted route in workflow.routing`)
  }
  return { policy: { tools: [...tools], switchAt }, settings: { ...settings }, routing: roles }
}

function freezeCases(cases) {
  if (!Array.isArray(cases) || !cases.length) fail('at least one case is required')
  const frozen = cases.map((item) => {
    if (!isObject(item) || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(item.id)) fail('every case needs a slug id')
    if (typeof item.request !== 'string' || !item.request.trim()) fail(`case ${item.id} needs a request`)
    if (item.rubric === undefined || item.rubric === null) fail(`case ${item.id} needs grading rules (rubric)`)
    // The whole case, private material and grading rules included.
    return { id: item.id, digest: digest(item), advice: Object.hasOwn(item, 'advice') ? digest(item.advice) : null }
  })
  if (new Set(frozen.map((item) => item.id)).size !== frozen.length) fail('duplicate case id')
  return frozen
}

function freezeConditions(study, conditions) {
  const known = study === 'engineering' ? ENGINEERING_CONDITIONS : COORDINATION_CONDITIONS
  const list = conditions ?? (study === 'engineering' ? CONTROLS : Object.keys(COORDINATION_CONDITIONS))
  if (!Array.isArray(list) || !list.length) fail('conditions must be a non-empty list')
  const unknown = list.filter((name) => !Object.hasOwn(known, name))
  if (unknown.length) fail(`unknown ${study} condition: ${unknown.join(', ')}`)
  if (new Set(list).size !== list.length) fail('duplicate condition, its trial keys would repeat')
  // Engineering controls run before the treatments. The caller's order holds inside each group.
  return study === 'engineering' ? [...list.filter((name) => CONTROLS.includes(name)), ...list.filter((name) => !CONTROLS.includes(name))] : [...list]
}

export const trialKey = (caseDigest, condition, repetition) => digest([caseDigest, condition, repetition])

export function buildPlan(config, cases) {
  only(config, ['study', 'kit', 'conditions', 'roles', 'workflow', 'repetitions', 'bounds'], 'config')
  const { study } = config
  if (!STUDIES.includes(study)) fail(`study must be ${STUDIES.join(' or ')}`)
  const engineering = study === 'engineering'
  const kit = freezeKit(config.kit), bounds = freezeBounds(config.bounds)
  const repetitions = positive(config.repetitions === undefined ? 1 : config.repetitions, 'repetitions')
  const conditions = freezeConditions(study, config.conditions)
  const frozen = freezeCases(cases)

  let roles, workflow = null, trialFor
  if (engineering) {
    only(config.roles ?? {}, ['implementer'], 'roles')
    roles = { implementer: route(config.roles?.implementer ?? DEFAULT_IMPLEMENTER, 'roles.implementer') }
    if (conditions.some((name) => ENGINEERING_CONDITIONS[name].method === 'workflow')) workflow = freezeWorkflow(config.workflow, roles.implementer)
    trialFor = (condition) => {
      const { method, aids } = ENGINEERING_CONDITIONS[condition]
      const assigned = method === 'direct' ? { worker: roles.implementer } : workflow.routing
      // A permitted but different worker stays visible and out of matched results.
      const difference = digest(assigned.worker) === digest(roles.implementer) ? null : 'worker'
      return { method, aids: [...aids], roles: structuredClone(assigned), stages: [1, 2], difference }
    }
  } else {
    if (config.workflow !== undefined) fail('a coordination study has no workflow settings')
    only(config.roles, ['fast', 'reference', 'expert'], 'roles')
    roles = Object.fromEntries(['fast', 'reference', 'expert'].map((name) => [name, route(config.roles[name], `roles.${name}`)]))
    const unadvised = conditions.some((name) => COORDINATION_CONDITIONS[name].referral === 'prescribed') && frozen.find((item) => item.advice === null)
    if (unadvised) fail(`case ${unadvised.id} has no recorded advice (advice: null records a missing review)`)
    trialFor = (condition, item) => {
      const { coordinator, referral } = COORDINATION_CONDITIONS[condition]
      const prescribed = referral === 'prescribed'
      return { coordinator, referral, roles: { coordinator: { ...roles[coordinator] }, expert: prescribed ? null : { ...roles.expert } },
        advice: prescribed ? item.advice : null, turns: { initial: 1, clarification: 1, expert: prescribed ? 0 : 1, conclusion: 1 }, difference: null }
    }
  }

  const trials = []
  for (let repetition = 1; repetition <= repetitions; repetition++) {
    const shift = (repetition - 1) % conditions.length
    const rotated = [...conditions.slice(shift), ...conditions.slice(0, shift)]
    for (const item of frozen) {
      for (const condition of rotated) {
        trials.push({ key: trialKey(item.digest, condition, repetition), order: trials.length + 1, caseId: item.id, caseDigest: item.digest,
          condition, repetition, ...trialFor(condition, item) })
      }
    }
  }
  if (new Set(trials.map((trial) => trial.key)).size !== trials.length) fail('duplicate trial key')

  const manifest = { schemaVersion: SCHEMA_VERSION, study, kit, cases: frozen.map(({ id, digest }) => ({ id, digest })),
    conditions, repetitions, roles, workflow, bounds,
    shared: engineering ? ['visible-inputs', 'naming-conventions', 'ordinary-search'] : ['visible-inputs', 'expert', 'facts', 'review-policy'], trials }
  return { id: digest(manifest), ...manifest }
}
