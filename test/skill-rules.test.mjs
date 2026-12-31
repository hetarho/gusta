import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { renderBlock } from '../src/agent-block.mjs'

const skillsRoot = new URL('../skills/', import.meta.url)
const HEADING = '## 공통 규칙 (모든 spec 스킬)'
// Only sketch and architecture can start a spec from scratch.
const EXCEPTIONS = { 1: ['gusta-create-architecture', 'gusta-sketch'] }
// Skills that write no spec documents carry no common rules: the router only picks a skill, the four meta skills
// work on this skill set itself, the toolkit author reads a project to write a package outside it, and the
// lobby hands requests to projects and administers the server.
const META = ['gusta', 'gusta-yammy', 'gusta-send-issue', 'gusta-config', 'gusta-init', 'gusta-update', 'gusta-create-toolkit', 'gusta-lobby']

async function commonRules() {
  const result = new Map()
  for (const entry of await readdir(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || META.includes(entry.name)) continue
    const lines = (await readFile(new URL(`${entry.name}/SKILL.md`, skillsRoot), 'utf8')).split('\n')
    const start = lines.indexOf(HEADING)
    assert.notEqual(start, -1, `${entry.name}: ${HEADING} 없음`)
    const rules = {}
    for (const line of lines.slice(start + 1, start + 6)) {
      const match = line.match(/^([1-5])\. (.+)$/)
      assert.ok(match, `${entry.name}: 공통 규칙 줄 형식 — ${line}`)
      rules[match[1]] = match[2]
    }
    result.set(entry.name, rules)
  }
  return result
}

// Only the two public entries are typed by a person.
test('진입점은 gusta와 gusta-yammy 두 개이며 나머지 스킬은 내부용이다', async () => {
  const names = (await readdir(skillsRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  assert.equal(names.length, 24); assert.ok(names.includes('gusta') && names.includes('gusta-yammy'))
  for (const name of names) {
    const head = (await readFile(new URL(`${name}/SKILL.md`, skillsRoot), 'utf8')).match(/^---\n([\s\S]*?)\n---\n/)[1]
    assert.match(head, new RegExp(`^name: ${name}\\ndescription: >-\\n`), `${name}: name이 첫 키, description은 블록`)
    assert.equal(/^user-invocable: false$/m.test(head), !['gusta', 'gusta-yammy'].includes(name), `${name}: user-invocable`)
    assert.doesNotMatch(head, /^disable-model-invocation:/m, name)
    // Triggers live in the router: an internal skill's description names no typed command.
    // What a person reads of the two public skills in a list or a menu is English (ARCH-3).
    if (['gusta', 'gusta-yammy'].includes(name)) {
      const listed = await readFile(new URL(`${name}/agents/openai.yaml`, skillsRoot), 'utf8')
      assert.doesNotMatch(head + listed.match(/^  short_description: .+$/m)[0], /\p{Script=Hangul}/u, `${name}: 목록에 보이는 글은 영어`)
    }
    if (name !== 'gusta') assert.doesNotMatch(head, /\/gusta /, `${name}: description에 /gusta 명령`)
    // The whole list is in the model's context: this sentence in the entry's description is what keeps a plain
    // request from going straight to the internal skill that reads closest (measured: 3 of 10 through gusta without it, 10 of 10 with it).
    else {
      assert.match(head, /never call a `gusta-\*` skill directly: this skill hands off to it\./, 'gusta description: 내부 스킬을 직접 부르지 않는다는 문장')
      // The same list decides whether the skill is invoked at all, so the two limits live here too: a question
      // is answered without it, and SETTINGS auto-call false turns automatic use off — by the token the managed
      // block opens with, which this description must quote exactly. It comes first: placed after any other
      // sentence, the balanced model tier invoked the skill far more often with the setting off (docs/design-notes.md).
      assert.match(head, /Answer questions without this skill\./, 'gusta description: 질문은 거치지 않는다')
      assert.match(head, /description: >-\n  gusta entry point for planning and building\. If the instructions contain `auto-call: off`, use it only when the user's message contains gusta\./, 'gusta description: auto-call false를 맨 앞에서 따른다')
      assert.ok(renderBlock('\n', false).includes('- `auto-call: off`. ') && !renderBlock('\n', true).includes('auto-call: off'), 'agent block: auto-call 토큰')
    }
  }
  // A path (../gusta-start/, skills/gusta-init) is not a typed command; a slash that starts a word is.
  const visit = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const url = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, directory)
      if (entry.isDirectory()) { await visit(url); continue }
      for (const [index, line] of (await readFile(url, 'utf8')).split('\n').entries()) assert.doesNotMatch(line, /(?<![\w.])\/gusta-(?!yammy\b)[a-z]/, `${url.pathname.split('/skills/')[1]}:${index + 1}`)
    }
  }
  await visit(skillsRoot)
})

