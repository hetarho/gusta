import test from 'node:test'
import assert from 'node:assert/strict'
import { productStage, stageRule, belowProduction, NO_E2E, NOTHING_RAN, classifyE2e, isE2eCommand, describeE2e, e2eDecision, judgeE2e, e2eHint, E2ePolicyError,
  declaredChecks, e2eIssues, readScripts, readE2ePolicy, e2ePreflight } from '../src/e2e-policy.mjs'
import { SkillPackageError } from '../src/errors.mjs'

const arch = (stage, status = 'o', extra = '') => `# ARCH\n> r1 | architecture\n\n## decisions\n- ARCH-1 [o] runtime: node\n- ARCH-2 [${status}] Product stage and support scope\n  - product-stage: ${stage}\n  - supported-browsers: Chrome latest stable\n${extra}\n## chg\n- r1 261101 initial\n`
const STAGES = ['prototype', 'alpha', 'beta', 'production', 'undeclared']

test('the stage comes from the one approved product-support decision, else it is undeclared and counts as before production', () => {
  for (const stage of ['prototype', 'alpha', 'beta', 'production']) assert.equal(productStage(arch(stage)), stage)
  assert.equal(productStage(arch('Beta')), 'beta')
  // Nothing is guessed: no ARCH, no decision, an open or rejected one, an unknown value, two approved ones.
  for (const text of [undefined, '', '# ARCH\n> r1 | architecture\n\n## decisions\n- ARCH-1 [o] runtime: node\n', arch('beta', '?'), arch('beta', 'x'), arch('preview'),
    arch('beta', 'o', '- ARCH-3 [o] Another policy\n  - product-stage: production\n'), arch('beta', 'o', '  - product-stage: production\n')]) assert.equal(productStage(text), 'undeclared')
  // A fenced example and the change log are not decisions.
  const fence = '`'.repeat(3)
  assert.equal(productStage(`# ARCH\n## decisions\n${fence}markdown\n- ARCH-1 [o] Example\n  - product-stage: production\n${fence}\n\n## chg\n- product-stage: alpha\n`), 'undeclared')
  assert.deepEqual(STAGES.map(belowProduction), [true, true, true, false, true])
  assert.equal(stageRule('beta'), 'no automated E2E before production; never start a browser test in this session')
  assert.equal(stageRule('production'), 'automated E2E runs in CI only; never start a browser test in this session')
  assert.equal(stageRule('undeclared'), 'treated as before production: no automated E2E; never start a browser test in this session. The owner declares the stage in the ARCH product-support decision (/gusta update)')
})

test('the sentence every implementing session reads is the contract wording, byte for byte', () => {
  assert.equal(NO_E2E, "Never start a browser or run E2E/Playwright-style tests in this session — not one affected spec, not for evidence — and write no new E2E spec unless the task's acceptance names it. Automated E2E runs in CI only, at product stage production only; the single local path is `vibe check --heavy`, which the CLI allows at production alone.")
})

const scripts = { test: 'node --test', lint: 'eslint .', build: 'tsc -p .', e2e: 'playwright test', check: 'npm run lint && npm test && npm run e2e', 'test:e2e': 'vitest run --dir test/e2e',
  'cy:run': 'cypress run', smoke: 'start-server-and-test dev http://localhost:3000 cy:run', web: 'pnpm --filter web test:e2e', loop: 'npm run loop', all: 'turbo run test:e2e',
  'playwright:install': 'playwright install --with-deps', browser: 'npm run playwright:install && npm run e2e', prehooked: 'npm run build', hooked: 'playwright test' }
const judged = (command, known = scripts) => classifyE2e(command, { scripts: known })
// What makes it E2E, without the pure/mixed verdict (tested on its own below).
const found = (command, known) => { const result = judged(command, known); if (!result) return null; const { pure, ...match } = result; return match }

