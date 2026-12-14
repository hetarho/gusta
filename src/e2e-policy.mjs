import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { SkillPackageError } from './errors.mjs'
import { archDocument, readProductSupport } from './test-policy-audit.mjs'

// The E2E policy the CLI enforces on what it can see: `vibe check` commands, ARCH tiers, the plan.
// - Outside the final gate (task, unit, ci tier; any ad-hoc command) an E2E command is refused at
//   every product stage. `--heavy` there reproduces a failed CI E2E job, at production only.
// - The final gate (batch, group) before production skips a purely E2E command and records the skip
//   (never a pass); a command that mixes E2E with other work cannot be split, so it runs with a
//   warning that names the fix. At production declared E2E runs, with a hint that it belongs to CI.
// - A phase gate skips purely E2E commands at every stage.
// The stage has one source: the approved ARCH product-support decision. With none it is `undeclared`,
// which counts as before production here, and the messages tell the owner to declare it.

// prototype|alpha|beta|production from the one approved ARCH product-support decision, else
// `undeclared` (no decision, an open/rejected one, or an ambiguous or invalid one).
export function productStage(archText) {
  return readProductSupport([archDocument({ path: 'spec/ssot/ARCH.md', text: String(archText ?? '') })]).stage ?? 'undeclared'
}
export const belowProduction = (stage) => stage !== 'production'

// The unconditional sentence an implementing session reads wherever the CLI writes its instruction: a
// session with a raw shell is not stopped by what `vibe check` refuses.
export const NO_E2E = 'Never start a browser or run E2E/Playwright-style tests in this session — not one affected spec, not for evidence — and write no new E2E spec unless the task\'s acceptance names it. Automated E2E runs in CI only, at product stage production only; the single local path is `vibe check --heavy`, which the CLI allows at production alone.'

const DECLARE = 'The owner declares the stage in the ARCH product-support decision (/gusta update)'
// The one line a session reads about its stage (`## verify` of a brief).
export function stageRule(stage) {
  const never = 'never start a browser test in this session'
  if (stage === 'production') return `automated E2E runs in CI only; ${never}`
  if (stage === 'undeclared') return `treated as before production: no automated E2E; ${never}. ${DECLARE}`
  return `no automated E2E before production; ${never}`
}