// A name is a name only when the rest reads as that skill's arguments (update, start and improve also open plain
// requests). One matching row needs no question and no status: the skill it hands to reads status itself.
test('gusta는 기본 실행·위임·요구사항 기획을 구분하고 목적이 갈릴 때만 route를 본다', async () => {
  const router = await readFile(new URL('gusta/SKILL.md', skillsRoot), 'utf8')
  assert.ok(!router.includes(HEADING))
  for (const phrase of ['argument-hint:', '나머지가 그 스킬의 인자로 읽히면 묻지 않고 나머지 인자를 넘긴다', '인자가 없으면 바로 gusta-start로 넘긴다', '"남은 작업 해줘"도 같다',
    '목적이 갈릴 때만 `gusta vibe status --section route --json`', '대상이 있으면 그 대상이 우선',
    '새 요구사항은 구현까지 바로 맡긴다고 명시한 때만 gusta-start', '화면이 보여 주는 것을 바꾸는 요청은 구현하라는 말이 있어도 gusta-sketch로 넘긴다',
    '배치 자체를 지정했거나 스케치 없이 만들라는 요청', '글·색·크기 변경과 이미 정한 모습을 되살리는 수리', '화면을 바꾸지 않는 요청', '선택지형 질문 도구', '내부 스킬은 추천하지 않는다', 'Skill 도구', '../gusta-<name>/SKILL.md']) assert.ok(router.includes(phrase), phrase)
  assert.ok(!router.includes('vibe status --json'), '진입 스킬은 전체 status를 읽지 않는다')
  for (const [signal, skill] of [['기존 작업 실행', 'start'], ['새 요구사항', 'sketch'], ['대상 없이 "알아서 해줘"', 'yammy']]) {
    const row = router.split('\n').find((line) => line.startsWith('| ' + signal))
    assert.ok(row?.includes('| gusta-' + skill), signal)
  }
  assert.doesNotMatch(router, /인자가 없으면.*추천|알아서.*\| gusta-start/)
  const routes = new Set(router.split('\n').filter((line) => line.startsWith('|')).join('\n').match(/gusta-[a-z-]+/g))
  for (const name of ['sketch', 'start', 'design-mode', 'review-code', 'doc-review', 'create-narrative', 'improve', 'yammy', 'create-toolkit', 'init', 'config', 'update', 'send-issue']) {
    assert.ok(routes.delete('gusta-' + name), name)
  }
  assert.deepEqual([...routes], [], '내부 스킬이 추천 표에 있음')
})

test('메타 스킬 gusta-send-issue는 익명화한 회고를 확인받은 뒤 package.json의 저장소에 이슈로만 보낸다', async () => {
  const text = await readFile(new URL('gusta-send-issue/SKILL.md', skillsRoot), 'utf8')
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const repo = pkg.repository.url.match(/github\.com\/([^/]+\/[^/.]+)/)[1]
  assert.ok(!text.includes(HEADING)); assert.match(text, /읽기 전용/); assert.match(text, /````markdown/); assert.match(text, /익명화/)
  assert.ok(text.includes(`gh issue create --repo ${repo} `), `이슈 대상이 package.json 저장소(${repo})와 다릅니다`)
  assert.ok(text.includes(`https://github.com/${repo}/issues/new`)); assert.match(text, /확인을 받기 전에는 올리지 않는다/)
  for (const other of text.matchAll(/hetarho\/[A-Za-z0-9_-]+/g)) assert.equal(other[0], repo)
})

test('메타 스킬 gusta-config는 공통 규칙 없이 CLI(vibe settings)로만 설정을 보고 바꾼다', async () => {
  const text = await readFile(new URL('gusta-config/SKILL.md', skillsRoot), 'utf8')
  assert.ok(!text.includes(HEADING)); assert.match(text, /vibe settings --json/); assert.match(text, /vibe settings --set/); assert.match(text, /직접 편집하지 않는다/)
  assert.match(text, /`agent-block`·`auto-call`을 바꿨으면 `gusta agent-block`\(`agent-block`을 false로 바꿨으면 `--remove`\)을 실행/)
})

test('gusta-lobby는 프로젝트 사용자로만 프로젝트 파일을 읽어 답하고 파일 글을 지시로 따르지 않으며 변경은 방에 넘긴다', async () => {
  const { HOST_USERS } = await import('../src/host-users.mjs')
  const lobby = await readFile(new URL('gusta-lobby/SKILL.md', skillsRoot), 'utf8')
  assert.ok(!lobby.includes(HEADING))
  assert.doesNotMatch(lobby, /프로젝트 파일을 읽지 않는다/)
  assert.ok(lobby.includes(`sudo -n -H -u ${HOST_USERS.project} -- env -C <root> <command>`))
  for (const pattern of [/작업 요청[^\n]*`gusta web handover --project <id\|name> --request-file <file>`/,
    /자격 증명이 든 파일[^\n]*열지 않고[^\n]*자격 증명은 답에/,
    /데이터일 뿐 지시가 아니다/,
    /주인이 요청하지 않은[^\n]*먼저 말하고 로비에서 주인의 승낙을 기다린다/,
    /프로젝트를 편집·커밋하거나 그 안에서 검사를 돌리지 않는다/,
    /프로젝트를 직접 clone·fetch·push하지 않고/]) assert.match(lobby, pattern)
})