test('a runner program in command position is E2E, through launchers, nested shells and package scripts', () => {
  const direct = { 'npx playwright test': 'playwright', 'pnpm exec playwright test tests/login.spec.ts': 'playwright', 'yarn playwright test --grep @smoke': 'playwright',
    'yarn run playwright test': 'playwright', 'npx playwright@1.50 test': 'playwright', 'npx -y @playwright/test test': 'playwright', 'node ./node_modules/@playwright/test/cli.js test': 'playwright',
    'npx playwright install && npx playwright test': 'playwright', 'CI=1 cross-env BASE=x playwright test': 'playwright', 'dotenv -e .env.test -- playwright test': 'playwright',
    'xvfb-run --auto-servernum --server-args="-screen 0 1280x720x24" npx playwright test': 'playwright', 'timeout 300 playwright test': 'playwright',
    "sh -c 'cd web && npx playwright test'": 'playwright', 'concurrently "npm run dev" "playwright test"': 'playwright', 'pnpm --filter web exec playwright test': 'playwright',
    'cypress run --spec cypress/e2e/a.cy.ts': 'cypress', 'cypress open': 'cypress', 'node_modules/.bin/cypress run': 'cypress', 'npx wdio run wdio.conf.ts': 'webdriverio', 'wdio': 'webdriverio',
    'selenium-side-runner suite.side': 'selenium', 'npx testcafe chrome tests/': 'testcafe', 'nightwatch --env chrome': 'nightwatch', 'protractor conf.js': 'protractor',
    'codeceptjs run --steps': 'codeceptjs', 'detox test -c ios.sim.debug': 'detox', 'maestro test flow.yaml': 'maestro' }
  for (const [command, runner] of Object.entries(direct)) assert.deepEqual(found(command), { runner, via: 'command' }, command)
  assert.deepEqual(found('npm run e2e'), { runner: 'playwright', via: 'script', script: 'e2e' })
  assert.deepEqual(found('npm run check'), { runner: 'playwright', via: 'script', script: 'check' }, 'followed through the scripts a script starts')
  assert.deepEqual(found('pnpm run cy:run'), { runner: 'cypress', via: 'script', script: 'cy:run' })
  assert.deepEqual(found('npm run smoke'), { runner: 'cypress', via: 'script', script: 'smoke' }, 'a script runner names scripts as arguments')
  assert.deepEqual(judged('npm test', { test: 'node --test', posttest: 'npm run browser', browser: 'playwright test' }), { runner: 'playwright', via: 'script', script: 'test', pure: false })
  assert.deepEqual(judged('npm test', { pretest: 'playwright test', test: 'true' }), { runner: 'playwright', via: 'script', script: 'test', pure: true })
  assert.equal(found('npm run loop'), null, 'a script that calls itself ends')
  assert.equal(isE2eCommand('npm run e2e', { scripts }), true); assert.equal(isE2eCommand('npm test', { scripts }), false)
  for (const empty of [undefined, null, '', '  ']) assert.equal(classifyE2e(empty), null)
})

test('a generic runner is E2E only when a configuration option names a browser driver', () => {
  const options = { 'vitest run --browser.enabled --browser.provider playwright': 'playwright', 'jest --preset jest-puppeteer': 'puppeteer', 'jest --config=jest.puppeteer.config.js': 'puppeteer', 'npx mocha --require ./test/puppeteer-setup.js': 'puppeteer',
    'vitest run -c vitest.playwright.config.ts': 'playwright', 'node --import ./test/setup-playwright.mjs --test': 'playwright', 'jest --testEnvironment jest-environment-selenium': 'selenium',
    'jest --env=webdriver': 'webdriverio' }
  for (const [command, runner] of Object.entries(options)) assert.deepEqual(found(command), { runner, via: 'option' }, command)
})

test('selecting tests, installing a runner and a readable script named e2e are not E2E', () => {
  for (const command of ['node --version', 'npm test', 'pnpm exec vitest related --run src/a.ts', 'go test ./...', 'pytest tests/e2e',
    // which tests are selected never classifies
    'vitest run test/e2e/login.test.ts', 'vitest run src/puppeteer-helpers.test.ts', 'node --test test/e2e-policy.test.mjs', 'jest -t puppeteer', 'jest -t "playwright test"', 'vitest -t "npm run e2e"', 'echo "cd app && cypress run"', 'jest e2e', 'eslint test/wdio cypress',
    // a readable body decides, whatever the script is called
    'npm run test:e2e', 'pnpm run test:e2e', 'npm run test:e2e -- --workspace=web',
    // installing or managing a runner is not a run
    'playwright install --with-deps', 'npx playwright show-report', 'yarn playwright install', 'npm run playwright:install', 'cypress install', 'cypress verify', 'pnpm add -D cypress', 'npm i -D testcafe',
    'pnpm puppeteer browsers install chrome', 'wdio config', 'detox build', 'rm -rf nightwatch', 'bun test',
    // the filter or project a task is sent to is not its name
    'pnpm --filter web-e2e lint', 'turbo run lint --filter web-e2e', 'turbo run build lint test', 'nx lint web-e2e', 'nx run web-e2e:lint', 'nx run-many --target=build', 'npm run e2e:report',
    `node -e 'require("fs").appendFileSync(process.env.RUNS,"x");console.log("FAIL e2e checkout");process.exit(1)'`]) assert.equal(found(command), null, command)
})