// --- classification -------------------------------------------------------------------------
// A command is E2E when it starts a browser- or app-driving test runner:
// 1. a runner program in command position (after env assignments and launchers such as npx,
//    pnpm exec, cross-env, xvfb-run): `playwright test`, `cypress run|open`, `wdio`, … — also inside
//    a quoted nested command (sh -c '…', concurrently "…") and in the package scripts the command
//    starts (npm|pnpm|yarn|bun [run] <name>, or a script runner such as start-server-and-test),
//    followed through root package.json `scripts`;
// 2. a generic test runner (jest, vitest, mocha, node, …) whose configuration option names a browser
//    driver (`jest --preset jest-puppeteer`, `vitest -c vitest.playwright.config.ts`);
// 3. by name only when the body cannot be read: a package script that is not in the given scripts
//    or is called in another package (--filter, -w, --prefix, -C, yarn workspace), or a turbo/nx
//    task, whose name has an e2e or runner segment (`test:e2e`, `cy:run`). A script whose body is
//    readable is judged by that body alone, whatever its name.
// Never by which tests are selected: a path filter or test-name pattern containing "e2e" or a runner
// name (`vitest run test/e2e/login.test.ts`, `jest -t puppeteer`) is not E2E. Installing a runner
// (`playwright install`, `pnpm add -D cypress`) is not a run. A suite that drives a browser from
// inside a generic runner or a custom script (`pytest`, `node scripts/run.mjs`) is not visible here.
const RUNNERS = [
  { id: 'playwright', bins: ['playwright', '@playwright/test'], file: /(?:^|\/)(?:@playwright\/test|playwright(?:-core)?)\/cli(?:\.js)?$/, run: ['test'] },
  { id: 'cypress', bins: ['cypress'], file: /(?:^|\/)cypress\/bin\/cypress$/, run: ['run', 'open'] },
  { id: 'webdriverio', bins: ['wdio', '@wdio/cli'], except: ['config', 'install'] },
  { id: 'selenium', bins: ['selenium-side-runner'] },
  { id: 'testcafe', bins: ['testcafe'] },
  { id: 'nightwatch', bins: ['nightwatch'] },
  { id: 'protractor', bins: ['protractor'] },
  { id: 'codeceptjs', bins: ['codeceptjs'], run: ['run', 'run-workers', 'run-multiple', 'run-rerun'] },
  { id: 'detox', bins: ['detox'], run: ['test'] },
  { id: 'maestro', bins: ['maestro'], run: ['test'] },
]
const RUNNER_BINS = new Set(RUNNERS.flatMap((runner) => runner.bins))
const GENERIC = new Set(['jest', 'vitest', 'mocha', 'ava', 'jasmine', 'tap', 'node', 'tsx', 'ts-node'])
const CONFIG_OPTION = /^--?(?:preset|env|environment|testEnvironment|config|c|require|r|import|loader|runner|testRunner|globalSetup|setupFiles|setupFilesAfterEnv|browser\.provider)$/
const DRIVER = /(?:^|[^a-z])(puppeteer|playwright|cypress|selenium|webdriverio|webdriver|wdio|testcafe|nightwatch)(?![a-z])/i
const DRIVER_ID = { webdriver: 'webdriverio', wdio: 'webdriverio' }
const MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])
// Start a server, then run the last script or command named: the test.
const SERVER_TEST = new Set(['start-server-and-test', 'server-test'])
const SCRIPT_RUNNERS = new Set([...SERVER_TEST, 'run-s', 'run-p', 'npm-run-all', 'concurrently'])
const LAUNCHERS = new Set([...MANAGERS, 'npx', 'pnpx', 'bunx', 'exec', 'dlx', 'x', 'run', 'workspace', 'node', 'xvfb-run', 'cross-env', 'env', 'dotenv', 'time', 'timeout', 'nice', 'nohup', 'sudo', 'command'])
// A package-manager verb that manages packages: what follows is a package name, not a run.
const MANAGE = new Set(['install', 'i', 'ci', 'add', 'remove', 'rm', 'uninstall', 'un', 'update', 'upgrade', 'up', 'link', 'unlink', 'why', 'ls', 'list', 'info', 'view', 'outdated', 'audit', 'dedupe', 'publish', 'pack', 'create', 'init', 'cache', 'config', 'rebuild', 'prune'])
// Options that send a package-manager call to another package or directory (the first set takes a value).
const SCOPE_OPTION = new Set(['--filter', '-F', '--prefix', '-C', '--dir', '--cwd', '-w', '--workspace'])
const SCOPE_FLAG = new Set(['-r', '--recursive', '--workspaces', '-ws', '-A', '--all'])
// turbo/nx options whose value names a package, project or configuration, never a task.
const TASK_VALUE_OPTION = new Set(['--filter', '-F', '--cwd', '--scope', '--projects', '-p', '--exclude', '--configuration', '-c'])
const E2E_NAME = /(?:^|[:._/-])(?:e2e|end-?(?:to|2)-?end|playwright|cypress|cy|wdio|webdriver(?:io)?|selenium|puppeteer|testcafe|nightwatch|detox|maestro)(?=$|[:._/-])/i
const NOT_A_RUN = /(?:^|[:._/-])(?:install|setup|deps|report|codegen|lint|build|types?|typecheck|format|clean)(?=$|[:._/-])/i
// A bare program name after a package manager (`yarn playwright install`) is the program, not a script.
const PROGRAMS = new Set([...RUNNER_BINS, 'puppeteer', 'webdriver-manager', 'selenium-standalone'])
const namedE2e = (name) => E2E_NAME.test(name) && !NOT_A_RUN.test(name) && !PROGRAMS.has(name)

// node_modules/.bin/<name> and a trailing @version name the same program.
const bin = (token) => (token.match(/(?:^|\/)node_modules\/\.bin\/([^/]+)$/)?.[1] ?? token).replace(/(?<=.)@[^/@]+$/, '')
const flagOf = (token) => token.split('=')[0]
const assignment = (token) => /^[A-Za-z_]\w*=/.test(token)