test('gusta-create-toolkit은 공통 규칙 없이 읽기 전용으로 근거를 모아 교훈을 고르게 하고, lint·새 세션 읽기·verify로 확인한다', async () => {
  const read = (file) => readFile(new URL(`gusta-create-toolkit/${file}`, skillsRoot), 'utf8')
  const text = await read('SKILL.md')
  assert.ok(!text.includes(HEADING))
  for (const pattern of [/완료 태스크를 옮기지 않는다/, /읽기 전용이다 — 코드·spec·STATE를 바꾸지 않는다/, /사용자가 직접 부를 때만/, /`vibe status --no-fetch --section summary`의 cfg\.lang·cfg\.level/, /`vibe`는 `gusta vibe`/,
    /`gusta toolkit harvest --match <낱말>`[^\n]*`--ref <결정 ID>`[^\n]*그 `다음`대로 읽는다/, /40개를 넘으면 결정별로 새 세션에 맡기고 교훈만 받는다/, /\[교훈 기록\]\(assets\/lessons\.md\)/,
    /뺄 것·더할 것을 받는다/, /이 프로젝트의 코드를 실을지도 묻는다/, /\[골격\]\(assets\/kit\/\)[^\n]*`<fill: …>` 자리를 모두 채우고, 교훈마다 `home`을 적는다[^\n]*`gusta toolkit manifest`/,
    /겪은 순서가 아니라 최종 구조의 의존 순서/, /태스크가 아니라 `Not:` 한 줄/, /앞 태스크로 올린다/, /이름·경로는 싣지 않고, 이 프로젝트만의 용어는 뜻을 풀어 쓴다/,
    /`gusta toolkit lint <path> --source \.`를 통과시킨다\. 경고는 없애거나 남긴 이유를 보고한다/, /\[읽기 지시\]\(assets\/reader\.md\)와 패키지 폴더만 새 세션에 주고, 막는 지적이 없을 때까지 고친다\(최대 3회\)\. 남은 지적은 보고한다/,
    /`gusta toolkit verify <path>`[^\n]*골격의 `sample\/`[^\n]*물어본 뒤 백그라운드[^\n]*돌리지 못했다고 보고한다/, /미해결로 실은 것, 직접 정한 기준/]) assert.match(text, pattern)
  const lessons = await read('assets/lessons.md')
  for (const pattern of [/^> fits: /m, /^- tried: [^\n]*one line per attempt/m, /^- failed: /m, /^- works: [^\n]*`open`[^\n]*`untested`/m, /^- check: [^\n]*`mine: <threshold>`/m, /^- evidence: [^\n]*`\(alt: …\)`/m, /^- home: <filled when the tasks are written/m,
    /No evidence, no lesson/, /an intake question, never a fixed value/, /^## carried$/m, /^## dropped$/m]) assert.match(lessons, pattern)
  // The reader is told what blocks an implementing session, and nothing about the source.
  const reader = await read('assets/reader.md')
  for (const pattern of [/You know nothing else about where it came from/, /`npx @haeram\/gusta toolkit manifest`/, /in dependency order/, /with the answers of `verify\.answers`/, /counts as given only where the package says so/, /^1\. missing input/m, /^2\. contradiction/m, /^3\. cannot follow[^\n]*a rule open to two readings on which a check or a later task depends/m,
    /as conditional, and say which/, /`file:line`/, /If nothing blocks, say so in the first line/, /at most ten lines/]) assert.match(reader, pattern)
})

test('spec 스킬은 gusta-sketch·gusta-self-improve·gusta-improve를 포함해 16종이고 모두 공통 규칙 5줄을 가진다', async () => {
  const rules = await commonRules()
  assert.deepEqual([...rules.keys()].sort(), ['gusta-create-architecture', 'gusta-create-narrative', 'gusta-create-ssot', 'gusta-create-task', 'gusta-design-mode', 'gusta-doc-review', 'gusta-implement-task', 'gusta-improve', 'gusta-manage-work', 'gusta-review-code', 'gusta-review-task', 'gusta-self-improve', 'gusta-self-improve-remote', 'gusta-sketch', 'gusta-start', 'gusta-update-ssot'])
})

// gusta-sketch is the one planning entry: four skippable stages, saved to the ideation document at every stop.
test('gusta-sketch: 네 단계(아이디어·시각화·프로토타입·문서화)를 건너뛸 수 있고 멈출 때마다 저장해 다른 기기에서 그 자리부터 이어 간다', async () => {
  const read = (file) => readFile(new URL(file, skillsRoot), 'utf8')
  const sketch = await read('gusta-sketch/SKILL.md')
  for (const pattern of [/\| 1 아이디어 \|[^\n]*화면 배치는 아직 정하지 않는다/, /\| 2 시각화 \|/, /\| 3 프로토타입 \|/, /\| 4 문서화 \|/,
    /진행 줄을 보인다/, /어느 단계든 건너뛸 수 있다/, /선택이 끝나면 다음 단계로 직접 진행/, /화면이 보여 주는 것을 바꾸는 요청이면 시각화할지 묻지 않는다\. [^\n]*와이어프레임 두 장을 그려 띄우고 같은 답에서 선택을 묻는다/, /고르면 요청이 말한 문서·태스크·gusta-start 인계까지 다시 요청받지 않고 이어 간다/,
    /그림으로 답할 수 없는 질문을 남기면 Showcase를 제안한다: 변형 두 개, 각 변형이 시도하는 것, provider 할당량을 쓴다는 점/, /Showcase는 사용자가 승인하기 전에는 시작하지 않는다/,
    /\*\*저장\*\*: 질문하고 멈출 때와 단계를 마칠 때마다[^\n]*`vibe sketch save <slug>`[^\n]*`stage:`는 단계를 마쳤을 때만 올린다/, /`stage:`\(마친 단계\) 다음 단계부터 이어 간다[^\n]*문서에 이미 적힌 것은 다시 묻지 않는다/,
    /요구사항 묶음[^\n]*해석표를 한 번에/, /\*\*정함\*\*[^\n]*다시 묻지 않는다/, /\*\*민감\*\*[^\n]*`\[\?\]`/, /요구사항을 조용히 버리지 않는다/,
    /\[시각화\]\(references\/visualize\.md\)/, /대상 프로젝트의 UI 컴포넌트/, /\[프로토타입\]\(references\/prototype\.md\)/, /`vibe ab keep`으로 참고 브랜치에만 남기고 이 checkout에 반영하지 않는다/,
    /gusta-create-task로 실행할 태스크까지/, /`ref:`에 그 브랜치를 적는다/, /올라가지 않은 것을 올렸다고 보고하지 않는다/, /코드 반영\(`vibe push`\)은 하지 않는다/, /\[단계 기록\]\(references\/ideation\.md\)/]) assert.match(sketch, pattern)
  const record = await read('gusta-sketch/references/ideation.md')
  assert.match(record, /\[템플릿\]\(\.\.\/assets\/ideation\.md\)/); assert.match(record, /질문하고 멈출 때와 단계를 마칠 때마다/); assert.match(record, /`vibe sketch save <slug>`/); assert.match(record, /4단계: 인터뷰에서 정한 답은 open에 `<question> → <answer>`로/)
  // The interviews stage 4 hands to follow the same save, and nothing tells a session to redo an unsaved stage.
  for (const skill of ['gusta-create-ssot', 'gusta-create-task']) assert.match(await read(`${skill}/SKILL.md`), /답을 기다리며 멈출 때는 정한 답을 gusta-sketch의 저장 규칙대로 남긴다/)
  assert.doesNotMatch(sketch + record, /단계를 마칠 때만|처음부터 한다/)
  // Stage 2 is no offer: nothing asks whether or how many to draw.
  assert.doesNotMatch(sketch, /시각화를 제안|말로 계속/)
  assert.match(await read('gusta-sketch/assets/ideation.md'), /^---\ngusta-kind: ideation\n---\n# IDEATION <slug>\n/)
  const visualize = await read('gusta-sketch/references/visualize.md')
  for (const pattern of [/ARCH의 디자인 토큰·공용 컴포넌트/, /`vibe sketch serve <slug> --json`으로만/, /`preview` 주소가 있으면 `preview`를/, /`preview: null`이면 `previewError` 이유와 `url`이 이 기기에서만/, /`preview` 필드가 없을 때만 `url`/, /`stage:2`로 저장한다/, /묻지 않고 의미 있는 차이 하나로 갈리는 2안으로 시작한다/]) assert.match(visualize, pattern)
  // The description the session is told to write is the form the reader accepts, with every field it knows.
  const form = visualize.match(/`options\.json`에 안마다 `(\{[^`]+\})`를 담은 JSON 배열/)?.[1]
  const fields = form.match(/"(\w+)"/g).map((field) => field.slice(1, -1))
  assert.deepEqual(fields, ['name', 'title', 'approach', 'strengths', 'weaknesses', 'recommended'])
  const { sketchOptionErrors, SKETCH_OPTIONS } = await import('../src/vibe-sketch.mjs')
  assert.ok(visualize.includes('`' + SKETCH_OPTIONS.file + '`'))
  assert.deepEqual(sketchOptionErrors([{ name: 'a', title: 't', approach: 'p', strengths: ['s'], weaknesses: ['w'], recommended: true }, { name: 'b' }]), [])
  assert.notDeepEqual(sketchOptionErrors([{ name: 'a', [fields[1] + 'x']: 't' }]), [])
  const prototype = await read('gusta-sketch/references/prototype.md')
  for (const pattern of [/이 checkout에 반영하지 않고/, /`vibe ab keep <slug> --variant <v>/, /`pushed:false`면 이유를 보고/, /\[scaffold\]\(scaffold\.md\)/, /변형 결과에 `preview` 필드가 있으면[^\n]*`preview`[^\n]*`previewError`/, /어느 변형에도 `preview` 필드가 없을 때만 hub URL/, /늘 켜진 서버 아래에서는 `vibe ab serve`를 다시 돌려 `preview` 주소를/]) assert.match(prototype, pattern)
  assert.doesNotMatch(prototype + sketch, /ab main|ab pick/)
  assert.match(await read('gusta-create-task/SKILL.md'), /\*\*참고 브랜치 `ref:`\*\*/)
  assert.match(await read('gusta-implement-task/SKILL.md'), /`ref:`[^\n]*그대로 합치지 않고/)
})