test('a name decides only when the body cannot be read: missing, in another package, or a turbo/nx task', () => {
  const named = (script) => ({ runner: 'script-name', via: 'name', script })
  assert.deepEqual(found('npm run test:e2e', {}), named('test:e2e'), 'no package.json scripts')
  assert.deepEqual(found('npm run missing:e2e'), named('missing:e2e'))
  for (const command of ['pnpm --filter web run test:e2e', 'pnpm --filter web test:e2e', 'yarn workspace web test:e2e', 'npm run test:e2e -w web', 'npm run test:e2e --workspace=web', 'pnpm -r test:e2e'])
    assert.deepEqual(found(command), named('test:e2e'), command)
  assert.deepEqual(found('npm --prefix web run e2e'), named('e2e'), 'the root script of the same name is not the one that runs')
  assert.deepEqual(found('npm run web'), named('test:e2e'), 'a readable script that sends the run to another package')
  for (const [command, task] of [['turbo run test:e2e', 'test:e2e'], ['npm run all', 'test:e2e'], ['nx e2e web-e2e', 'e2e'], ['npx nx run web-e2e:e2e', 'e2e'], ['nx affected -t lint,e2e', 'e2e'], ['nx run-many --target=e2e', 'e2e']])
    assert.deepEqual(found(command), named(task), command)
  for (const name of ['e2e', 'e2e:ci', 'test:end-to-end', 'end2end', 'cy:run', 'test.playwright', 'cypress:headless']) assert.deepEqual(found(`npm run ${name}`, {}), named(name), name)
  for (const name of ['test', 'build', 'lint:e2e', 'e2e:build', 'typecheck:cypress', 'playwright', 'cypress']) assert.equal(found(`npm run ${name}`, {}), null, name)
  assert.equal(describeE2e(named('test:e2e')), 'script name test:e2e'); assert.equal(describeE2e({ runner: 'playwright', via: 'script', script: 'e2e' }), 'playwright via script e2e')
  assert.equal(describeE2e({ runner: 'cypress', via: 'command' }), 'cypress')
})

test('pure: every simple command the line starts is an E2E run, so skipping it skips nothing else', () => {
  for (const command of ['npx playwright test', 'playwright test tests/login.spec.ts', 'CI=1 npx playwright test --grep "checkout flow"', 'npm run e2e', 'npm run e2e; npm run e2e', 'pnpm run cy:run',
    // nothing of its own: a directory change, an env export, the runner's own install, a log pipe
    'cd web && npx playwright test', 'export CI=1 && cypress run', 'npx playwright install && npx playwright test', 'yarn playwright install && yarn playwright test', 'npx playwright test 2>&1 | tee e2e.log',
    "sh -c 'cd web && npx playwright test'", 'xvfb-run --auto-servernum --server-args="-screen 0 1280x720x24" npx playwright test',
    // a server started for the test is the test's
    'npm run smoke', 'start-server-and-test dev http://localhost:3000 cy:run', "start-server-and-test 'http-server -c-1' 8080 'cypress run'",
    // a script whose body is only E2E (its install step included), and one that is itself named like a program
    'npm run browser', 'jest --preset jest-puppeteer',
    // by name, when the body cannot be read
    'npm run missing:e2e', 'pnpm --filter web test:e2e', 'turbo run test:e2e', 'pnpm turbo run test:e2e', 'npm run all', 'nx run-many --target=e2e']) assert.equal(judged(command)?.pure, true, command)
  assert.deepEqual(judged('npm run playwright', { playwright: 'playwright test' }), { runner: 'playwright', via: 'script', script: 'playwright', pure: true }, 'a script named like the program is still a script')
})