// The words of one simple command, quotes removed. nested: a quoted word that holds whitespace, which
// may be a command line of its own (sh -c '…') or only an argument (--grep "two words").
function words(part) {
  const list = []
  for (const token of part.match(/(?:[^\s"'`]+|"[^"]*"|'[^']*'|`[^`]*`)+/g) ?? []) {
    const quoted = token.match(/^(["'`])([\s\S]*)\1$/)
    const text = quoted ? quoted[2].trim() : token.replace(/^["'`(]+|["'`)]+$/g, '')
    if (text) list.push({ text, nested: Boolean(quoted && /\s/.test(text)) })
  }
  return list
}

// Only descend into arguments that a shell or command runner actually executes. A quoted
// --grep, test title or echo is data even if it contains a complete runner invocation.
function simpleCommands(text) {
  const commands = []
  for (const part of segments(text)) {
    const list = words(part), tokens = list.map((word) => word.text)
    if (!tokens.length) continue
    commands.push(tokens)
    const shell = tokens.findIndex((token, index) => SHELLS.has(bin(token)) && launched(tokens, index))
    const runner = tokens.findIndex((token, index) => SCRIPT_RUNNERS.has(bin(token)) && launched(tokens, index))
    for (const [index, word] of list.entries()) {
      if (!word.nested) continue
      if (shell >= 0 && index > shell && /^-[a-z]*c$/.test(tokens[index - 1]) || runner >= 0 && index > runner) commands.push(...simpleCommands(word.text))
    }
  }
  return commands
}

// Whether tokens[index] is the program this command starts: everything before it is an env
// assignment, an option (and its value), a number or a launcher — and no package is being managed.
function launched(tokens, index) {
  let value = false
  for (const raw of tokens.slice(0, index)) {
    const token = bin(raw)
    if (assignment(token) || /^\d+[smh]?$/.test(token)) value = false
    else if (token.startsWith('-')) value = !token.includes('=')
    else if (value) value = false
    else if (MANAGE.has(token)) return false
    else if (LAUNCHERS.has(token)) value = token === 'workspace'
    else return false
  }
  return true
}

function runnerOf(tokens) {
  for (const [index, raw] of tokens.entries()) {
    const token = bin(raw), rest = tokens.slice(index + 1)
    const runner = RUNNERS.find((entry) => entry.bins.includes(token) || entry.file?.test(raw))
    if (runner && launched(tokens, index)) {
      if (runner.run ? rest.some((word) => runner.run.includes(word)) : !runner.except?.includes(rest.find((word) => !word.startsWith('-')))) return { runner: runner.id, via: 'command' }
      continue
    }
    if (!GENERIC.has(token) || !launched(tokens, index)) continue
    for (const [offset, word] of rest.entries()) {
      if (!CONFIG_OPTION.test(flagOf(word))) continue
      const driver = (word.includes('=') ? word.slice(word.indexOf('=') + 1) : rest[offset + 1] ?? '').match(DRIVER)?.[1].toLowerCase()
      if (driver) return { runner: DRIVER_ID[driver] ?? driver, via: 'option' }
    }
  }
  return null
}

// Package scripts one simple command starts through a package manager or a script runner, with
// whether the call is sent to another package (its body is then not the root script of that name).
function scriptCalls(tokens) {
  const calls = []
  for (const [index, raw] of tokens.entries()) {
    const manager = bin(raw)
    if (!launched(tokens, index)) continue
    const rest = tokens.slice(index + 1)
    // start-server-and-test dev 3000 cy:run · run-s lint test:e2e · concurrently npm:test:e2e
    if (SCRIPT_RUNNERS.has(manager)) calls.push(...rest.map((word) => word.replace(/^npm:/, '')).filter((word) => /^[A-Za-z][\w:.-]*$/.test(word)).map((name) => ({ name, scoped: false })))
    if (!MANAGERS.has(manager)) continue
    let scoped = false, name = null, at = 0
    for (; at < rest.length && name === null; at++) {
      const token = rest[at]
      if (token.startsWith('-')) {
        if (SCOPE_OPTION.has(flagOf(token))) { scoped = true; if (!token.includes('=')) at++ }
        else if (SCOPE_FLAG.has(token)) scoped = true
      } else if (token === 'workspace') { scoped = true; at++ }
      else if (token === 'workspaces' || token === 'foreach') scoped = true
      else if (token === 'run' || token === 'run-script') { name = rest.slice(at + 1).find((word) => !word.startsWith('-')) ?? '' }
      else if (MANAGE.has(token) || ['exec', 'dlx', 'x'].includes(token)) name = ''
      else name = token
    }
    if (!name) continue
    // npm run e2e -w web: the scope may follow the name (what follows `--` goes to the script).
    const after = rest.slice(at), own = after.includes('--') ? after.slice(0, after.indexOf('--')) : after
    if (own.some((token) => SCOPE_OPTION.has(flagOf(token)) || SCOPE_FLAG.has(token))) scoped = true
    calls.push({ name, scoped })
  }
  return calls
}

// turbo/nx task names: their bodies live in other packages or project files this reader does not open.
function taskNames(tokens) {
  const names = []
  for (const [index, raw] of tokens.entries()) {
    const tool = bin(raw)
    if (!['turbo', 'nx'].includes(tool) || !launched(tokens, index)) continue
    const rest = tokens.slice(index + 1), positional = []
    for (let at = 0; at < rest.length; at++) {
      const token = rest[at]
      if (!token.startsWith('-')) { if (!token.includes('=')) positional.push(token); continue }
      const flag = flagOf(token), value = token.includes('=') ? token.slice(token.indexOf('=') + 1) : rest[at + 1]
      const targets = tool === 'nx' && ['-t', '--target', '--targets'].includes(flag)
      if (targets && value) names.push(...value.split(','))
      if ((targets || TASK_VALUE_OPTION.has(flag)) && !token.includes('=')) at++
    }
    // nx <target> <project> | nx run <project>:<target>; turbo [run] <task>...
    if (tool === 'turbo') names.push(...positional.filter((word) => word !== 'run'))
    else if (positional[0] === 'run') names.push(positional[1]?.split(':')[1] ?? '')
    else if (!['run-many', 'affected'].includes(positional[0])) names.push(positional[0] ?? '')
  }
  return names.filter(Boolean)
}

const scriptLines = (name, scripts) => [name, `pre${name}`, `post${name}`].filter((key) => Object.hasOwn(scripts, key) && typeof scripts[key] === 'string').map((key) => scripts[key])

function classify(text, scripts, seen, from) {
  const commands = simpleCommands(text)
  for (const tokens of commands) {
    const found = runnerOf(tokens)
    if (found) return from ? { ...found, via: 'script', script: from } : found
  }
  const unreadable = []
  for (const { name, scoped } of commands.flatMap(scriptCalls)) {
    if (scoped || !Object.hasOwn(scripts, name) || typeof scripts[name] !== 'string') { unreadable.push(name); continue }
    if (seen.has(name)) continue
    seen.add(name)
    // npm can start a browser in pretest or posttest even if test itself only runs unit checks.
    for (const line of scriptLines(name, scripts)) {
      const found = classify(line, scripts, seen, from ?? name)
      if (found) return found
    }
  }
  const named = [...unreadable, ...commands.flatMap(taskNames)].find(namedE2e)
  return named ? { runner: 'script-name', via: 'name', script: named } : null
}

// --- pure or mixed --------------------------------------------------------------------------
// A line is purely E2E when every simple command it starts is an E2E run: skipping the line then
// skips nothing else. Judged conservatively, because a wrong "pure" would drop real verification:
// whatever this reader cannot place (an unknown program, a script runner over several scripts, a
// quoted command other than `sh -c`) makes the line mixed. Not work of its own: cd, export, an env
// assignment, echo, true, a pipe into tee, and managing a runner program (`playwright install`).
const NEUTRAL = new Set(['cd', 'export', 'echo', 'true', ':', 'tee'])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash'])

// The line's own simple commands, split on shell operators outside quotes (2>&1 is no operator).
function segments(text) {
  const source = String(text), parts = []
  let current = '', quote = null
  for (let at = 0; at < source.length; at++) {
    const char = source[at]
    if (quote) { current += char; if (char === quote) quote = null; continue }
    if (char === '"' || char === "'" || char === '`') { quote = char; current += char; continue }
    const redirect = char === '&' && (source[at - 1] === '>' || source[at + 1] === '>')
    if (!redirect && ';|&\n'.includes(char)) { parts.push(current); current = ''; continue }
    current += char
  }
  parts.push(current)
  return parts.map((part) => part.trim()).filter(Boolean)
}

// 'e2e' (E2E runs and nothing else), 'neutral' (no work of its own) or 'other'.
function lineKind(text, scripts, open) {
  const combine = (kinds) => kinds.includes('other') ? 'other' : kinds.includes('e2e') ? 'e2e' : 'neutral'
  const only = (kind) => kind === 'e2e' ? 'e2e' : 'other'
  // A script by name: its readable body (with the pre/post hooks npm runs around it), else its name.
  const script = (name, scoped) => {
    const body = !scoped && Object.hasOwn(scripts, name) ? scripts[name] : null
    if (typeof body !== 'string') return namedE2e(name) ? 'e2e' : 'other'
    if (open.has(name)) return 'other'
    open.add(name)
    const kind = combine(scriptLines(name, scripts).map((line) => lineKind(line, scripts, open)))
    open.delete(name)
    return kind
  }
  const part = (segment) => {
    const list = words(segment), tokens = list.map((word) => word.text)
    const head = tokens.find((token) => !assignment(token))
    if (!head || NEUTRAL.has(head)) return 'neutral'
    if (SHELLS.has(bin(head))) {
      const flag = tokens.findIndex((token) => /^-[a-z]*c$/.test(token))
      return flag > 0 && tokens[flag + 1] ? only(lineKind(tokens[flag + 1], scripts, open)) : 'other'
    }
    if (runnerOf(tokens)) return 'e2e'
    const program = (names) => tokens.findIndex((raw, index) => names.has(bin(raw)) && launched(tokens, index))
    const server = program(SERVER_TEST)
    if (server >= 0) {
      const test = list.slice(server + 1).filter((word) => !word.text.startsWith('-')).at(-1)
      return test ? only(test.nested ? lineKind(test.text, scripts, open) : script(test.text.replace(/^npm:/, ''), false)) : 'other'
    }
    if (program(SCRIPT_RUNNERS) >= 0) return 'other'
    const tasks = taskNames(tokens)
    if (tasks.length) return tasks.every(namedE2e) ? 'e2e' : 'other'
    const calls = scriptCalls(tokens), call = calls.length === 1 ? calls[0] : null
    if (call && !call.scoped && typeof scripts[call.name] === 'string' && Object.hasOwn(scripts, call.name)) return script(call.name, false)
    // A runner program that is not running tests (`playwright install`, `yarn cypress verify`).
    if (program(PROGRAMS) >= 0 || tokens.some((raw, index) => RUNNERS.some((runner) => runner.file?.test(raw)) && launched(tokens, index))) return 'neutral'
    return call ? script(call.name, call.scoped) : 'other'
  }
  return combine(segments(text).map(part))
}

// null, or what makes the command E2E: { runner, via: 'command'|'script'|'option'|'name', script?, pure }.
// runner: playwright|cypress|webdriverio|selenium|puppeteer|testcafe|nightwatch|protractor|codeceptjs|
// detox|maestro, or `script-name` for rule 3. script: the package script (or task) that led there.
// pure: the whole line is E2E (skippable); false: it mixes E2E with other work and cannot be split.
export function classifyE2e(command, { scripts = {} } = {}) {
  if (typeof command !== 'string' || !command.trim()) return null
  const known = scripts && typeof scripts === 'object' ? scripts : {}
  const found = classify(command, known, new Set(), null)
  return found ? { ...found, pure: lineKind(command, known, new Set()) === 'e2e' } : null
}
export const isE2eCommand = (command, options) => classifyE2e(command, options) !== null

// How a match reads in a message: `playwright`, `playwright via script e2e`, `script name test:e2e`.
export function describeE2e(found) {
  if (found.via === 'name') return `script name ${found.script}`
  return found.script ? `${found.runner} via script ${found.script}` : found.runner
}

// --- policy ---------------------------------------------------------------------------------
// What a `vibe check` run does with an E2E command: { action: 'refuse'|'skip'|'run', rule }.
// tier: task|unit|ci run outside the final gate; batch|group are the final gate. pure: classifyE2e's
// verdict. heavy: --heavy was asked for. phase: a loop's phase gate.
// rule — refuse: task | heavy · skip: stage | phase · run: reproduce | mixed | phase-mixed | final-gate.
export function e2eDecision({ stage, tier, pure = false, heavy = false, phase = false }) {
  if (tier !== 'batch' && tier !== 'group') return heavy && stage === 'production' ? { action: 'run', rule: 'reproduce' } : { action: 'refuse', rule: heavy ? 'heavy' : 'task' }
  if (phase) return pure ? { action: 'skip', rule: 'phase' } : { action: 'run', rule: stage === 'production' ? 'phase-mixed' : 'mixed' }
  if (stage === 'production') return { action: 'run', rule: 'final-gate' }
  return pure ? { action: 'skip', rule: 'stage' } : { action: 'run', rule: 'mixed' }
}

const FIX = 'remove it from the ARCH verification decision and the verification plan (/gusta update)'
const TO_CI = 'move this command to the CI tier of the ARCH verification decision or plan (/gusta update)'
const UNREADABLE = ' It was matched by name because its body cannot be read from the root package.json: if it starts no browser, call the command it runs instead of the script name.'
const staged = (stage) => stage === 'undeclared' ? 'the undeclared product stage (treated as before production)' : `product stage ${stage}`
const undeclared = (stage) => stage === 'undeclared' ? ` ${DECLARE}.` : ''

// What a result says about a skip, a design check the task tier refuses, or a run with a warning.
export function e2eHint({ stage, tier, rule, found, command }) {
  const what = describeE2e(found), unreadable = found.via === 'name' ? UNREADABLE : ''
  if (rule === 'stage') return `Skipped, not passed: ${staged(stage)} has no automated E2E (${what}). Fix: ${FIX}.${undeclared(stage)}${unreadable}`
  if (rule === 'phase') return `Skipped, not passed: a phase gate never runs E2E (${what}), at any product stage. Fix: ${stage === 'production' ? TO_CI : FIX}.${undeclared(stage)}${unreadable}`
  if (rule === 'mixed') return `Ran whole: this command mixes E2E (${what}) with other work and cannot be split here, although ${staged(stage)} has no automated E2E. Fix: split E2E out of \`${command}\` — keep the rest in this tier and drop the E2E part (/gusta update).${undeclared(stage)}`
  if (rule === 'phase-mixed') return `Ran whole, E2E included: this command mixes E2E (${what}) with other work and a phase gate cannot split it. Fix: split E2E out of \`${command}\` and move it to the CI tier (/gusta update).`
  if (rule === 'final-gate') return `E2E (${what}) ran at the final gate, but at product stage production automated E2E belongs to CI: ${TO_CI}. A timeout-only failure of it is not rerun here.`
  if (rule === 'reproduce') return `E2E (${what}) ran as a --heavy reproduction of a failed CI E2E job (product stage production): one run at a time, never to verify a change. E2E belongs to CI.`
  return `Not run: E2E (${what}) is never run at the ${tier} tier, at any product stage — run only the affected unit tests; automated E2E runs in CI only, at product stage production only.${rule === 'heavy' ? ' --heavy reproduces a failed CI E2E job at product stage production only.' : ''} If the ARCH verification decision or plan lists it at this tier, the owner removes it (/gusta update).${undeclared(stage)}${unreadable}`
}
// When every check of a final-gate tier was skipped: the result says so instead of looking verified.
export const NOTHING_RAN = 'Nothing ran: every check of this tier is E2E and was skipped by the E2E policy. This is not a pass and verifies nothing — report it as skipped, not passed.'

// A refusal (outside the final gate), not a failed check: thrown before anything runs, so nothing is
// recorded. Korean like the other vibe check refusals.
export class E2ePolicyError extends SkillPackageError {
  constructor({ stage, tier, rule, found, command }) {
    const by = found.via === 'name' ? ' 이름만으로 판단했습니다(루트 package.json에서 본문을 읽을 수 없음): 브라우저를 띄우지 않는 검사라면 실제로 실행하는 명령으로 호출하세요.' : ''
    super(`E2E 검사는 ${tier} 단계에서 실행하지 않습니다 (제품 단계 ${stage}, 감지: ${describeE2e(found)}). 이 세션에서는 브라우저를 띄우는 검사(E2E, 영향받은 스펙 하나도)를 실행하지 않습니다 — 영향받은 단위 테스트만 실행하세요. 자동 E2E는 제품 단계가 production일 때만, CI에서만 돕니다.${rule === 'heavy' ? ' --heavy 재현은 제품 단계가 production일 때만 허용합니다.' : ''}${stage === 'undeclared' ? ' 제품 단계가 선언되지 않아 production 이전으로 취급합니다: 소유자가 ARCH 제품 지원 결정에 단계를 선언합니다(/gusta update).' : ''} ARCH 검증 결정이나 검사 계획의 이 단계에 있는 명령이면 소유자가 /gusta update로 뺍니다(구현 세션은 ARCH를 고치지 않고 보고에 남깁니다).${by}`, [command])
    this.name = 'E2ePolicyError'
    Object.assign(this, { reason: 'e2e-policy', stage, tier, rule, runner: found.runner, via: found.via, ...(found.script ? { script: found.script } : {}), pure: found.pure ?? false, command })
  }
}

// One command under the policy: null when it is not E2E, else the classification with the decision
// ({ found, stage, tier, command, action, rule }).
export function judgeE2e(command, { stage, scripts = {}, tier, heavy = false, phase = false }) {
  const found = classifyE2e(command, { scripts })
  return found ? { found, stage, tier, command, ...e2eDecision({ stage, tier, pure: found.pure, heavy, phase }) } : null
}

// The commands a project declares per tier: the plan's checks when ARCH names a plan, else the
// tier commands (inferred ones included) plus the backticked commands of a `CI` tier line, which
// the tier reader keeps as guidance.
export function declaredChecks(verify = {}) {
  if (verify.plan) return verify.plan.checks.map(({ id, tier, command }) => ({ id, tier, command }))
  const checks = ['task', 'batch', 'ci'].flatMap((tier) => (verify[tier] ?? []).map((command) => ({ tier, command, ...(verify.inferred?.includes(tier) ? { inferred: true } : {}) })))
  for (const line of verify.guidance ?? []) {
    if (!/^\s*-\s*CI(?=[,:\s])/i.test(line)) continue
    for (const match of line.matchAll(/`([^`]+)`/g)) if (!checks.some((check) => check.tier === 'ci' && check.command === match[1])) checks.push({ tier: 'ci', command: match[1] })
  }
  return checks
}

// Declared checks that are E2E, with what the policy does about each:
// { level, action, tier, command, runner, pure, effect, message, split?, id?, inferred? }.
// level warning: declared against the policy — a local tier outside the final gate (refuse, any stage),
//   and before production the final gate (skip when pure, run when mixed) and the CI tier (action ci).
// level hint: the final gate at production runs it, and it belongs to CI.
// Compliant production CI commands are included only when describing the full policy to a session.
// effect: what happens, in a few words; message: the same with the fix, for the owner. split: the
// command mixes E2E with other work, so the fix is to split it, not to remove it.
export function e2eIssues({ stage, scripts = {}, checks = [], includeCompliant = false }) {
  const issues = []
  for (const check of checks) {
    const found = classifyE2e(check.command, { scripts })
    if (!found) continue
    const what = describeE2e(found)
    const fix = check.inferred ? 'it was inferred from package.json scripts: declare the tiers in the ARCH verification decision without E2E (/gusta update)' : FIX
    const add = (level, action, effect, message, extra = {}) => issues.push({ level, action, ...(check.id ? { id: check.id } : {}), tier: check.tier, command: check.command, runner: found.runner, pure: found.pure, ...(check.inferred ? { inferred: true } : {}), effect, message, ...extra })
    if (check.tier === 'ci') {
      if (belowProduction(stage)) add('warning', 'ci', 'no automated E2E before production, in CI either', `${staged(stage)} has no automated E2E, in CI either (${what}): ${fix}`)
      else if (includeCompliant) add('hint', 'ci', 'CI only', `at product stage production, automated E2E (${what}) runs in CI only`)
      continue
    }
    const { action, rule } = e2eDecision({ stage, tier: check.tier, pure: found.pure })
    if (action === 'refuse') add('warning', action, 'vibe check refuses it', `the ${check.tier} tier never runs E2E, at any product stage, so vibe check refuses it (${what}): ${fix}`)
    else if (action === 'skip') add('warning', action, 'the final gate skips it', `${staged(stage)} has no automated E2E, so the final gate skips it (${what}): ${fix}`)
    else if (rule === 'mixed') add('warning', action, 'mixes E2E with other work, so the final gate runs it whole', `it mixes E2E (${what}) with other work, so the final gate runs it whole although ${staged(stage)} has no automated E2E: split E2E out of \`${check.command}\` (/gusta update)`, { split: true })
    else add('hint', action, 'the final gate runs it; it belongs to the CI tier', `at product stage production automated E2E belongs to CI (${what}): ${TO_CI}`)
  }
  return issues
}

// Root package.json scripts; {} when the file is missing or unreadable (a script is then judged by
// its name, rule 3). deps.readSource reads the same revision as the caller's other sources.
export async function readScriptContext(root, deps = {}) {
  let pkg
  try {
    const text = deps.readSource ? await deps.readSource('package.json') : await (deps.readFile ?? readFile)(path.join(root, 'package.json'), 'utf8')
    pkg = JSON.parse(text ?? 'null')
  } catch { /* An unreadable manifest gives no commands to infer. */ }
  const scripts = pkg?.scripts, manager = String(pkg?.packageManager ?? '')
  return { scripts: scripts && typeof scripts === 'object' && !Array.isArray(scripts) ? Object.fromEntries(Object.entries(scripts).filter(([, body]) => typeof body === 'string')) : {},
    manager: manager.startsWith('pnpm') ? 'pnpm run' : manager.startsWith('yarn') ? 'yarn' : 'npm run' }
}

export async function readScripts(root, deps) {
  return (await readScriptContext(root, deps)).scripts
}

// What `vibe check` needs to judge a command: the stage and the scripts it may expand.
export async function readE2ePolicy(root, deps = {}) {
  const arch = await (async () => deps.readSource ? deps.readSource('spec/ssot/ARCH.md') : (deps.readFile ?? readFile)(path.join(root, 'spec/ssot/ARCH.md'), 'utf8'))().catch(() => '')
  return { stage: productStage(arch ?? ''), scripts: await readScripts(root, deps) }
}

// The preflight row of an unattended run. It never fails and never needs a person: declared E2E the
// policy disagrees with is a warning that names the fix, because the run goes on without it.
// batch: the run's --verify override of the ARCH batch commands.
export async function e2ePreflight(root, { verify = {}, batch } = {}, deps = {}) {
  const { stage, scripts } = await readE2ePolicy(root, deps)
  const declared = declaredChecks(verify)
  const checks = batch === undefined ? declared : [...declared.filter((check) => check.tier !== 'batch'), ...[].concat(batch).map((command) => ({ tier: 'batch', command }))]
  const issues = e2eIssues({ stage, scripts, checks }), warned = issues.filter((issue) => issue.level === 'warning')
  const name = (issue) => `${issue.tier}${issue.id ? ` ${issue.id}` : ''} \`${issue.command}\` (${issue.runner}): ${issue.effect}${issue.split ? ` — split E2E out of \`${issue.command}\`` : ''}`
  const rule = stage === 'production' ? 'automated E2E runs in CI only' : stage === 'undeclared' ? 'treated as before production, so no automated E2E' : 'no automated E2E before production'
  const declare = stage === 'undeclared' ? ` ${DECLARE}.` : ''
  if (!warned.length) return { ok: true, warning: false, stage, issues, detail: `stage ${stage}: ${rule}${issues.length ? `; ${issues.map(name).join('; ')}` : belowProduction(stage) ? ', and none is declared' : ''}.${declare}` }
  const fix = warned.every((issue) => issue.inferred) ? 'declare the tiers in the ARCH verification decision without E2E (/gusta update)' : 'remove E2E from the ARCH verification decision and the verification plan (/gusta update)'
  const effect = warned.some((issue) => issue.split) ? 'the run continues with mixed commands intact' : 'the run goes on without it'
  return { ok: true, warning: true, stage, issues, detail: `stage ${stage}: ${rule}, but E2E is declared — ${warned.map(name).join('; ')}. Fix: ${fix}; ${effect}.${declare}` }
}
