import { gitInput } from './workspace.mjs'
import { missingPaths, pathIndex } from './missing-paths.mjs'
import { parseTaste } from './taste-doc.mjs'
import { metadata, ancestors } from './frontmatter.mjs'
import { readInOrder } from './read-in-order.mjs'
import { checkedArchives, nativeDocuments } from './native.mjs'
import { verificationTiers } from './verification-tiers.mjs'
import { readVerificationPlan } from './verification-plan.mjs'
import { productStage, readScripts, declaredChecks, e2eIssues } from './e2e-policy.mjs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { sections, repeatedSections, tableRows, quoteLine, quoteFields, splitRefs, TASK_ID, TASK_ST, EXPLORE, exploreValue, EXIT_LINE, EFFORTS, RUN, runValue, refValue, isBranch, kitValue, parseKitRef, TASK_KINDS, kindValue, SESSION_TAG, ISO_UTC, INBOX_LINE, parseSsot, references, refId } from './spec-format.mjs'
import { touchesErrors, isTestPath, TASK_BUDGET } from './work-policy.mjs'
import { dependencyErrors, laneErrors, laneValue, unitKey, byId } from './task-graph.mjs'
import { declaredFiles, sharedFiles } from './task-choice.mjs'
import { parseSettings } from './settings.mjs'
import { lintKits, readKits } from './toolkit-doc.mjs'
import { parseReleases } from './release-doc.mjs'

const DOMAIN_ID = /^[A-Z]{2,6}$/
const DOC_ST = /^(open|ready|converted)@\d{6}$/ // ideation · review
const IDEATION_SECTIONS = ['vision', 'explored', 'shape', 'domains', 'open']
const IDEATION_DOMAIN = /^-\s+(?:\[(o|x|\?)\]\s+)?([A-Z]{2,6}):\s+\S/
// gusta-sketch의 단계 기록: stage = 마지막으로 끝냈거나 건너뛴 단계(0 = 아직 없음), views(2단계)·prototype(3단계)은 [o] 남김 / [x] 버림.
// 다음 단계의 절에는 그 단계에서 지금까지 정한 것이 들어 있다(멈출 때마다 저장).
const IDEATION_STAGES = ['views', 'prototype']
const IDEATION_KEPT = /^-\s+\[(o|x)\]\s+([^\s:]+):\s+\S/
const VIEW_FILE = /\.(html|css|svg)$/
const FINDING_LINE = /^-\s+F(\d+)\s+\[(o|x|\?)\]\s+P[123]\s+\S/
const LEVELS = new Set(['expert', 'mid', 'novice', '?'])
const SSOT_SECTIONS = ['decisions', 'flow', 'constraints', 'chg']
const SSOT_REQUIRED = ['decisions', 'chg']
const TOP_BULLET = /^-\s+\S/
const SUB_LINE = /^\s+-\s+\S/
const TABLE_ROW = /^\s*\|/

// 의미 품질 신호(검토 후보). 구조 위반이 아니라 gusta-doc-review가 판단할 거리다 — 임계값은 신호일 뿐
// 자동 교정 기준이 아니고, 줄을 합치면 오히려 더 걸리도록 '한 줄' 길이만 센다.
const DECISION_LINE_MAX = 700
const DOT_GROUP_MAX = 2 // ' · ' 묶음이 3개 이상이면 여러 정책이 붙은 신호
const REASON_MAX = 1 // ' ← ' 가 2개면 결정도 2개
const CHG_LINE_MAX = 400
const TRACE_PATTERNS = [
  /\bas\s+(?:the\s+user\s+|you\s+|we\s+)?(?:asked|requested|discussed|agreed)\b/i,
  /\bwe\s+(?:decided|agreed|chose)\b/i,
  /\bowner\s+(?:decision|decided|kept|chose|picked|approved)\b/i,
  /\bper\s+(?:the\s+)?(?:owner|user)(?:'s)?\s+(?:request|decision)\b/i,
  /\bfor\s+historical\s+reasons\b/i,
]
const FILLER_PATTERNS = [
  /\bobviously\b/i,
  /\bof\s+course\b/i,
  /\bneedless\s+to\s+say\b/i,
  /\bit\s+is\s+worth\s+noting\b/i,
  /\bnote\s+that\b/i,
  /\bas\s+we\s+all\s+know\b/i,
  /\bsimply\s+put\b/i,
  /\bin\s+other\s+words\b/i,
  /\bbasically\b/i,
]
const ISO_DATE = /\b(?:19|20)\d{2}-\d{2}-\d{2}\b/

function withoutCode(text) {
  return text.replace(/`[^`]*`/g, ' ')
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1
}

// 결정 라인 하나(또는 flow·constraints 한 줄)에서 찾을 수 있는 의미 신호를 모은다.
function proseHints(line) {
  const hints = []
  const text = withoutCode(line)
  for (const pattern of TRACE_PATTERNS) {
    const found = text.match(pattern)
    if (found) {
      hints.push(`과거 경위 표현: "${found[0].trim()}" — 현재 동작과 무관하면 지웁니다`)
      break
    }
  }
  const date = text.match(ISO_DATE)
  if (date) {
    hints.push(`날짜 ${date[0]} — FORMAT 날짜는 YYMMDD이고, 결정 안의 날짜는 측정 출처(measured YYMMDD)만 남깁니다`)
  }
  for (const pattern of FILLER_PATTERNS) {
    const found = text.match(pattern)
    if (found) {
      hints.push(`군더더기 표현: "${found[0].trim()}"`)
      break
    }
  }
  return hints
}

// 결정 '한 줄'의 구조 신호. 하위 항목으로 펴면 사라지고, 줄을 합치면 더 강해진다.
function decisionShapeHints(headLine) {
  const hints = []
  const text = headLine.trimEnd()
  if (text.length > DECISION_LINE_MAX) {
    hints.push(
      `결정 라인이 ${text.length}자입니다 — 조건·예외를 하위 항목이나 표로 펴거나, 따로 바뀌는 정책이면 나눕니다`,
    )
  }
  const dots = countOccurrences(text, ' · ')
  if (dots > DOT_GROUP_MAX) {
    hints.push(`한 줄에 ' · ' 묶음이 ${dots + 1}개입니다 — 독립적으로 바뀌는 정책이 섞였는지 봅니다`)
  }
  const reasons = countOccurrences(text, ' ← ')
  if (reasons > REASON_MAX) {
    hints.push(`한 줄에 ← 이유가 ${reasons}개입니다 — 이유가 둘이면 결정도 둘입니다`)
  }
  return hints
}

async function readIfExists(filePath) {
  try {
    return await readFile(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

async function listIfExists(dirPath, options) {
  try {
    return await readdir(dirPath, options)
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

function cfgValues(lines = []) {
  const map = new Map()
  for (const line of lines) {
    const match = line.match(/^-\s+([\w-]+):\s*([^#]*)/)
    if (match) map.set(match[1], match[2].trim())
  }
  return map
}

const repeatedErrors = (content, where) => repeatedSections(content).map((name) => `${where}에 ## ${name} 섹션이 여러 번 있습니다 — 하나로 합치세요.`)

// views·prototype 줄: [o] 남긴 것은 → 대상, [x] 버린 것은 ← 이유. 남긴 대상들을 돌려준다.
function keptLines({ lines = [], section, file, errors }) {
  const kept = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || ['-', '- -'].includes(trimmed)) continue
    const entry = trimmed.match(IDEATION_KEPT)
    if (!entry) errors.push(`${file}: ${section} 줄 형식 오류: "${trimmed.slice(0, 60)}" (- [o] name: summary → target | - [x] name: summary ← reason)`)
    else if (entry[1] === 'x' && !/←\s*\S/.test(trimmed)) errors.push(`${file}: ${section}의 [x] ${entry[2]}에 버린 이유(←)가 없습니다.`)
    else if (entry[1] === 'o') kept.push({ name: entry[2], target: trimmed.match(/→\s*(\S+)$/)?.[1] ?? null })
  }
  return kept
}