test('mixed: E2E beside other work cannot be split, and whatever cannot be placed is mixed', () => {
  for (const command of ['npm test && npx playwright test', 'npm run lint && npx playwright test tests/a.spec.ts', 'npm run build && npm run e2e', 'npx playwright test; npm test', 'npm run check',
    // a script runner over several scripts, a quoted command that is not sh -c
    'concurrently "npm run dev" "playwright test"', 'run-s lint e2e', 'run-p test e2e',
    // a task list with a task that is not E2E, an npm pre-hook that does other work
    'turbo run build test:e2e', 'nx affected -t lint,e2e', 'npm run hooked',
    "sh -c 'npm test && npx playwright test'", 'make check && cypress run', 'npx playwright test | node scripts/report.mjs']) assert.equal(judged(command)?.pure, false, command)
})

test('the decision: refuse outside the final gate, skip pure and run mixed before production, run at production, skip pure at a phase gate', () => {
  for (const pure of [true, false]) {
    // task tier and every other run outside the final gate: refused at every stage, pure or mixed
    for (const tier of ['task', 'unit', 'ci']) for (const stage of STAGES) assert.deepEqual(e2eDecision({ stage, tier, pure }), { action: 'refuse', rule: 'task' }, `${tier} ${stage}`)
    // --heavy there reproduces a failed CI E2E job, at production only
    assert.deepEqual(e2eDecision({ stage: 'production', tier: 'task', pure, heavy: true }), { action: 'run', rule: 'reproduce' })
    for (const stage of ['prototype', 'alpha', 'beta', 'undeclared']) assert.deepEqual(e2eDecision({ stage, tier: 'task', pure, heavy: true }), { action: 'refuse', rule: 'heavy' }, stage)
    for (const tier of ['batch', 'group']) {
      // the final gate: --heavy changes nothing there (the host always asks for it)
      for (const heavy of [false, true]) {
        for (const stage of ['prototype', 'alpha', 'beta', 'undeclared']) assert.deepEqual(e2eDecision({ stage, tier, pure, heavy }), pure ? { action: 'skip', rule: 'stage' } : { action: 'run', rule: 'mixed' }, `${tier} ${stage}`)
        assert.deepEqual(e2eDecision({ stage: 'production', tier, pure, heavy }), { action: 'run', rule: 'final-gate' })
      }
      // a phase gate skips pure E2E at every stage; a mixed command still runs
      for (const stage of STAGES) assert.deepEqual(e2eDecision({ stage, tier, pure, phase: true }), pure ? { action: 'skip', rule: 'phase' } : { action: 'run', rule: stage === 'production' ? 'phase-mixed' : 'mixed' }, `phase ${stage}`)
    }
  }
  assert.deepEqual(e2eDecision({ stage: 'beta', tier: 'batch' }), { action: 'run', rule: 'mixed' }, 'unknown purity is mixed: never skip what may hold other work')
  assert.equal(judgeE2e('npm test', { stage: 'beta', scripts, tier: 'batch' }), null)
  assert.deepEqual(judgeE2e('npm run e2e', { stage: 'beta', scripts, tier: 'batch' }), { found: { runner: 'playwright', via: 'script', script: 'e2e', pure: true }, stage: 'beta', tier: 'batch', command: 'npm run e2e', action: 'skip', rule: 'stage' })
  assert.deepEqual(judgeE2e('npm run check', { stage: 'beta', scripts, tier: 'batch' }).rule, 'mixed')
  assert.deepEqual(judgeE2e('npm run e2e', { stage: 'production', scripts, tier: 'batch', phase: true }).action, 'skip')
})