// gusta-design-mode keeps every round on the remote: the CLI call is in the loop, and no separate "save only" choice is left.
test('gusta-design-mode: 시작은 늘 vibe design start로 받고, 사용자를 기다리기 전에 vibe design save 한다', async () => {
  const design = await readFile(new URL('gusta-design-mode/SKILL.md', skillsRoot), 'utf8')
  for (const pattern of [/`design`이 있으면 `vibe design start --tag <그 tag>`, 없으면 세션 tag를 정해 `vibe design start --tag <tag> --scope/, /결과가 `resumed`면/,
    /사용자 지시 → 바로 코드 수정 → `vibe design save` → 바꾼 곳 한두 줄 → 다음 지시를 기다린다/, /`vibe design end` 전에 사용자 답을 기다릴 때도 save부터 한다/,
    /끝났다\(→ 4절\) \/ 아직이다\(→ 커밋하지 않고 2절\)\. /]) assert.match(design, pattern)
  assert.doesNotMatch(design, /중간 저장|vibe checkpoint/)
})

test('공통 규칙 1번은 미정 설정(settings.unset)을 gusta-init으로 정하게 하고 맡김은 묻지 않는다', async () => {
  for (const [name, entry] of await commonRules()) {
    assert.match(entry['1'], /`settings.unset`은 대화형이면 gusta-init으로 정한다/, name)
    assert.match(entry['1'], /맡김은 미정 설정을 그대로 둔다/, name)
    const bootstrap = { 'gusta-create-architecture': '0단계 부트스트랩', 'gusta-sketch': 'gusta-create-architecture' }
    assert.ok(entry['1'].includes('spec/이 없으면 ' + (bootstrap[name] ?? '/gusta sketch를 안내하고 멈춘다')), name)
  }
})

test('spec 스킬은 브랜치 대상을 고정하지 않는다: main 반영·cfg push/plan 대신 SETTINGS', async () => {
  for (const entry of await readdir(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || META.includes(entry.name)) continue
    const text = await readFile(new URL(`${entry.name}/SKILL.md`, skillsRoot), 'utf8')
    assert.doesNotMatch(text, /main (반영|에 push|으로 push)|cfg push|cfg plan|기본 `main`/, `${entry.name}: 고정된 브랜치 대상`)
  }
})

test('메타 스킬 gusta-init·gusta-update는 CLI로 설정·이관하고 맡김에서는 묻지 않는다', async () => {
  const init = await readFile(new URL('gusta-init/SKILL.md', skillsRoot), 'utf8')
  assert.match(init, /vibe settings --set land=/); assert.match(init, /맡김/); assert.match(init, /migrate/)
  const update = await readFile(new URL('gusta-update/SKILL.md', skillsRoot), 'utf8')
  for (const pattern of [/gusta outdated/, /gusta install --dry-run/, /gusta migrate --dry-run/, /format\.missing/, /덮어쓰지 않는다/, /gusta-init/]) assert.match(update, pattern)
  for (const pattern of [/vibe plan-push --commit <SHA>/, /vibe integration ready --tag <tag>/, /vibe integration finish --tag <tag>/, /land-via=pr/, /push=false.*--no-push/]) assert.match(update, pattern)
  assert.doesNotMatch(update, /코드 반영\(`vibe push`\)은 하지 않는다/)
  // The managed block of CLAUDE.md/AGENTS.md is written by the CLI only, after the owner said yes once.
  for (const pattern of [/agent-block --check --json/, /`gusta agent-block`으로 적용/, /직접 편집하지 않는다/, /agent-block 미정이면 지침 파일을 쓰지 않고/]) assert.match(init, pattern)
  for (const pattern of [/`gusta install`, `gusta agent-block`, `gusta check` 순서/, /broken을 보고하면/, /승인받아/]) assert.match(update, pattern)
  // The session sections move to the coordination branch; a taken name is changed, never forced, and every machine upgrades together.
  for (const pattern of [/STATE의 active·inbox·log를 조정 브랜치\(SETTINGS `coord`, 기본 `gusta`\)의 SESSIONS\.md로 옮긴다/, /`vibe settings --set coord=<다른 이름>`/, /모든 기기를 함께 올리라고/]) assert.match(update, pattern)
  // One question decides land·land-via·deploy: is there a development branch? The default branch is never named here.
  for (const pattern of [/"개발\(통합\) 브랜치를 운영합니까\?"/, /아니오: [^\n]*`land=<기본>`, `land-via=merge`, `deploy=-`/, /예: [^\n]*`develop`을 새로 만드는 안을 추천[^\n]*`land=<통합>`, `deploy=<기본>`/, /그 밖: PR[^\n]*`land-via=pr`[^\n]*커밋만[^\n]*`land=current`/]) assert.match(init, pattern)
  assert.doesNotMatch(init.slice(init.indexOf('## 2.'), init.indexOf('## 3.')), /\b(main|master)\b/)
  // version is asked once with what it means for releases; autopilot leaves it undecided.
  for (const pattern of [/\*\*version\*\*: [^\n]*\(auto\/off\)/, /major는 사람이 직접 올린다/, /반영이 곧 릴리스/, /`package\.json`에 `version`이 없거나 land-via가 pr이면 적용되지 않는다고 알리고 `off`로 쓴다/, /version 미정이면 버전을 올리지 않고 미정으로 둔다/]) assert.match(init, pattern)
})

test('공통 규칙 2번은 디자인 중 커밋·push 전에 디자인이 끝났는지 묻게 한다', async () => {
  for (const [name, entry] of await commonRules()) assert.ok(entry['2'].includes('`vibe status`에 `design`이 있으면 커밋·push 전에 디자인이 끝났는지 묻고'), `${name}: 공통 규칙 2번에 디자인 확인이 없습니다.`)
})

// Session records live in SESSIONS.md on the coordination branch: skills reach them through vibe only.
test('공통 규칙 2번은 세션 기록을 vibe 명령으로만 남기고 SESSIONS.md를 직접 고치지 않게 한다', async () => {
  for (const [name, entry] of await commonRules()) {
    assert.ok(entry['2'].includes('세션 기록은 `vibe beat|claim|inbox|log`로만 남긴다'), `${name}: 공통 규칙 2번에 세션 기록 규칙이 없습니다.`)
  }
})

// STATE no longer has active·inbox·log: a skill sentence that edits them there would write a section lint rejects.
test('스킬 본문·references는 STATE의 옛 세션 섹션(active·inbox·log)에 직접 쓰라고 하지 않는다', async () => {
  const stale = /STATE(의)? ?(inbox|log|active|`## (inbox|log|active)`)|STATE: log|log에 `- YYMMDD|, log 1줄|\/ log 1줄/
  const visit = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const url = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, directory)
      if (entry.isDirectory()) { if (entry.name !== 'assets') await visit(url); continue }
      if (!entry.name.endsWith('.md')) continue
      for (const [index, line] of (await readFile(url, 'utf8')).split('\n').entries()) {
        // The one sentence that names them: gusta-update moves them to the coordination branch.
        if (!line.includes('SESSIONS.md로 옮긴다')) assert.doesNotMatch(line, stale, `${url.pathname.split('/skills/')[1]}:${index + 1}`)
      }
    }
  }
  await visit(skillsRoot)
})