// folder: ideation/<slug>/ 안 파일의 상대 경로(없으면 null). 남긴 화면 파일은 활성 문서일 때만 확인한다 —
// 전환하면 폴더째 지운다. 2단계를 끝내기 전의 폴더에는 고르는 중인 초안이 함께 있다.
export function ideationChecks({ content, file, slug, archived, folder = null, ssotInfo, errors, warnings }) {
  const fields = quoteFields(quoteLine(content) ?? '')
  const st = fields.get('st')
  const converted = /^converted@\d{6}$/.test(st ?? '')
  if (!DOC_ST.test(st ?? '')) errors.push(`${file}: st 형식 오류: ${st ?? '(없음)'} (open|ready|converted@날짜)`)
  if (archived && !converted) errors.push(`${file}: 아카이브된 ideation의 st가 converted@가 아닙니다.`)
  if (!archived && converted) warnings.push(`${file}: converted 문서는 반영 범위 확인 후 ideation/done/으로 이동하고 STATE 행을 제거하세요.`)
  const parts = sections(content)
  for (const name of IDEATION_SECTIONS) {
    if (!parts.has(name)) errors.push(`${file}: ## ${name} 섹션이 없습니다.`)
  }
  // stage 없음 = 단계 기록 이전 문서(1단계).
  const stage = fields.get('stage')
  if (stage !== undefined && !/^[0-3]$/.test(stage)) errors.push(`${file}: stage 형식 오류: ${stage} (0|1|2|3 — 마지막으로 끝냈거나 건너뛴 단계)`)
  const reached = /^[0-3]$/.test(stage ?? '') ? Number(stage) : 1
  const kept = {}
  for (const name of IDEATION_STAGES) kept[name] = keptLines({ lines: parts.get(name), section: name, file, errors })
  const shown = new Set()
  for (const { name, target } of kept.views) {
    const view = target?.startsWith(`${slug}/`) ? target.slice(slug.length + 1) : null
    if (!view || !/^\w[\w.-]*\.html$/.test(view)) errors.push(`${file}: views의 [o] ${name} 파일 경로 오류: ${target ?? '(없음)'} (→ ${slug}/<name>.html)`)
    else if (!archived && !converted && !folder?.has(view)) errors.push(`${file}: views의 [o] ${name} 파일 ideation/${target}이 없습니다.`)
    else shown.add(view)
  }
  if (!archived && !converted && reached >= 2) for (const view of folder ?? []) {
    if (view.endsWith('.html') && !shown.has(view)) warnings.push(`ideation/${slug}/${view}: views의 [o] 줄이 가리키지 않는 화면입니다 — 버린 화면이면 지웁니다.`)
  }
  for (const { name, target } of kept.prototype) {
    if (!isBranch(target)) errors.push(`${file}: prototype의 [o] ${name} 브랜치 형식 오류: ${target ?? '(없음)'} (→ sketch/<slug>)`)
  }
  if (kept.prototype.length > 1) errors.push(`${file}: prototype의 [o]는 하나뿐입니다 (${kept.prototype.length}개).`)
  let adopted = 0, unmapped = 0
  for (const line of parts.get('domains') ?? []) {
    if (!line.trim() || ['-', '- -'].includes(line.trim())) continue
    const domain = line.match(IDEATION_DOMAIN)
    if (!domain) {
      errors.push(`${file}: domains 줄 형식 오류: "${line.trim().slice(0, 60)}" (- [o|x|?] ID: summary)`)
      continue
    }
    const status = domain[1] ?? 'o' // Legacy unmarked domains were adopted scope.
    if (status === 'x' && !/←\s*\S/.test(line)) errors.push(`${file}: [x] 도메인 ${domain[2]}에 제외 이유(←)가 없습니다.`)
    const refs = [...line.matchAll(/→([A-Z]{2,6})(?![\w-])/g)].map((match) => match[1])
    // Archived mappings describe completion-time history, not today's domain set.
    if (!archived) for (const ref of refs) {
      if (!ssotInfo.get(ref)?.doc) errors.push(`${file}: 매핑 →${ref}의 SSOT가 없습니다.`)
    }
    if (status === 'o') {
      adopted += 1
      if (refs.length === 0) unmapped += 1
    }
  }
  if (converted) {
    // Nothing adopted is an idea dropped whole: it closes at once, as long as explored adopted nothing either.
    if (adopted === 0 && (parts.get('explored') ?? []).some((line) => /^\s*-\s+\[o\]/.test(line))) {
      errors.push(`${file}: converted인데 채택한 domains가 없습니다 — explored의 [o]를 domains에 매핑하거나, 전부 폐기면 이유와 함께 [x]로 두세요.`)
    }
    if (unmapped > 0) errors.push(`${file}: converted인데 SSOT 매핑 없는 채택 도메인이 ${unmapped}개 있습니다.`)
    if (['explored', 'domains'].some((name) => (parts.get(name) ?? []).some((line) => /^\s*-\s+\[\?\]/.test(line)))) {
      errors.push(`${file}: converted인데 [?] 미정 항목이 남아 있습니다 — 해결하거나 별도 활성 ideation으로 분리하세요.`)
    }
    if ((parts.get('open') ?? []).some((line) => line.trim() && !['-', '- -'].includes(line.trim()))) {
      errors.push(`${file}: converted인데 ## open 질문이 남아 있습니다 — 질문이 없으면 '- -'로 비우세요.`)
    }
  }
  return st
}

// References between decisions (FORMAT reference notation). A typed reference (→! →= →~) is an
// explicit contract, so a broken one is an error; an unclassified one predates the kinds, so a
// broken one is a warning and the count of them is a review hint, never a reason to guess kinds.
function referenceChecks({ ssotInfo, cfg, format, errors, warnings, reviewHints }) {
  let unclassified = 0
  let typed = 0
  const canonical = new Map()
  for (const [id, info] of ssotInfo) {
    const check = (text, from) => {
      for (const ref of references(text)) {
        const target = refId(ref)
        if (target === from) continue
        const owner = ssotInfo.get(ref.domain)?.doc
        const where = `ssot/${id}.md ${from}`
        if (ref.kind === 'unclassified') {
          if (!owner) continue // not a domain ID at all (UTF-8, SHA-256)
          if (!ref.mention) unclassified += 1
          if (ref.number !== null && !owner.decisions.has(target)) warnings.push(`${where}: 참조 ${ref.raw}의 대상 ${target}가 없습니다.`)
          continue
        }
        typed += 1
        if (!owner) { errors.push(`${where}: ${ref.raw} — 도메인 ${ref.domain}이 STATE ssot 표에 없습니다.`); continue }
        if (ref.number === null) continue
        const decision = owner.decisions.get(target)
        if (!decision) { errors.push(`${where}: ${ref.raw} — 결정 ${target}가 없습니다.`); continue }
        if (ref.kind === 'canonical' && decision.status !== 'decided') warnings.push(`${where}: 정본 위임 ${ref.raw}의 대상이 [o]가 아닙니다 — 지금 유효한 규칙을 가진 결정을 가리키세요.`)
        if (ref.kind === 'requires' && decision.status === 'rejected') warnings.push(`${where}: 필수 의존 ${ref.raw}의 대상이 [x]입니다.`)
        if (ref.kind === 'canonical' && /-\d+$/.test(from)) canonical.set(from, [...(canonical.get(from) ?? []), target])
      }
    }
    if (!info.doc) continue
    for (const block of info.doc.decisions.values()) check(block.text, block.id)
    for (const name of ['flow', 'constraints']) if (info.doc.sections.get(name)?.text) check(info.doc.sections.get(name).text, name)
  }
  // A canonical owner that delegates back to its delegator owns nothing.
  const reported = new Set()
  for (const start of canonical.keys()) {
    const trail = [start]
    for (let next = canonical.get(start)?.[0]; next && canonical.has(next); next = canonical.get(next)[0]) {
      if (trail.includes(next)) {
        const cycle = trail.slice(trail.indexOf(next))
        const key = [...cycle].sort().join(' ')
        if (!reported.has(key)) { reported.add(key); warnings.push(`정본 위임이 순환합니다: ${[...cycle, next].join(' →= ')} — 규칙을 가진 쪽 하나만 정본으로 두세요.`) }
        break
      }
      trail.push(next)
    }
  }
  if (typed > 0 && format !== null && !format.includes('→!')) {
    warnings.push('spec/FORMAT.md에 참조 구분(→! →= →~) 정의가 없습니다 — 패키지 FORMAT의 reference 줄을 옮기세요(README 기존 프로젝트 이관).')
  }
  if (unclassified > 0) {
    reviewHints.push(`미분류 참조(→ID) ${unclassified}개 — brief는 이것을 1단계만 따라갑니다. 결정을 쓰거나 고칠 때 문장으로 판단해 필수(→!)·정본(→=)·관련(→~)으로 적고, 추측으로 일괄 바꾸지 않습니다.`)
  }
  // cfg brief: the scope of a task brief (absent ⇒ domain).
  if (cfg.has('brief') && !['domain', 'cited'].includes(cfg.get('brief'))) errors.push(`cfg brief 값이 잘못됐습니다: ${cfg.get('brief') || '(빈 값)'} (domain|cited)`)
  // cfg always: the global rules every task brief carries (absent ⇒ every ARCH decision).
  if (cfg.has('always')) {
    for (const token of splitRefs(cfg.get('always'))) {
      const decision = token.match(/^([A-Z]{2,6})-(\d+)$/)
      const found = decision ? ssotInfo.get(decision[1])?.doc?.decisions.get(token) : ssotInfo.has(token)
      if (!found) errors.push(`cfg always의 ${token}가 없습니다 (결정 ID | 도메인 | -).`)
      else if (decision && found.status === 'rejected') warnings.push(`cfg always의 ${token}가 [x]입니다 — 전역 규칙에서 빼세요.`)
    }
  }
}

