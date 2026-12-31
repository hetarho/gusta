// What an implementing session of one engineering trial is handed (maintainer study, not part of the
// published kit). Pure: every condition starts from the same visible inputs and adds only its own aid.
// snapshot = { caseData, files, released?, index? }: the trial's current files, the owner facts that
// were actually released so far and, for an index condition, an index of exactly those files.
import { initialInputs } from './cases.mjs'
import { ENGINEERING_CONDITIONS, filesDigest } from './plan.mjs'

const fail = (message) => { throw new Error(`engineering-eval: ${message}`) }

const CODE = /\.[cm]?[jt]sx?$/
const DECLARED = /^export\s+(?:default\s+)?(?:async\s+)?(?:function\b\s*\*?|class\b|const\b|let\b|var\b)\s*([A-Za-z_$][\w$]*)/gm
const LISTED = /^export\s*\{([^}]*)\}/gm
const DEFAULT = /^export\s+default\b(?!\s+(?:async\s+)?(?:function\b\s*\*?|class\b)\s*[A-Za-z_$])/gm

export function exportsOf(text) {
  const names = [...text.matchAll(DECLARED)].map((match) => match[1])
  for (const [, list] of text.matchAll(LISTED)) {
    names.push(...list.split(',').map((part) => part.trim().split(/\s+as\s+/).at(-1)).filter(Boolean))
  }
  if ([...text.matchAll(DEFAULT)].length) names.push('default')
  return [...new Set(names)].sort()
}

// The exported names and relative paths of the code in `files`, tied to that exact tree.
export function indexOf(files) {
  return {
    tree: filesDigest(files),
    entries: Object.keys(files).filter((file) => CODE.test(file)).sort().map((file) => ({ path: file, exports: exportsOf(files[file]) })),
  }
}

// The decision lines of the current spec that belong to the case's cited decision families.
function decisionsOf(files, cited) {
  const families = new Set(cited.map((id) => id.replace(/-\d+$/, '')))
  return Object.keys(files).filter((file) => file.endsWith('.md')).sort()
    .flatMap((file) => files[file].split(/\r?\n/))
    .filter((line) => families.has(/^\s*- ([A-Z][A-Z0-9]*)-\d+\b/.exec(line)?.[1]))
}

export function projectInputs(condition, stage, snapshot) {
  const aids = Object.hasOwn(ENGINEERING_CONDITIONS, condition) ? ENGINEERING_CONDITIONS[condition].aids : fail(`unknown engineering condition: ${condition}`)
  if (stage !== 1 && stage !== 2) fail('stages are 1 then 2')
  const { caseData, files, released = [], index = null } = snapshot
  const { coordinator: { request, brief }, project: { naming, evidence } } = initialInputs(caseData)
  const inputs = {
    // The follow-up starts from the files: what described the starting project is not repeated.
    ...(stage === 1
      ? { request, project: brief.project, constraints: brief.constraints, symptom: brief.symptom }
      : { request: caseData.followUp.request, constraints: brief.constraints }),
    naming,
    search: 'Read and search the files as usual.',
  }
  if (aids.includes('context')) {
    inputs.context = {
      decisions: decisionsOf(files, evidence.decisions),
      paths: evidence.paths.filter((file) => Object.hasOwn(files, file)),
      definitions: Object.hasOwn(files, 'README.md') ? [{ path: 'README.md', text: files['README.md'] }] : [],
      ownerFacts: [...released],
    }
  }
  if (aids.includes('checks')) inputs.checks = [...caseData.riskPrompts]
  if (aids.includes('index')) {
    if (index?.tree !== filesDigest(files)) {
      throw Object.assign(new Error('engineering-eval: the code index is missing or older than the files'), { status: 'unavailable' })
    }
    inputs.index = structuredClone(index.entries)
  }
  return inputs
}