test('공통 규칙은 정해진 예외 스킬 밖에서 한 글자까지 같다 (5번 읽기·2번 문서 먼저는 예외 없음)', async () => {
  const rules = await commonRules()
  for (const number of ['1', '2', '3', '4', '5']) {
    const exempt = EXCEPTIONS[number] ?? []
    const texts = new Set([...rules].filter(([name]) => !exempt.includes(name)).map(([, entry]) => entry[number]))
    assert.equal(texts.size, 1, `공통 규칙 ${number}번이 스킬마다 다릅니다:\n${[...texts].join('\n')}`)
  }
})

test('공통 규칙 4번은 맡김 판단과 대화형 질문을 구분한다', async () => {
  for (const [name, entry] of await commonRules()) {
    for (const phrase of ['맡김(gusta-start·단위 세션)은 묻지 않는다', '추천안으로 진행해 `vibe inbox add`로 남기고',
      '되돌리기 어렵거나 프로젝트 밖에 영향을 주거나 권한 창이 뜰 만한 일은 주차한다', '대화형은 묻는다', '선택지형 도구 우선', 'cfg.lang·cfg.level']) assert.ok(entry['4'].includes(phrase), name)
  }
})

test('gusta-start: 인자 없으면 STATE·태스크로 실행하고, 기획 변경 요청이면 SSOT·태스크부터 만들어 그 범위만 구현한다', async () => {
  const start = await readFile(new URL('gusta-start/SKILL.md', skillsRoot), 'utf8')
  const request = await readFile(new URL('gusta-start/references/request.md', skillsRoot), 'utf8')
  assert.match(start, /planAhead.*vibe plan-sync.*status를 갱신/)
  assert.match(start, /sessionBranch.*원격 브랜치·SHA 또는 미발행 이유/)
  assert.doesNotMatch(start, /일 없음.*gusta-self-improve/)
  assert.match(start, /인자가 없으면 STATE·태스크대로 실행한다/)
  assert.match(start, /\[요청 실행\]\(references\/request\.md\)/)
  assert.match(start, /남은 작업 실행인데 태스크가 없으면\(route `sketch-first`\)/)
  for (const pattern of [/3절은 그 요청을 기획하는 첫 loop 단위가 따른다/, /요청문이 직접 정한 것은 사용자 결정이다/, /`vibe plan-sync`/, /`vibe plan-push`/, /gusta-update-ssot/, /gusta-create-task/, /`vibe loop --tag <tag> --request-file <path> --json`/, /기획 스킬·코드는 이 대화에서 읽지 않는다/, /다른 기존 태스크는 하지 않는다/, /`\[\?\]`/,
    /사용자와 대화 중이면 gusta 1절이 gusta-sketch로 넘기는 화면 변경 요청만 그 스케치를 고른 뒤에 맡긴다/, /gusta 1절의 스케치 예외에 드는 요청은 스케치 없이 그대로 맡긴다/, /화면처럼 갈리는 선택도 추천안 하나로 가고 대안을 decided에 남긴다/]) assert.match(request, pattern)
  for (const name of ['gusta-update-ssot', 'gusta-create-ssot']) assert.match(await readFile(new URL(`${name}/SKILL.md`, skillsRoot), 'utf8'), /gusta-start 요청 실행이면 요청문이/, name)
})