// FORMAT "renamed SSOT domain": old ID → { id, rev }, the document it names now and the last rev
// written under it. An ID some document has now, or two had, is refused: it would name two documents.
function renamedDomains({ ssotInfo, ssotIds, errors }) {
  const renamed = new Map()
  for (const [id, { rev, doc }] of ssotInfo) for (const was of doc.was) {
    const where = `ssot/${id}.md: 인용줄 was:${was.raw}`
    if (!was.id) errors.push(`${where} 형식 오류 (was:<OLD>@<rev>)`)
    else if (ssotIds.has(was.id) || renamed.has(was.id)) errors.push(`${where} — 지금 있는 도메인이거나 다른 문서의 옛 ID입니다. 옛 ID 하나는 문서 하나만 가리킵니다.`)
    else {
      if (was.rev > rev) errors.push(`${where} — 현재 rev(r${rev})보다 큽니다.`)
      renamed.set(was.id, { id, rev: was.rev })
    }
  }
  return renamed
}

// The old IDs a document still cites: `STORE-3`, `→STORE`, `STORE@2`, and `named`, the domains its
// structure names alone (a table cell, a title). As in every reference, code spans are not read.
function citedAs(old, { text, named = [] }) {
  const revs = text.replace(/`[^`\n]*`/g, ' ').match(new RegExp(`(?<![A-Za-z0-9_])${old}@\\d+`, 'g')) ?? []
  return [...new Set([...named.filter((id) => id === old), ...references(text).filter((ref) => ref.domain === old).map(refId), ...revs])]
}

// Live documents cite the new ID; `live` holds them. Of chg, only the renamed document's own lines
// after the noted rev count: another document's revs do not tell whether a line is older than the rename.
function renameChecks({ renamed, ssotInfo, live, warnings }) {
  for (const [old, { id, rev }] of renamed) {
    const later = (ssotInfo.get(id).doc.sections.get('chg')?.text ?? '').split('\n').filter((line) => Number(line.match(/^-\s+r(\d+)\b/)?.[1]) > rev)
    for (const entry of [...live, { file: `ssot/${id}.md chg`, text: later.join('\n') }]) {
      const cited = citedAs(old, entry)
      if (cited.length) warnings.push(`${entry.file}: 이름을 바꾼 도메인을 옛 ID로 인용합니다: ${cited.slice(0, 5).join(' ')}${cited.length > 5 ? ` 외 ${cited.length - 5}개` : ''} — 새 ID: ${id} (번호는 그대로)`)
    }
  }
}

// Two units (a lane, or a task without one) that declare one file and may run at the same time
// (ARCH-54). A unit starts only after its outside deps are integrated, so a dependency path between
// the units, either way and through others, puts them in order. touches: open task ID → declared files.
function unorderedOverlaps({ touches, lanes, graph }) {
  const unitOf = (id) => unitKey(id, lanes.get(id))
  const units = new Map()
  for (const id of [...touches.keys()].sort(byId)) units.set(unitOf(id), [...(units.get(unitOf(id)) ?? []), id])
  const waitsFor = new Map()
  for (const [id, deps] of graph) waitsFor.set(unitOf(id), [...(waitsFor.get(unitOf(id)) ?? []), ...deps.map(unitOf)])
  const reached = new Map([...units.keys()].map((unit) => {
    const seen = new Set([unit])
    for (const next of seen) for (const dep of waitsFor.get(next) ?? []) seen.add(dep)
    return [unit, seen]
  }))
  const filesOf = (ids) => ids.flatMap((id) => touches.get(id) ?? [])
  const hints = []
  const entries = [...units]
  for (const [index, [left, leftIds]] of entries.entries()) {
    for (const [right, rightIds] of entries.slice(index + 1)) {
      if (reached.get(left).has(right) || reached.get(right).has(left)) continue
      const files = sharedFiles(filesOf(leftIds), filesOf(rightIds))
      if (!files.length) continue
      const name = (unit, ids) => {
        const sharing = ids.filter((id) => sharedFiles(touches.get(id), files).length).join(' ')
        return unit.startsWith('lane:') ? `${unit} (${sharing})` : sharing
      }
      hints.push(`${name(left, leftIds)} ↔ ${name(right, rightIds)}: dep 없이 같은 파일을 적었습니다: ${files.join(' ')} — 한 lane에 두거나 dep으로 순서를 정합니다(gusta-create-task 3절).`)
    }
  }
  return hints
}

async function missingPathWarnings(root, ssotInfo, openTouches) {
  let files
  try {
    files = await gitInput(root, ['ls-files', '-z'], '')
  } catch (error) {
    if (error.code === 'ENOENT' || (error.code === 128 && error.stderr.includes('not a git repository'))) return []
    throw error
  }
  const tracked = pathIndex(files.toString().split('\0'))
  const planned = new Set([...openTouches.values()].flat())
  const warnings = []
  for (const { doc } of ssotInfo.values()) {
    for (const block of doc.decisions.values()) {
      if (block.status !== 'decided') continue
      for (const file of missingPaths(block.text, tracked)) {
        if (!planned.has(file)) warnings.push(`${block.id}: ${file} 파일이 없습니다. 구현 세션에 전달하기 전에 기획자가 결정을 수정하거나 삭제하세요.`)
      }
    }
  }
  return warnings
}

export async function lintSpec({ targetRoot, readSource } = {}) {
  const specRoot = path.join(path.resolve(targetRoot ?? process.cwd()), 'spec')
  const errors = []
  const warnings = []
  const reviewHints = []
  const counts = { ssot: 0, tasks: 0, done: 0 }

  const state = await readIfExists(path.join(specRoot, 'STATE.md'))
  if (state === null) {
    errors.push('spec/STATE.md가 없습니다 — gusta-create-architecture로 부트스트랩하세요.')
    return { ok: false, errors, warnings, reviewHints, counts }
  }
  const format = await readIfExists(path.join(specRoot, 'FORMAT.md'))
  if (format === null) {
    errors.push('spec/FORMAT.md가 없습니다.')
  }

  // Session coordination (active·inbox·unlanded·log) lives in SESSIONS.md on the coordination
  // branch, outside this tree: the CLI validates it when it writes, and lint never reads it — its
  // refs may name tasks and decisions another worktree has not landed here. A STATE that still
  // carries active·inbox·log (before `gusta migrate`) is checked below by the rules it always had,
  // with no new warning: integration requires a warning-free spec, and migrate reports the move.
  function checkHeader(text, kind, file) {
    const header = metadata(text, kind)
    for (const message of header.errors) errors.push(file + ': ' + message)
    return header
  }
  checkHeader(state, 'state', 'STATE.md')
  const taste = await readIfExists(path.join(specRoot, 'TASTE.md'))
  if (taste !== null) {
    try { parseTaste(taste) } catch (error) { errors.push('TASTE.md: ' + error.message) }
  }
  if (format) checkHeader(format, 'format', 'FORMAT.md')
  const parents = new Map()
  const stateSections = sections(state)
  errors.push(...repeatedErrors(state, 'STATE.md'))
  for (const name of ['cfg', 'ssot', 'tasks', 'next']) {
    if (!stateSections.has(name)) errors.push(`STATE.md에 ## ${name} 섹션이 없습니다.`)
  }

  const cfg = cfgValues(stateSections.get('cfg'))
  const level = cfg.get('level')
  if (!level) errors.push('STATE cfg에 level이 없습니다.')
  else if (!LEVELS.has(level)) errors.push(`cfg level 값이 잘못됐습니다: ${level} (expert|mid|novice|?)`)
  else if (level === '?') warnings.push('cfg level이 ?입니다 — gusta-create-architecture 캘리브레이션 미완.')
  const push = cfg.get('push')
  if (push !== undefined && !['-', '?'].includes(push) && !/^[A-Za-z0-9._/-]+$/.test(push)) {
    errors.push(`cfg push 값이 잘못됐습니다: ${push || '(빈 값)'} (브랜치 이름|-|?)`)
  }
  // Legacy cfg push/plan stay readable (no warning: integration requires a warning-free spec);
  // vibe status/settings report them as `legacy` and migrate moves them.

  // ssot
  const ssotRows = tableRows(stateSections.get('ssot'))
  const ssotIds = new Set(ssotRows.map((row) => row[0]))
  const ssotInfo = new Map()
  const live = [] // the documents that state what holds now: { file, text, named }
  const ssotFiles = [...ssotIds].filter(id => DOMAIN_ID.test(id)).map(id => `${id}.md`)
  const ssotDocs = await nativeDocuments(path.join(specRoot, 'ssot'), ssotFiles)
  for (const row of ssotRows) {
    const [id, revText, taskedText, pending, openText] = row
    if (!DOMAIN_ID.test(id ?? '')) {
      errors.push(`ssot id 형식 오류: ${id} (대문자 2-6자)`)
      continue
    }
    const rev = Number(revText)
    const tasked = Number(taskedText)
    if (!Number.isInteger(rev) || rev < 1) errors.push(`${id}: rev가 올바르지 않습니다: ${revText}`)
    if (!Number.isInteger(tasked) || tasked < 0) errors.push(`${id}: tasked가 올바르지 않습니다: ${taskedText}`)
    if (Number.isInteger(rev) && Number.isInteger(tasked)) {
      if (tasked > rev) errors.push(`${id}: tasked(${tasked}) > rev(${rev}) — 있을 수 없는 상태입니다.`)
      else if (tasked === 0 && pending !== 'all') warnings.push(`${id}: tasked=0이면 pending은 all이어야 합니다 (현재: ${pending || '(빈 칸)'})`)
      else if (tasked === rev && tasked > 0 && pending !== '-') warnings.push(`${id}: tasked=rev인데 pending이 '-'가 아닙니다: ${pending}`)
      else if (tasked > 0 && tasked < rev && (!pending || pending === '-')) warnings.push(`${id}: tasked<rev인데 pending 요약이 없습니다.`)
    }
    if (row.length < 5) warnings.push(`${id}: ssot 행에 [?] 열이 없습니다.`)

    const content = ssotDocs?.get(`${id}.md`) ?? await readIfExists(path.join(specRoot, 'ssot', `${id}.md`))
    if (content === null) {
      errors.push(`ssot/${id}.md 파일이 없습니다.`)
      continue
    }
    // A review hint, never an error: undeclared tiers are inferred (task: package.json fast scripts), and
    // whether a check moves between tiers is the project's policy (gusta-update rule comparison).
    let tiers = null
    if (id === 'ARCH') {
      try {
        tiers = verificationTiers(content)
        if (tiers.planFile) tiers.plan = await readVerificationPlan(path.dirname(specRoot), tiers.planFile, readSource ? { readSource } : {})
      } catch (error) { errors.push(`ssot/ARCH.md: ${error.message}`) }
    }
    // Consistency, never structure: the verification decision (or its plan) lists a command the E2E
    // policy does not run as declared — any E2E before production (an undeclared stage counts as
    // before), and a task-tier one at any stage. One warning names them and the fix; the spec still lands.
    if (id === 'ARCH' && tiers) {
      const stage = productStage(content), where = `검증 결정${tiers.plan ? `의 검사 계획(${tiers.planFile})` : ''}`
      const listed = e2eIssues({ stage, scripts: await readScripts(path.dirname(specRoot), readSource ? { readSource } : {}), checks: declaredChecks(tiers) }).filter((issue) => issue.level === 'warning')
      const names = listed.map((issue) => `${issue.tier} \`${issue.command}\`(${issue.runner}${issue.split ? ', 다른 검사와 섞임 — E2E만 분리' : ''})`).join(', ')
      if (listed.length) warnings.push(stage === 'production' ? `ssot/ARCH.md: task 단계는 어느 제품 단계에서도 E2E를 실행하지 않는데 ${where}이 task 단계에 E2E 명령을 나열합니다: ${names} — CI 단계로 옮기세요(/gusta update).`
        : stage === 'undeclared' ? `ssot/ARCH.md: 제품 단계가 선언되지 않아 production 이전으로 취급합니다(자동 E2E 없음). ${where}이 E2E 명령을 나열합니다: ${names} — ARCH 제품 지원 결정에 제품 단계를 선언하고 검증 결정과 검사 계획에서 E2E를 빼세요(/gusta update).`
        : `ssot/ARCH.md: 제품 단계 ${stage}에는 자동 E2E가 없는데 ${where}이 E2E 명령을 나열합니다: ${names} — 검증 결정과 검사 계획에서 E2E를 빼세요(/gusta update).`)
    }
    if (tiers?.decision && !tiers.declared) reviewHints.push(`ssot/ARCH.md: [o] 검증 결정(${tiers.decision})에 task / batch / CI 검증 단계 선언이 ${tiers.partial ? '일부만 있습니다' : '없습니다'} — 단계를 모두 명시하고 1분 넘는 결정론적 검사는 batch에 두는 개정 후보입니다. E2E는 로컬 단계(task·batch)에 두지 않습니다(gusta-update 규칙 대조).`)
    const quote = quoteLine(content)
    const revMatch = quote?.match(/^r(\d+)\b/)
    if (!revMatch) errors.push(`ssot/${id}.md 인용줄이 'rN | 목적' 형식이 아닙니다.`)
    else if (Number.isInteger(rev) && Number(revMatch[1]) !== rev) {
      errors.push(`ssot/${id}.md의 rev(r${revMatch[1]})와 STATE rev(${rev})가 다릅니다.`)
    }

    // skeleton: fixed sections only, in order. 결정은 '결정 블록'(머리줄 + 들여쓴 하위 줄·표)이다.
    const ssotSections = sections(content)
    errors.push(...repeatedErrors(content, `ssot/${id}.md`))
    for (const name of SSOT_REQUIRED) {
      if (!ssotSections.has(name)) errors.push(`ssot/${id}.md에 ## ${name} 섹션이 없습니다.`)
    }
    let lastIndex = -1
    for (const [name, lines] of ssotSections) {
      const index = SSOT_SECTIONS.indexOf(name)
      if (index === -1) {
        errors.push(`ssot/${id}.md에 FORMAT 골격 밖 섹션이 있습니다: ## ${name} — 결정이면 decisions로 흡수하고, 아니면 삭제하세요.`)
        continue
      }
      if (index < lastIndex) warnings.push(`ssot/${id}.md 섹션 순서가 골격과 다릅니다: ## ${name}`)
      lastIndex = index
      let sawTopBullet = false
      for (const line of lines) {
        const trimmed = line.trim()
        if (trimmed === '') continue
        if (TOP_BULLET.test(line)) {
          sawTopBullet = true
          continue
        }
        if (name === 'chg') {
          warnings.push(`ssot/${id}.md chg에 불릿이 아닌 줄이 있습니다: "${trimmed.slice(0, 60)}"`)
          continue
        }
        if (SUB_LINE.test(line) || TABLE_ROW.test(line)) {
          if (!sawTopBullet) {
            errors.push(
              `ssot/${id}.md ${name}: 상위 항목 없이 시작하는 하위 줄이 있습니다: "${trimmed.slice(0, 60)}"`,
            )
          }
          continue
        }
        warnings.push(`ssot/${id}.md ${name}에 불릿이 아닌 산문 줄이 있습니다: "${trimmed.slice(0, 60)}"`)
      }
    }

    // 결정 블록으로 묶기: 들여쓴 하위 줄·표는 바로 위 결정의 일부다(고유 번호를 갖지 않는다).
    const blocks = []
    for (const line of ssotSections.get('decisions') ?? []) {
      if (line.trim() === '') continue
      if (TOP_BULLET.test(line)) {
        blocks.push({ head: line.trimEnd(), subs: [] })
        continue
      }
      if (blocks.length > 0) blocks.at(-1).subs.push(line.trimEnd())
    }

    const decisions = new Set()
    let openCount = 0
    if (blocks.length === 0) warnings.push(`ssot/${id}.md의 decisions 섹션이 비어 있습니다.`)
    for (const block of blocks) {
      const trimmed = block.head.trim()
      const decision = trimmed.match(/^-\s+([A-Z]{2,6})-(\d+)\s+\[(o|x|\?)\]\s+\S/)
      if (!decision) {
        errors.push(`ssot/${id}.md 결정 라인 형식 오류: "${trimmed.slice(0, 60)}"`)
        continue
      }
      if (decision[1] !== id) errors.push(`ssot/${id}.md에 다른 도메인의 결정이 있습니다: ${decision[1]}-${decision[2]}`)
      const number = Number(decision[2])
      if (decisions.has(number)) errors.push(`ssot/${id}.md 결정 번호 중복: ${id}-${number}`)
      decisions.add(number)
      if (decision[3] === '?') openCount += 1

      const label = `ssot/${id}.md ${decision[1]}-${decision[2]}`
      for (const hint of decisionShapeHints(block.head)) reviewHints.push(`${label}: ${hint}`)
      for (const hint of proseHints(block.head)) reviewHints.push(`${label}: ${hint}`)
      for (const sub of block.subs) {
        for (const hint of proseHints(sub)) reviewHints.push(`${label}: ${hint}`)
      }
    }
    for (const name of ['flow', 'constraints']) {
      for (const line of ssotSections.get(name) ?? []) {
        if (line.trim() === '') continue
        for (const hint of proseHints(line)) reviewHints.push(`ssot/${id}.md ${name}: ${hint}`)
      }
    }
    if (row.length >= 5 && openText !== '' && Number(openText) !== openCount) {
      warnings.push(`${id}: STATE [?] 열(${openText})과 실제 미정 결정 수(${openCount})가 다릅니다.`)
    }

    const chgRevs = new Set()
    for (const chgLine of ssotSections.get('chg') ?? []) {
      const trimmed = chgLine.trim()
      if (!trimmed.startsWith('- r')) continue
      const covered = trimmed.match(/^-\s+r(\d+)\b/)
      if (covered) chgRevs.add(Number(covered[1]))
      if (/[A-Z]{2,6}-\d+✎/.test(trimmed) && !trimmed.includes('→')) {
        warnings.push(`ssot/${id}.md chg: ✎ 항목에 이전 값(old→new)이 없습니다: "${trimmed.slice(0, 60)}"`)
      }
      if (trimmed.length > CHG_LINE_MAX) {
        const where = covered ? `chg r${covered[1]}` : 'chg'
        reviewHints.push(
          `ssot/${id}.md ${where}: 요약이 ${trimmed.length}자입니다 — 결정 표기와 old→new만 남깁니다`,
        )
      }
    }
    const doc = parseSsot(content)
    const header = checkHeader(content, 'ssot', 'ssot/' + id + '.md')
    parents.set(id, header.parent)
    if (id === 'VISION' && header.values.kind === 'ssot') {
      if (header.parent) errors.push('VISION must be a root SSOT.')
      for (const [name, decision] of doc.decisions) {
        if (decision.status === 'decided' && !header.first.includes(name.split('-')[1])) errors.push(name + ' must appear in gusta-first.')
      }
    }
    for (const n of header.first) {
      if (doc.decisions.get(id + '-' + n)?.status !== 'decided') errors.push(id + ': gusta-first requires an active decision: ' + n)
    }
    ssotInfo.set(id, { rev, tasked, chgRevs, decisions, doc })
    live.push({ file: `ssot/${id}.md`, named: [doc.title, header.parent],
      text: [quote?.split('|')[1], ...[...doc.sections.values()].filter((section) => section.name !== 'chg').map((section) => section.text)].join('\n') })
  }
  for (const file of (await listIfExists(path.join(specRoot, 'ssot'))).filter((f) => f.endsWith('.md'))) {
    const id = file.replace(/\.md$/, '')
    if (!ssotIds.has(id)) errors.push(`ssot/${file}이 STATE ssot 표에 없습니다.`)
  }
  counts.ssot = ssotIds.size
  for (const id of parents.keys()) {
    try { ancestors(id, parents) } catch (error) { errors.push(id + ': ' + error.message) }
  }
  referenceChecks({ ssotInfo, cfg, format, errors, warnings, reviewHints })
  const renamed = renamedDomains({ ssotInfo, ssotIds, errors })

  // tasks
  const taskRows = tableRows(stateSections.get('tasks'))
  const taskIds = new Set(taskRows.map((row) => row[0]))
  live.push({ file: 'STATE.md', text: state, named: [...splitRefs(cfg.get('always')), ...taskRows.flatMap((row) => splitRefs(row[2]))] })
  if (taskIds.size !== taskRows.length) errors.push('STATE tasks 표에 중복된 task ID가 있습니다.')
  const taskGraph = new Map()
  const taskLanes = new Map()
  const openTouches = new Map()
  const activeBaseByDomain = new Map()
  const fileByTaskId = new Map()
  for (const file of (await listIfExists(path.join(specRoot, 'tasks'))).filter((f) => f.endsWith('.md'))) {
    const named = file.match(/^(T\d{3,})\./)
    if (!named) {
      warnings.push(`tasks/${file}: T###.<slug>.md 형식이 아닙니다.`)
      continue
    }
    if (fileByTaskId.has(named[1])) errors.push(`태스크 파일 중복: ${named[1]} (${fileByTaskId.get(named[1])}, ${file})`)
    fileByTaskId.set(named[1], file)
  }
  // tasks/done/ 아카이브: 표에 없어야 하고, 파일 st는 done@여야 한다
  const doneIds = new Set()
  const archiveRoot = path.join(specRoot, 'tasks', 'done')
  const archive = (await listIfExists(archiveRoot)).filter((file) => file.endsWith('.md'))
  const checked = archive.every((file) => /^T\d{3,}\./.test(file)) ? await checkedArchives(archiveRoot, archive) : null
  // Keep only the two diagnostics, never an array of complete task histories.
  const inspected = checked && !checked.includes('?') ? [] : await readInOrder(archive, async (file, index) => {
    if (checked?.[index] === '+' || !/^T\d{3,}\./.test(file)) return null
    const content = await readIfExists(path.join(archiveRoot, file)) ?? ''
    const st = quoteFields(quoteLine(content) ?? '').get('st')
    const hasResult = (sections(content).get('result') ?? []).some(line => line.trim() !== '')
    return { st, hasResult }
  })
  for (const [index, file] of archive.entries()) {
    const named = file.match(/^(T\d{3,})\./)
    if (!named) {
      warnings.push(`tasks/done/${file}: T###.<slug>.md 형식이 아닙니다.`)
      continue
    }
    if (doneIds.has(named[1])) errors.push(`완료 태스크 파일 중복: ${named[1]}`)
    doneIds.add(named[1])
    if (taskIds.has(named[1])) errors.push(`${named[1]}: tasks/done/ 아카이브와 STATE tasks 표에 동시에 있습니다 — done 행은 삭제하세요.`)
    if (fileByTaskId.has(named[1])) errors.push(`${named[1]}: tasks/와 tasks/done/에 파일이 모두 있습니다.`)
    if (!inspected[index]) continue
    const { st: archivedSt, hasResult } = inspected[index]
    if (!archivedSt?.startsWith('done@')) {
      errors.push(`tasks/done/${file}: 아카이브된 태스크의 st가 done@가 아닙니다: ${archivedSt ?? '(없음)'}`)
    }
    // 아카이브는 '그때 무엇을 어떻게 검증했나'를 남기는 역사 기록이다 — 비어 있으면 그 기록이 없다.
    if (!hasResult) {
      warnings.push(`tasks/done/${file}: ## result가 비어 있습니다 — outcome·at·verified·limits를 남기세요.`)
    }
  }
  const activeFiles = [...taskIds].filter(id => TASK_ID.test(id)).map(id => fileByTaskId.get(id)).filter(Boolean)
  const activeDocs = await nativeDocuments(path.join(specRoot, 'tasks'), activeFiles)
  for (const row of taskRows) {
    const [id, , ssotCell, depCell, st] = row
    if (!TASK_ID.test(id ?? '')) {
      errors.push(`task id 형식 오류: ${id}`)
      continue
    }
    if (!TASK_ST.test(st ?? '')) errors.push(`${id}: st 형식 오류: ${st} (todo|doing@날짜.tag|done@날짜|blocked@날짜)`)
    else if (st.startsWith('doing@') && !st.includes('.')) warnings.push(`${id}: doing에 세션 tag가 없습니다 (doing@날짜.tag).`)
    else if (st.startsWith('done@')) warnings.push(`${id}: done 태스크는 표에서 삭제하고 tasks/done/으로 아카이브하세요.`)
    for (const dep of splitRefs(depCell)) {
      if (!taskIds.has(dep) && !doneIds.has(dep)) errors.push(`${id}: dep ${dep}가 tasks 표에도 tasks/done/에도 없습니다.`)
    }
    for (const domain of splitRefs(ssotCell)) {
      if (!ssotIds.has(domain)) errors.push(`${id}: ssot ${domain}이 STATE ssot 표에 없습니다.`)
    }

    const file = fileByTaskId.get(id)
    if (!file) {
      errors.push(`${id}: tasks/에 파일이 없습니다.`)
      continue
    }
    const content = activeDocs?.get(file) ?? await readIfExists(path.join(specRoot, 'tasks', file))
    if (content) checkHeader(content, 'task', file)
    live.push({ file: `tasks/${file}`, text: content ?? '' })
    errors.push(...repeatedErrors(content ?? '', `tasks/${file}`))
    const quote = quoteLine(content ?? '')
    if (!quote) {
      errors.push(`tasks/${file}: 인용줄이 없습니다.`)
      continue
    }
    const fields = quoteFields(quote)
    for (const value of touchesErrors(fields.get('touches'))) errors.push(`${file}: touches 경로 형식 오류: ${value}`)
    const deps = splitRefs(fields.get('dep'))
    taskGraph.set(id, deps)
    taskLanes.set(id, laneValue(fields.get('lane')))
    if (!st?.startsWith('done@')) openTouches.set(id, declaredFiles(fields.get('touches')))
    if ([...new Set(deps)].sort().join(' ') !== [...new Set(splitRefs(depCell))].sort().join(' ')) {
      warnings.push(`${id}: 파일 dep과 STATE dep이 다릅니다 — 두 문서의 의존성을 일치시키세요.`)
    }
    for (const key of ['st', 'ssot', 'base', 'dep']) {
      if (!fields.has(key)) errors.push(`tasks/${file}: 인용줄에 ${key}: 필드가 없습니다.`)
    }
    if (fields.has('st') && !TASK_ST.test(fields.get('st') ?? '')) errors.push(`tasks/${file}: st 형식 오류: ${fields.get('st')} (todo|doing@날짜.tag|done@날짜|blocked@날짜)`)
    if (fields.get('st') && fields.get('st') !== st) {
      warnings.push(`${id}: 파일 st(${fields.get('st')})와 STATE st(${st})가 다릅니다 — 진행 상태의 진실은 STATE.`)
    }
    // 탐색형 태스크는 시간 제한과 종료 조건 없이 시작할 수 없다(돌려 보고 정하는 일은 끝이 정해져 있어야 한다).
    const explore = exploreValue(fields.get('explore'))
    if (explore && !EXPLORE.test(explore)) errors.push(`tasks/${file}: explore 형식 오류: ${explore} (<N>m|<N>h|-)`)
    if (explore && !(sections(content).get('acceptance') ?? []).some((line) => EXIT_LINE.test(line))) {
      errors.push(`tasks/${file}: explore 태스크에는 acceptance의 \`- [ ] exit: …\` 줄(시간이 다 됐을 때 무엇을 기록하고 끝내는지)이 필요합니다.`)
    }
    // 실행 추천은 형식만 본다 — 그 모델이 있는지는 기기마다 다르다(gusta agents).
    const run = runValue(fields.get('run'))
    if (run && !RUN.test(run)) errors.push(`tasks/${file}: run 형식 오류: ${run} (<claude|codex|agy>/<model>@<${EFFORTS.join('|')}>|-)`)
    const kind = kindValue(fields.get('kind'))
    if (kind && !TASK_KINDS.includes(kind)) errors.push(`tasks/${file}: kind 형식 오류: ${kind} (${TASK_KINDS.join('|')}|-)`)
    // 시안 참조도 형식만 본다 — 그 브랜치가 있는지는 원격·기기마다 다르다.
    const ref = refValue(fields.get('ref'))
    if (ref && !isBranch(ref)) errors.push(`tasks/${file}: ref 형식 오류: ${ref} (<branch>|-)`)
    // Toolkit provenance: shape only — the install record kits/<name>/KIT.md is linted on its own.
    const kit = kitValue(fields.get('kit'))
    if (kit && !parseKitRef(kit)) errors.push(`tasks/${file}: kit 형식 오류: ${kit} (<name>@<version>|-)`)
    const codeTouches = splitRefs(fields.get('touches')).filter((item) => !isTestPath(item)).length
    if (st === 'todo' && codeTouches > TASK_BUDGET.touches) reviewHints.push(`tasks/${file}: 테스트 아닌 touches ${codeTouches}개(기준 ${TASK_BUDGET.touches}) — 한 세션에 넘치면 관심사·모듈 경계로 쪼갭니다(gusta-create-task 3절).`)
    for (const ref of splitRefs(fields.get('ssot'))) {
      const parsed = ref.match(/^([A-Z]{2,6})-(\d+)$/)
      if (!parsed) {
        errors.push(`tasks/${file}: ssot 참조 형식 오류: ${ref}`)
        continue
      }
      const info = ssotInfo.get(parsed[1])
      if (!info) errors.push(`tasks/${file}: 참조 도메인 ${parsed[1]}이 없습니다.`)
      else if (!info.decisions.has(Number(parsed[2]))) errors.push(`tasks/${file}: 존재하지 않는 결정 참조: ${ref}`)
    }
    for (const base of splitRefs(fields.get('base'))) {
      const parsed = base.match(/^([A-Z]{2,6})@(\d+)$/)
      if (!parsed) {
        errors.push(`tasks/${file}: base 형식 오류: ${base}`)
        continue
      }
      const info = ssotInfo.get(parsed[1])
      if (!info) {
        errors.push(`tasks/${file}: base 도메인 ${parsed[1]}이 없습니다.`)
        continue
      }
      const baseRev = Number(parsed[2])
      const lowest = activeBaseByDomain.get(parsed[1])
      if (Number.isInteger(baseRev) && (lowest === undefined || baseRev < lowest)) {
        activeBaseByDomain.set(parsed[1], baseRev)
      }
      if (baseRev > info.rev) errors.push(`tasks/${file}: base ${base}가 현재 rev(r${info.rev})보다 큽니다.`)
      else if (baseRev < info.rev && !(st ?? '').startsWith('done')) {
        warnings.push(`${id}: base ${base} < 현재 r${info.rev} — implement 전 신선도 확인 필요.`)
      }
    }
  }
  for (const [id, file] of fileByTaskId) {
    if (!taskIds.has(id)) errors.push(`tasks/${file}이 STATE tasks 표에 없습니다.`)
  }
  warnings.push(...await missingPathWarnings(path.dirname(specRoot), ssotInfo, openTouches))
  errors.push(...dependencyErrors(taskGraph, doneIds))
  errors.push(...laneErrors(taskLanes, taskGraph))
  reviewHints.push(...unorderedOverlaps({ touches: openTouches, lanes: taskLanes, graph: taskGraph }))
  // Both legacy STATE and task files may be read by clients during migration.
  // Reject a cycle in either view, without duplicating identical diagnostics.
  const stateGraph = new Map(taskRows.map(([id, , , deps]) => [id, splitRefs(deps)]))
  for (const error of dependencyErrors(stateGraph, doneIds)) {
    if (!errors.includes(error)) errors.push(error)
  }
  counts.tasks = taskIds.size
  counts.done = doneIds.size

  // chg는 미소화 델타(tasked+1..rev)와 활성 태스크의 신선도 확인(base+1..rev)이 읽는다.
  // 그 구간의 줄은 지워지면 안 되므로 빠진 rev를 경고한다.
  for (const [id, info] of ssotInfo) {
    if (!Number.isInteger(info.rev)) continue
    const consumed = Number.isInteger(info.tasked) ? info.tasked : 0
    const floor = Math.min(consumed, activeBaseByDomain.get(id) ?? consumed, info.rev)
    for (let revision = Math.max(1, Math.min(floor + 1, info.rev)); revision <= info.rev; revision += 1) {
      if (!info.chgRevs.has(revision)) {
        warnings.push(
          `ssot/${id}.md chg에 r${revision} 항목이 없습니다 — 미소화 델타와 진행 중 태스크의 신선도 확인에 필요합니다.`,
        )
      }
    }
  }

  // ideation (optional)
  const ideationRows = stateSections.has('ideation') ? tableRows(stateSections.get('ideation')) : []
  const ideationIds = new Set(ideationRows.map((row) => row[0]))
  // ideation/에는 문서(<slug>.md), 남긴 화면 폴더(<slug>/), 아카이브(done/)만 있다.
  const ideationEntries = await listIfExists(path.join(specRoot, 'ideation'), { withFileTypes: true })
  const ideationDoneEntries = await listIfExists(path.join(specRoot, 'ideation', 'done'), { withFileTypes: true })
  const ideationFiles = ideationEntries.filter((entry) => entry.isFile() && entry.name.endsWith('.md')).map((entry) => entry.name)
  const ideationDoneFiles = ideationDoneEntries.filter((entry) => entry.isFile() && entry.name.endsWith('.md')).map((entry) => entry.name)
  const ideationFolders = new Map()
  for (const entry of ideationEntries.filter((item) => item.isDirectory() && item.name !== 'done')) {
    const folder = path.join(specRoot, 'ideation', entry.name)
    const files = (await listIfExists(folder, { withFileTypes: true, recursive: true })).filter((item) => !item.isDirectory())
      .map((item) => path.relative(folder, path.join(item.parentPath ?? item.path, item.name)).split(path.sep).join('/'))
    ideationFolders.set(entry.name, new Set(files))
    for (const file of files) if (!VIEW_FILE.test(file)) errors.push(`ideation/${entry.name}/${file}: 화면 폴더에는 html·css·svg만 둡니다.`)
  }
  for (const entry of ideationDoneEntries.filter((item) => item.isDirectory())) errors.push(`ideation/done/${entry.name}/: 아카이브에는 화면 폴더를 두지 않습니다 — 전환 때 지웁니다.`)
  if ([...ideationFiles, ...ideationDoneFiles].includes('done.md')) errors.push('ideation slug done은 아카이브 폴더 이름이라 쓸 수 없습니다.')
  const ideationState = new Map(ideationRows.map(([id, st]) => [id, st]))
  for (const row of ideationRows) {
    const [id, st] = row
    if (!DOC_ST.test(st ?? '')) errors.push(`ideation ${id}: st 형식 오류: ${st} (open|ready|converted@날짜)`)
    if (!ideationFiles.includes(`${id}.md`)) errors.push(`ideation/${id}.md 파일이 없습니다.`)
  }
  for (const file of ideationFiles) {
    const id = file.replace(/\.md$/, '')
    if (!ideationIds.has(id)) {
      const target = stateSections.has('ideation') ? errors : warnings
      target.push(`ideation/${file}이 STATE ideation 표에 없습니다.`)
    }
    const content = await readFile(path.join(specRoot, 'ideation', file), 'utf8')
    checkHeader(content, 'ideation', file)
    live.push({ file: `ideation/${file}`, text: content, named: (sections(content).get('domains') ?? []).map((line) => line.match(IDEATION_DOMAIN)?.[2]) })
    const st = ideationChecks({ content, file: `ideation/${file}`, slug: id, archived: false, folder: ideationFolders.get(id), ssotInfo, errors, warnings })
    if (ideationState.has(id) && ideationState.get(id) !== st) warnings.push(`ideation ${id}: 파일 st(${st})와 STATE st(${ideationState.get(id)})가 다릅니다.`)
    if (ideationFolders.has(id) && /^converted@/.test(st ?? '')) errors.push(`ideation/${id}/: converted 문서의 화면 폴더가 남아 있습니다 — 전환 때 지웁니다.`)
  }
  for (const slug of ideationFolders.keys()) {
    if (ideationFiles.includes(`${slug}.md`)) continue
    if (ideationDoneFiles.includes(`${slug}.md`)) errors.push(`ideation/${slug}/: 전환된 ideation의 화면 폴더가 남아 있습니다 — 전환 때 지웁니다.`)
    else warnings.push(`ideation/${slug}/: 활성 ideation 문서(ideation/${slug}.md)가 없는 폴더입니다 — 남길 화면이 아니면 지웁니다.`)
  }
  for (const file of ideationDoneFiles) {
    const id = file.replace(/\.md$/, '')
    if (ideationIds.has(id)) errors.push(`ideation ${id}: done/ 아카이브와 STATE ideation 표에 동시에 있습니다 — 완료 행은 삭제하세요.`)
    if (ideationFiles.includes(file)) errors.push(`ideation ${id}: ideation/과 ideation/done/에 파일이 모두 있습니다.`)
    const content = await readFile(path.join(specRoot, 'ideation', 'done', file), 'utf8')
    ideationChecks({ content, file: `ideation/done/${file}`, slug: id, archived: true, ssotInfo, errors, warnings })
  }

  // review (optional)
  const reviewRows = stateSections.has('review') ? tableRows(stateSections.get('review')) : []
  const reviewIds = new Set(reviewRows.map((row) => row[0]))
  const reviewFiles = (await listIfExists(path.join(specRoot, 'review'))).filter((f) => f.endsWith('.md'))
  for (const row of reviewRows) {
    const [id, st] = row
    if (!DOC_ST.test(st ?? '')) errors.push(`review ${id}: st 형식 오류: ${st} (open|ready|converted@날짜)`)
    const content = await readIfExists(path.join(specRoot, 'review', `${id}.md`))
    if (content === null) {
      errors.push(`review/${id}.md 파일이 없습니다.`)
      continue
    }
    checkHeader(content, 'review', 'review/' + id + '.md')
    // A converted review keeps the IDs of its time: there an old ID means the document it names now.
    const converted = (st ?? '').startsWith('converted@')
    const domainInfo = (domain) => ssotInfo.get(converted ? renamed.get(domain)?.id ?? domain : domain)
    if (!converted) live.push({ file: `review/${id}.md`, text: content })
    const fields = quoteFields(quoteLine(content) ?? '')
    for (const key of ['st', 'scope', 'at', 'base']) {
      if (!fields.has(key)) errors.push(`review/${id}.md: 인용줄에 ${key}: 필드가 없습니다.`)
    }
    if (fields.get('st') && fields.get('st') !== st) {
      warnings.push(`review ${id}: 파일 st(${fields.get('st')})와 STATE st(${st})가 다릅니다 — 진행 상태의 진실은 STATE.`)
    }
    const base = fields.get('base')?.match(/^([A-Z]{2,6})@(\d+)$/)
    if (fields.has('base') && !base) errors.push(`review/${id}.md: base 형식 오류: ${fields.get('base')} (ARCH@rev)`)
    else if (base) {
      const info = domainInfo(base[1])
      if (!info) errors.push(`review/${id}.md: base 도메인 ${base[1]}이 없습니다.`)
      else if (Number(base[2]) < info.rev && !converted) {
        warnings.push(`review ${id}: base ${base[0]} < 현재 r${info.rev} — ARCH가 바뀐 뒤의 리뷰가 아닙니다.`)
      }
    }
    const seen = new Set()
    let untasked = 0
    for (const line of (sections(content).get('findings') ?? []).filter((l) => l.trim().startsWith('- '))) {
      const trimmed = line.trim()
      const finding = trimmed.match(FINDING_LINE)
      if (!finding) {
        errors.push(`review/${id}.md finding 형식 오류: "${trimmed.slice(0, 60)}" (- Fn [?|o|x] P1|P2|P3 where: what)`)
        continue
      }
      if (seen.has(finding[1])) errors.push(`review/${id}.md finding 번호 중복: F${finding[1]}`)
      seen.add(finding[1])
      const taskRef = trimmed.match(/→(T\d{3,})\b/)
      if (taskRef && !taskIds.has(taskRef[1]) && !doneIds.has(taskRef[1])) {
        errors.push(`review/${id}.md F${finding[1]}: →${taskRef[1]}가 tasks 표에도 tasks/done/에도 없습니다.`)
      }
      // A finding the planning commit adopted by itself (a SSOT decision or STATE cfg, no code) ends
      // with →<ID>-n or →cfg:<key> instead of a task.
      const adoptedBy = trimmed.match(/(?:\s→(?:T\d{3,}|[A-Z]{2,6}-\d+|cfg:[\w-]+))+$/)?.[0].trim().split(/\s+/).map((token) => token.slice(1)).filter((target) => !TASK_ID.test(target)) ?? []
      for (const target of adoptedBy) {
        const decision = target.match(/^([A-Z]{2,6})-(\d+)$/)
        if (decision ? !domainInfo(decision[1])?.decisions.has(Number(decision[2])) : !cfg.has(target.slice(4))) {
          errors.push(`review/${id}.md F${finding[1]}: →${target}가 ${decision ? 'SSOT 결정' : 'STATE cfg'}에 없습니다.`)
        }
      }
      if (finding[2] === 'o' && !taskRef && !adoptedBy.length) untasked += 1
    }
    if (converted && untasked > 0) {
      errors.push(`review ${id}: converted인데 닫히지 않은 [o] finding이 ${untasked}개 있습니다 — 태스크면 →T###, 기획 커밋만으로 반영했으면 →<ID>-n 또는 →cfg:<key>.`)
    }
  }
  for (const file of reviewFiles) {
    const id = file.replace(/\.md$/, '')
    if (!reviewIds.has(id)) {
      const target = stateSections.has('review') ? errors : warnings
      target.push(`review/${file}이 STATE review 표에 없습니다.`)
    }
  }

  // active (이관 전 STATE에만): 실행 중인 세션 한 줄씩, 여섯 칸.
  const activeRows = stateSections.has('active') ? tableRows(stateSections.get('active')) : []
  const activeTags = new Set()
  const stByTask = new Map(taskRows.map((row) => [row[0], row[4]]))
  for (const row of activeRows) {
    const [tag, host, mode, since, at, doing] = row
    if (row.length !== 6) {
      errors.push(`active 행 형식 오류: | ${row.join(' | ')} | (tag|host|mode|since|at|doing)`)
      continue
    }
    if (!SESSION_TAG.test(tag)) errors.push(`active tag 형식 오류: ${tag} (영숫자 2-8자)`)
    if (activeTags.has(tag)) errors.push(`active tag 중복: ${tag}`)
    activeTags.add(tag)
    if (!host || host === '-') errors.push(`active ${tag}: host가 없습니다.`)
    if (!['pair', 'autopilot'].includes(mode)) errors.push(`active ${tag}: mode는 pair|autopilot입니다: ${mode}`)
    for (const [name, value] of [['since', since], ['at', at]]) {
      if (!ISO_UTC.test(value ?? '')) errors.push(`active ${tag}: ${name}는 ISO UTC(2026-10-13T07:44Z)여야 합니다: ${value}`)
    }
    if (doing !== '-') {
      if (!TASK_ID.test(doing ?? '') || !taskIds.has(doing)) errors.push(`active ${tag}: doing ${doing}가 STATE tasks 표에 없습니다.`)
      else if (stByTask.get(doing) !== undefined && !new RegExp(`^doing@\\d{6}\\.${tag}$`).test(stByTask.get(doing))) {
        warnings.push(`active ${tag}: ${doing}의 st(${stByTask.get(doing)})가 doing@날짜.${tag}가 아닙니다.`)
      }
    }
  }

  // 디자인 중 상태는 checkout 로컬(vibe design)이다. 0.8.0의 STATE ## design은 기획 커밋으로 다른 worktree에 퍼진다.
  if (stateSections.has('design')) warnings.push('STATE ## design은 더 쓰지 않습니다 — 디자인 중 상태는 checkout 로컬(vibe design)에 둡니다. 섹션을 지우세요.')

  // inbox (이관 전 STATE에만): 맡김 모드가 내린 잠정 결정·주차한 일. 이 트리에 있는 ID만 가리킨다.
  for (const line of stateSections.get('inbox') ?? []) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    const entry = trimmed.match(INBOX_LINE)
    if (!entry) {
      errors.push(`inbox 줄 형식 오류: "${trimmed.slice(0, 60)}" (- YYMMDD decided|parked|suggest|waiting <refs>: <text>)`)
      continue
    }
    const refs = splitRefs(entry[3])
    if (refs.length === 0 && entry[3].trim() !== '-') errors.push(`inbox 참조가 비어 있습니다: "${trimmed.slice(0, 60)}"`)
    for (const ref of refs) {
      const decision = ref.match(/^([A-Z]{2,6})-(\d+)$/)
      const doc = ref.match(/^(review|ideation)\/(.+)$/)
      if (decision) {
        if (!ssotInfo.get(decision[1])?.decisions.has(Number(decision[2]))) errors.push(`inbox: 존재하지 않는 결정 참조: ${ref}`)
      } else if (TASK_ID.test(ref)) {
        if (!taskIds.has(ref) && !doneIds.has(ref)) errors.push(`inbox: ${ref}가 tasks 표에도 tasks/done/에도 없습니다.`)
      } else if (doc) {
        const files = doc[1] === 'review' ? reviewFiles : [...ideationFiles, ...ideationDoneFiles, ...ideationDoneFiles.map((file) => `done/${file}`)]
        if (!files.includes(`${doc[2]}.md`)) errors.push(`inbox: ${ref} 문서가 없습니다.`)
      } else errors.push(`inbox: 알 수 없는 참조: ${ref} (<ID>-n|T###|review/<slug>|ideation/<slug>|-)`)
    }
  }

  // kits (optional): the install record (KIT.md) and fixed answers (INTAKE.md) `gusta toolkit` writes — skeleton and task rows only.
  const kits = await lintKits({ specRoot, taskIds, doneIds, decisionExists: (id) => { const [domain, number] = id.split('-'); return Boolean(ssotInfo.get(domain)?.decisions.has(Number(number))) } })
  errors.push(...kits.errors)
  warnings.push(...kits.warnings)
  if (renamed.size) {
    for (const { name, kit } of await readKits(path.dirname(specRoot))) live.push({ file: `kits/${name}/KIT.md`, text: kit?.ssot ?? '' })
    renameChecks({ renamed, ssotInfo, live, warnings })
  }

  // SETTINGS.md (optional): a missing file or key means the default. An invalid value is an error —
  // prune acts on it, and refuses to guess.
  const settings = await readIfExists(path.join(specRoot, 'SETTINGS.md'))
  if (settings !== null) {
    checkHeader(settings, 'settings', 'SETTINGS.md')
    const parsed = parseSettings(settings)
    for (const problem of parsed.errors) errors.push(`SETTINGS.md: ${problem}`)
    for (const key of parsed.unknown) warnings.push(`SETTINGS.md: 알 수 없는 설정 ${key} — vibe settings로 지원 키를 확인하세요.`)
  }

  // RELEASES.md (optional): only the CLI writes it, so anything outside its skeleton is an error.
  const releases = await readIfExists(path.join(specRoot, 'RELEASES.md'))
  if (releases !== null) for (const problem of parseReleases(releases).errors) errors.push(`RELEASES.md: ${problem}`)

  // next / log (log는 이관 전 STATE에만)
  const logLines = (stateSections.get('log') ?? []).filter((line) => line.trim().startsWith('- '))
  if (logLines.length > 20) warnings.push(`STATE log가 ${logLines.length}줄입니다 — 20줄 초과분은 삭제 (FORMAT).`)
  const nextLines = (stateSections.get('next') ?? []).filter((line) => line.trim().startsWith('- '))
  if (stateSections.has('next') && nextLines.length === 0) warnings.push('STATE next가 비어 있습니다 — 다음 할 일을 남기세요.')

  return { ok: errors.length === 0, errors, warnings, reviewHints, counts }
}