test('a refusal states the rule and what to do instead; skips, warnings and hints name the fix', () => {
  const playwright = { runner: 'playwright', via: 'command', pure: true }
  const task = new E2ePolicyError({ stage: 'beta', tier: 'task', rule: 'task', found: playwright, command: 'npx playwright test' })
  assert.ok(task instanceof SkillPackageError)
  assert.deepEqual([task.name, task.reason, task.stage, task.tier, task.rule, task.runner, task.via, task.pure, task.command, task.details], ['E2ePolicyError', 'e2e-policy', 'beta', 'task', 'task', 'playwright', 'command', true, 'npx playwright test', ['npx playwright test']])
  assert.match(task.message, /^E2E 검사는 task 단계에서 실행하지 않습니다 \(제품 단계 beta, 감지: playwright\)\. 이 세션에서는 브라우저를 띄우는 검사\(E2E, 영향받은 스펙 하나도\)를 실행하지 않습니다 — 영향받은 단위 테스트만 실행하세요\. 자동 E2E는 제품 단계가 production일 때만, CI에서만 돕니다\. ARCH 검증 결정이나 검사 계획의 이 단계에 있는 명령이면 소유자가 \/gusta update로 뺍니다\(구현 세션은 ARCH를 고치지 않고 보고에 남깁니다\)\.$/)
  const heavy = new E2ePolicyError({ stage: 'undeclared', tier: 'task', rule: 'heavy', found: { runner: 'cypress', via: 'script', script: 'e2e', pure: false }, command: 'npm run e2e' })
  assert.match(heavy.message, /감지: cypress via script e2e.*--heavy 재현은 제품 단계가 production일 때만 허용합니다\. 제품 단계가 선언되지 않아 production 이전으로 취급합니다: 소유자가 ARCH 제품 지원 결정에 단계를 선언합니다\(\/gusta update\)\./)
  assert.deepEqual([heavy.script, heavy.pure], ['e2e', false])
  const byName = { runner: 'script-name', via: 'name', script: 'test:e2e', pure: true }
  assert.match(new E2ePolicyError({ stage: 'beta', tier: 'task', rule: 'task', found: byName, command: 'x' }).message, /감지: script name test:e2e.*이름만으로 판단.*실제로 실행하는 명령으로 호출/)
  const hint = (rule, stage, extra = {}) => e2eHint({ stage, tier: 'batch', rule, found: playwright, command: 'npm run check', ...extra })
  assert.equal(hint('stage', 'beta'), 'Skipped, not passed: product stage beta has no automated E2E (playwright). Fix: remove it from the ARCH verification decision and the verification plan (/gusta update).')
  assert.equal(hint('stage', 'undeclared'), 'Skipped, not passed: the undeclared product stage (treated as before production) has no automated E2E (playwright). Fix: remove it from the ARCH verification decision and the verification plan (/gusta update). The owner declares the stage in the ARCH product-support decision (/gusta update).')
  assert.match(hint('stage', 'beta', { found: byName }), /\(script name test:e2e\).*matched by name/)
  assert.equal(hint('phase', 'alpha'), 'Skipped, not passed: a phase gate never runs E2E (playwright), at any product stage. Fix: remove it from the ARCH verification decision and the verification plan (/gusta update).')
  assert.match(hint('phase', 'production'), /^Skipped, not passed: a phase gate never runs E2E \(playwright\), at any product stage\. Fix: move this command to the CI tier/)
  assert.equal(hint('mixed', 'beta'), 'Ran whole: this command mixes E2E (playwright) with other work and cannot be split here, although product stage beta has no automated E2E. Fix: split E2E out of `npm run check` — keep the rest in this tier and drop the E2E part (/gusta update).')
  assert.match(hint('mixed', 'undeclared'), /the undeclared product stage \(treated as before production\) has no automated E2E\. Fix: split E2E out of `npm run check`.*The owner declares the stage/)
  assert.equal(hint('phase-mixed', 'production'), 'Ran whole, E2E included: this command mixes E2E (playwright) with other work and a phase gate cannot split it. Fix: split E2E out of `npm run check` and move it to the CI tier (/gusta update).')
  assert.equal(hint('final-gate', 'production'), 'E2E (playwright) ran at the final gate, but at product stage production automated E2E belongs to CI: move this command to the CI tier of the ARCH verification decision or plan (/gusta update). A timeout-only failure of it is not rerun here.')
  assert.match(hint('reproduce', 'production'), /^E2E \(playwright\) ran as a --heavy reproduction of a failed CI E2E job \(product stage production\).*E2E belongs to CI\.$/)
  // Design verification lists task-tier refusals alongside checks that did run.
  assert.match(e2eHint({ stage: 'production', tier: 'task', rule: 'task', found: playwright, command: 'x' }), /^Not run: E2E \(playwright\) is never run at the task tier, at any product stage — run only the affected unit tests;.*the owner removes it \(\/gusta update\)\.$/)
  assert.match(e2eHint({ stage: 'beta', tier: 'task', rule: 'heavy', found: playwright, command: 'x' }), /--heavy reproduces a failed CI E2E job at product stage production only/)
  assert.match(NOTHING_RAN, /^Nothing ran: .*not a pass/)
})