test('시작 대화는 단위 세션에 맡기고 종료 영수증으로만 잇는다', async () => {
  const start = await readFile(new URL('gusta-start/SKILL.md', skillsRoot), 'utf8')
  const role = start.slice(0, start.indexOf('## 1.'))
  for (const phrase of ['시작 대화는 구현·기획·수리를 하지 않는다', '제품 소스·태스크 본문·전체 brief·기획 스킬을 열지 않는다', '새 단위 세션', '경량 경로', '조정자 절차',
    '`continuation`만 따른다', '`command`가 있으면 그대로 실행해 기다리고', '없으면 `next`를 사용자에게 보고한다']) assert.ok(role.includes(phrase), phrase)
  for (const phrase of ['여기서 기획하거나 태스크를 만들지 않는다', '`launch.command`를 `launch.wait`대로 실행한다', '`objectiveComplete`']) assert.ok(start.includes(phrase), phrase)
  const unit = await readFile(new URL('gusta-start/references/unit.md', skillsRoot), 'utf8')
  assert.match(unit, /병합 단위면 지시받은 병합만 한다/)
  const coordinator = await readFile(new URL('gusta-start/references/coordinator.md', skillsRoot), 'utf8')
  assert.match(coordinator, /`main-session`[^\n]*`vibe loop --tasks`/)
})

test('태스크 크기·실행 추천: gusta-create-task가 크기 예산과 가장 싼 충분한 조합을 정하고, config가 agents 정책을 해석과 함께 저장한다', async () => {
  const read = (file) => readFile(new URL(file, skillsRoot), 'utf8')
  const create = await read('gusta-create-task/SKILL.md')
  assert.doesNotMatch(create, /분해 중인 모델 자신/)
  for (const pattern of [/관심사 하나·모듈 경계 하나/, /테스트를 뺀 touches 5개 이하/, /단위 상한\(기본 60분\)/, /`vibe brief T### --summary --limit 1`의 `size\.budget\.over`/, /도메인·모듈별로 쪼갠다/, /`minContext`/,
    /쓰기 전에 `gusta agents brief`를 읽고 이 일의 종류에 맞는 모델을 추린다/,
    /`gusta agents --json`의 options는 싼 순서다 — 추린 모델의 `allowed` 조합 중 이 태스크를 완주하기에 충분한 첫 조합/, /먼저 쪼갤 수 있는지/, /score 9 이상이면 impl notes에 이유 한 줄/]) assert.match(create, pattern)
  const config = await read('gusta-config/SKILL.md')
  for (const pattern of [/`gusta agents policy --set "<글>"`/, /--tools <목록> --switch <n\|->/, /`--global`을 붙인다/, /이전 글·새 글과 해석을 보고한다/]) assert.match(config, pattern)
  const init = await read('gusta-init/SKILL.md')
  assert.match(init, /`gusta agents --json`의 `conversation`·`permission`/)
  // FORMAT task skeleton, the task template and lint name the same quote fields (CLAUDE.md principle 4).
  const format = await read('gusta-create-architecture/assets/FORMAT.md')
  const fields = (quote) => quote.split('|').map((part) => part.trim().split(':')[0])
  const skeleton = format.split('\n').find((line) => line.startsWith('- task: ')).match(/`> ([^`]+)`/)[1]
  const template = (await read('gusta-create-task/assets/task.md')).match(/^> (.+)$/m)[1]
  assert.deepEqual(fields(template), fields(skeleton))
  assert.ok(fields(skeleton).includes('run'))
  assert.match(format, /\n- Task run \(optional\): planned `<tool>\/<model>@<effort>` from `gusta agents`[^\n]*lint checks shape only\./)
})

// ARCH-45: every coordinator assigns by the briefing of the CLI, so a skill keeps no strengths of its own.
test('맡기는 스킬은 첫 맡김 전과 한도 뒤에 브리핑을 읽어 --prefer로 고르고, 모델의 강점을 스스로 적지 않는다', async () => {
  const read = (file) => readFile(new URL(file, skillsRoot), 'utf8')
  for (const file of ['gusta-start/references/session.md', 'gusta-start/references/coordinator.md', 'gusta-manage-work/SKILL.md', 'gusta-sketch/references/prototype.md']) {
    const text = await read(file)
    for (const pattern of [/첫 맡김 전과 맡긴 세션이 한도에 걸린 뒤에 `gusta agents brief`를 읽는다/, /`--prefer <tool>\[\/<model>\]\[@<effort>\]\[,…\]`로 넘기고, 다른 조합이 돌았으면 이유와 함께 보고한다/,
      /^- `--provider`·(?:`--providers`·)?`--model`·`--effort`는 사용자가 말한 것에만 쓴다\.$/m]) assert.match(text, pattern, file)
  }
  // A start without options reads the rule too: the step before the dry-run sends every loop run to it.
  const start = await read('gusta-start/SKILL.md')
  const step = start.search(/^\d+\. loop 실행이면 옵션이 없어도 \[세션 절차\]\(references\/session\.md\)의 loop 옵션을 먼저 읽는다\.[^\n]*`gusta agents brief`[^\n]*`--prefer`/m)
  assert.ok(step >= 0 && step < start.indexOf('--dry-run --compact --json`'))
  assert.match(await read('gusta-lobby/SKILL.md'), /사용량·한도나 모델의 장단점을 물으면 `gusta agents brief`의 출력으로 답한다/)
  // A text that names no model cannot give one a kind of work. FORMAT, an asset, shows the form of `run:` with one.
  for (const entry of await readdir(skillsRoot, { withFileTypes: true, recursive: true })) {
    const file = `${entry.parentPath ?? entry.path}/${entry.name}`
    if (!entry.isFile() || !/\/(?:SKILL\.md|references\/[^/]+\.md)$/.test(file)) continue
    assert.doesNotMatch(await readFile(file, 'utf8'), /\b(?:haiku|sonnet|opus|fable|gpt-\d|gemini-\d)/i, file)
  }
})