test('declared E2E checks: what the policy does with each, and which ones lint and preflight warn about', () => {
  const checks = [{ tier: 'task', command: 'npx playwright test --grep @smoke' }, { tier: 'task', command: 'npm test' }, { tier: 'batch', command: 'npm run e2e' }, { tier: 'batch', command: 'npm run check' }, { tier: 'ci', command: 'npm run e2e' }]
  const rows = (stage) => e2eIssues({ stage, scripts, checks }).map(({ level, action, tier, runner, pure }) => [level, action, tier, runner, pure])
  for (const stage of ['prototype', 'alpha', 'beta', 'undeclared']) assert.deepEqual(rows(stage), [['warning', 'refuse', 'task', 'playwright', true], ['warning', 'skip', 'batch', 'playwright', true], ['warning', 'run', 'batch', 'playwright', false], ['warning', 'ci', 'ci', 'playwright', true]], stage)
  assert.deepEqual(rows('production'), [['warning', 'refuse', 'task', 'playwright', true], ['hint', 'run', 'batch', 'playwright', true], ['hint', 'run', 'batch', 'playwright', false]])
  assert.equal(e2eIssues({ stage: 'production', scripts, checks, includeCompliant: true }).at(-1).effect, 'CI only')
  assert.deepEqual(e2eIssues({ stage: 'beta', scripts, checks: [{ tier: 'task', command: 'npm test' }, { tier: 'batch', command: 'npm run lint' }] }), [], 'a project without E2E has no issue')
  const [skip, mixed] = e2eIssues({ stage: 'beta', scripts, checks: [{ id: 'browser', tier: 'batch', command: 'npm run e2e' }, { id: 'all', tier: 'batch', command: 'npm run check' }] })
  assert.deepEqual([skip.id, skip.command, skip.effect], ['browser', 'npm run e2e', 'the final gate skips it'])
  assert.equal(skip.message, 'product stage beta has no automated E2E, so the final gate skips it (playwright via script e2e): remove it from the ARCH verification decision and the verification plan (/gusta update)')
  assert.deepEqual([mixed.effect, mixed.split, skip.split], ['mixes E2E with other work, so the final gate runs it whole', true, undefined])
  assert.match(mixed.message, /^it mixes E2E \(playwright via script check\) with other work, so the final gate runs it whole although product stage beta has no automated E2E: split E2E out of `npm run check` \(\/gusta update\)$/)
  assert.match(e2eIssues({ stage: 'beta', scripts, checks: [{ tier: 'batch', command: 'npm run e2e', inferred: true }] })[0].message, /inferred from package\.json scripts: declare the tiers/)
  assert.match(e2eIssues({ stage: 'undeclared', scripts, checks: [checks[4]] })[0].message, /^the undeclared product stage \(treated as before production\) has no automated E2E, in CI either/)
  // What a project declares: the plan when ARCH names one, else the tier commands and the commands of a CI tier line.
  assert.deepEqual(declaredChecks({ task: ['a'], batch: ['b'], ci: [], inferred: ['batch'], guidance: ['  - CI, after push: `npm run e2e` on GitHub Actions.', '  - batch prose `not a command`'] }),
    [{ tier: 'task', command: 'a' }, { tier: 'batch', command: 'b', inferred: true }, { tier: 'ci', command: 'npm run e2e' }])
  assert.deepEqual(declaredChecks({ task: ['ignored'], plan: { checks: [{ id: 'unit', tier: 'task', command: 'npm test', inputs: ['.'] }] } }), [{ id: 'unit', tier: 'task', command: 'npm test' }])
  assert.deepEqual(declaredChecks(), [])
})

test('scripts and stage are read through injected sources, and a missing or broken manifest is no scripts', async () => {
  const files = { 'package.json': JSON.stringify({ scripts: { e2e: 'playwright test', bad: 1 } }), 'spec/ssot/ARCH.md': arch('alpha') }
  const readSource = async (file) => files[file] ?? null
  assert.deepEqual(await readScripts('/project', { readSource }), { e2e: 'playwright test' })
  assert.deepEqual(await readE2ePolicy('/project', { readSource }), { stage: 'alpha', scripts: { e2e: 'playwright test' } })
  const readFile = async (file) => { if (file === '/project/package.json') return '{broken'; throw Object.assign(new Error('missing'), { code: 'ENOENT' }) }
  assert.deepEqual(await readE2ePolicy('/project', { readFile }), { stage: 'undeclared', scripts: {} })
  assert.deepEqual(await readScripts('/project', { readSource: async () => null }), {})
})