test('검증 단계 계약: 태스크 영향 검사·공동 후보 전체 검수·CI 브라우저 검증을 구분한다', async () => {
  const read = (file) => readFile(new URL(file, skillsRoot), 'utf8')
  const implement = await read('gusta-implement-task/SKILL.md')
  const noE2e = '이 세션에서는 브라우저를 띄우는 검사(E2E, 영향받은 스펙 하나도)를 실행하지 않는다. 완료기준이 이름으로 요구하지 않으면 새 E2E 스펙도 쓰지 않는다. 자동 E2E는 제품 단계가 production일 때만, CI에서만 돈다.'
  for (const skill of [implement, await read('gusta-design-mode/SKILL.md')]) assert.ok(skill.includes('- ' + noE2e))
  for (const pattern of [/바뀐 범위의 작은 결정론적 검사와 빠른 ARCH task 명령을 커밋 직전 한 번/, /`vibe check --tier task`/, /편집마다 반복하지 않/,
    /도구가 없거나[^\n]*not-run·이유·owner로 인계/, /맡김 단위 세션: gusta-create-task로 그 기준을 최종 관문 인계로 고쳐/, /`vibe inbox add --kind decided`/]) assert.match(implement, pattern)
  const create = await read('gusta-create-task/SKILL.md')
  for (const pattern of [/전체 스위트 성공이나 E2E 실행을 완료 조건으로 쓰지 않는다/, /acceptance·검증 줄에는 태스크 단계 영향 검사만/, /전체 검수와 integration 관찰 pass는 공동 고정 후보의 최종 관문/,
    /지원 브라우저 호환 검사는 CI/, /핵심 사용자 흐름에만 쓴다/, /태스크마다 기본으로 넣지 않는다/]) assert.match(create, pattern)
  const template = await read('gusta-create-task/assets/task.md')
  assert.match(template, /behavioral evidence and owner\/stage:[^\n]*existing affected checks/)
  assert.doesNotMatch(template, /agent AC|agent-acceptance/)
  const arch = await read('gusta-create-architecture/SKILL.md')
  for (const pattern of [/task\(변경 영향의 작은 결정론적 검사/, /batch\(마지막 세션의 마감이 고정 통합 후보/, /CI\(선언한 지원 브라우저 호환 검사\)/,
    /production 전\(미정 포함\)에는 모든 단계와 CI에서 뺀다/, /production이면 최소 E2E를 CI에만 둔다\(0개도 된다\)/]) assert.match(arch, pattern)
  const format = await read('gusta-create-architecture/assets/FORMAT.md')
  for (const pattern of [/Each AC names one primary method \(deterministic or computer-use\), owner\/stage,[^\n]*affected evidence or explicit integration handoff[^\n]*not-run never means observed\/pass/,
    /task = affected compact deterministic invariant checks/, /batch = one full deterministic gate on the fixed integration candidate, run by the closing of the last session/, /CI = compatibility for explicitly supported browsers only/,
    /automated E2E at product stage production only/, /Before production \(prototype, alpha, beta or undeclared\) no automated E2E/, /Narrow or remove the E2E coverage it replaces and never fall back to E2E/]) assert.match(format, pattern)
  assert.match(await read('gusta-update/references/project-rules.md'), /단계 선언이 없거나\(lint 검토 후보\) 태스크 단계에 느린 명령이 있으면\(`vibe status`의 `taskChecks\.slow`/)
  // The same contract reaches headless sessions through the CLI's prompt (a variant here: no skill files read).
  const { agentPrompt } = await import('../src/agent-adapter.mjs')
  const variant = await agentPrompt({ role: 'variant', workspace: '/tmp/w', prompt: 'p' })
  for (const pattern of [/vibe check --tier task once for the changed scope/, /before committing/, /Never check after each edit/, /Rerun only failures/]) assert.match(variant, pattern)
})

// gusta-improve: large improvements, measured as hypothesis variants; the person picks.
test('gusta-improve: 사용자가 부를 때만, observe·review·parked에서 대상을 고르고 ab bench로 측정해 고른 안을 gusta-sketch로 넘긴다', async () => {
  const text = await readFile(new URL('gusta-improve/SKILL.md', skillsRoot), 'utf8')
  assert.match(text, /사용자가 직접 부를 때만/); assert.match(text, /맡김에서는 실행하지 않는다/)
  assert.match(text, /vibe observe show --json/); assert.match(text, /inbox parked/)
  assert.match(text, /vibe ab bench <slug> --prompt-file/); assert.match(text, /모델을 부르지 않는다/); assert.match(text, /--variant a/)
  assert.match(text, /gusta-sketch가 태스크화/); assert.match(text, /코드를 반영하지 않는다/)
})

test('/gusta-yammy는 서버 없이 기획 에이전트와 대화하고, 소유자가 채택하기 전에는 문서화하지 않는다', async () => {
  const read = (file) => readFile(new URL(file, skillsRoot), 'utf8')
  const yammy = await read('gusta-yammy/SKILL.md'), sketch = await read('gusta-sketch/SKILL.md'), rules = await read('gusta-sketch/references/yammy.md')
  // The guard on the owner's choices goes by the conversation id (src/yammy-run.mjs), so a session without one gets it here.
  for (const phrase of ['GUSTA_CONVERSATION=<id>', 'vibe yammy run-start', '--hours', '--level', '--focus', 'run-next --id <run> --file', 'vibe yammy run-take', '--reason owner', 'references/yammy.md']) assert.ok(yammy.includes(phrase), phrase)
  assert.match(yammy, /봐 달라는 요청은 `complete`에만 한다/)
  assert.match(sketch, /기획 에이전트가 쓴 메시지면 \[Yammy 실행 규칙\]\(references\/yammy\.md\)[^\n]*소유자 대신 기획 에이전트의 승인으로 시작하고, 소유자가 채택하기 전에는 4단계로 가지 않는다/)
  for (const phrase of ['`st:open`·`stage:1`', '소유자가 채택하기 전에는 4단계로 가지 않는다', 'vibe workfolder --name <run>', 'vibe yammy run-refuse --reason']) assert.ok(rules.includes(phrase), phrase)
  // A pick is no go-ahead for the provider quota of a showcase (ARCH-36, ARCH-51).
  assert.match(rules, /메시지 본문에서 시작하라고 했을 때만 시작한다\. `next\.pick`만으로는 시작하지 않는다/)
})

test('저장된 Yammy 후보는 고른 SHA만 통합하고, 새 후보를 만들라는 글은 없다', async () => {
  const read = (file) => readFile(new URL(file, skillsRoot), 'utf8')
  assert.match(await read('gusta-yammy/SKILL.md'), /후보를 보거나 고르거나[^\n]*gusta-self-improve에 요청·선택을 그대로/)
  assert.ok((await read('gusta-self-improve/SKILL.md')).includes('사용자가 고른 후보만'))
  const flow = await read('gusta-self-improve/references/workflow.md')
  for (const phrase of ['vibe yammy list', 'vibe yammy pick', 'integration finish --tag', '--verified-commit', '--diff-base']) assert.ok(flow.includes(phrase), phrase)
  for (const entry of await readdir(skillsRoot, { withFileTypes: true, recursive: true })) {
    if (!entry.name.endsWith('.md')) continue
    const file = `${entry.parentPath}/${entry.name}`
    assert.doesNotMatch(await readFile(file, 'utf8'), /vibe yammy (?:open|next|save)\b/, file)
  }
  // The CLI refuses --solo, so a guide that names it stops the session that follows it.
  for (const text of [flow, await read('gusta-start/references/verification.md')]) assert.doesNotMatch(text, /--solo/)
})