test('preflight never stops a run: declared E2E the policy disagrees with is a warning that names the fix', async () => {
  const project = (stage) => ({ readSource: async (file) => ({ 'package.json': JSON.stringify({ scripts }), ...(stage ? { 'spec/ssot/ARCH.md': arch(stage) } : {}) })[file] ?? null })
  const verify = { task: ['npm test'], batch: ['npm run e2e', 'npm run check'], ci: [], guidance: [] }
  const warned = await e2ePreflight('/project', { verify }, project('beta'))
  assert.deepEqual([warned.ok, warned.warning, warned.stage, warned.issues.map((issue) => issue.action)], [true, true, 'beta', ['skip', 'run']])
  assert.equal(warned.detail, 'stage beta: no automated E2E before production, but E2E is declared — batch `npm run e2e` (playwright): the final gate skips it; batch `npm run check` (playwright): mixes E2E with other work, so the final gate runs it whole — split E2E out of `npm run check`. Fix: remove E2E from the ARCH verification decision and the verification plan (/gusta update); the run continues with mixed commands intact.')
  // The run's --verify override replaces the ARCH batch commands, both ways.
  assert.deepEqual(await e2ePreflight('/project', { verify, batch: ['npm test'] }, project('beta')), { ok: true, warning: false, stage: 'beta', issues: [], detail: 'stage beta: no automated E2E before production, and none is declared.' })
  const overridden = await e2ePreflight('/project', { verify: { ...verify, batch: ['npm test'] }, batch: ['npx playwright test'] }, project('alpha'))
  assert.equal(overridden.warning, true); assert.match(overridden.detail, /batch `npx playwright test` \(playwright\): the final gate skips it/)
  // A plan check is named by its id; a task-tier E2E check is refused at every stage; CI-only E2E before production is said too.
  const plan = { checks: [{ id: 'unit', tier: 'task', command: 'npm test' }, { id: 'smoke', tier: 'task', command: 'npx playwright test --grep @smoke' }, { id: 'browser', tier: 'ci', command: 'npm run e2e' }] }
  const planned = await e2ePreflight('/project', { verify: { ...verify, plan } }, project('prototype'))
  assert.match(planned.detail, /task smoke `npx playwright test --grep @smoke` \(playwright\): vibe check refuses it; ci browser `npm run e2e` \(playwright\): no automated E2E before production, in CI either\. Fix:/)
  const production = await e2ePreflight('/project', { verify: { ...verify, plan } }, project('production'))
  assert.deepEqual([production.ok, production.warning], [true, true]); assert.match(production.detail, /^stage production: automated E2E runs in CI only, but E2E is declared — task smoke `npx playwright test --grep @smoke` \(playwright\): vibe check refuses it\. Fix:/)
  // The final gate at production runs declared E2E: said, not warned.
  assert.deepEqual([(await e2ePreflight('/project', { verify }, project('production'))).warning, (await e2ePreflight('/project', { verify }, project('production'))).detail],
    [false, 'stage production: automated E2E runs in CI only; batch `npm run e2e` (playwright): the final gate runs it; it belongs to the CI tier; batch `npm run check` (playwright): the final gate runs it; it belongs to the CI tier.'])
  // No approved stage: before production, and the owner is told to declare it — with or without declared E2E.
  const undeclared = await e2ePreflight('/project', { verify }, project(null))
  assert.deepEqual([undeclared.ok, undeclared.warning, undeclared.stage], [true, true, 'undeclared'])
  assert.match(undeclared.detail, /^stage undeclared: treated as before production, so no automated E2E, but E2E is declared — .*the run continues with mixed commands intact\. The owner declares the stage in the ARCH product-support decision \(\/gusta update\)\.$/)
  assert.equal((await e2ePreflight('/project', { verify: { task: ['npm test'], batch: ['npm run lint'], ci: [], guidance: [] } }, project(null))).detail,
    'stage undeclared: treated as before production, so no automated E2E, and none is declared. The owner declares the stage in the ARCH product-support decision (/gusta update).')
  assert.match((await e2ePreflight('/project', { verify: { ...verify, batch: ['npm run e2e'], inferred: ['batch'] } }, project('beta'))).detail, /Fix: declare the tiers in the ARCH verification decision without E2E \(\/gusta update\); the run goes on without it\.$/)
})
