// What an inbox line says (ARCH-48): its subject, the level that follows from it, and three parts of text —
// why the owner must choose, what the product becomes, the detail. Text in, text out: no file, no model.

export const INBOX_SUBJECTS = Object.freeze({ direction: 1, cost: 1, deletion: 1, privacy: 1, security: 1,
  experience: 2, quality: 3, speed: 3, upkeep: 3, record: 4 })
export const INBOX_LEVELS = [1, 2, 3, 4]
// The parts in the order of the line. max: the most characters of a why or a result.
export const INBOX_PARTS = ['why', 'result', 'detail']
export const INBOX_PART = { max: 200 }
// Between the parts: `|` and quotes occur in texts.
export const PART_SEPARATOR = '¦'
// The clause of a wait, after the detail: ` — until@<host>: \`<command>\`` (src/external-wait.mjs).
export const UNTIL_CLAUSE = / — until@([^\s:`]+): `(.+)`$/

const JOIN = ` ${PART_SEPARATOR} `
export const levelOf = (subject) => Object.hasOwn(INBOX_SUBJECTS, subject ?? '') ? INBOX_SUBJECTS[subject] : null
// How many entries each level holds. none: saved without a level.
export const levelName = (entry) => `${entry.level ?? 'none'}`
export const countByLevel = (entries) => Object.fromEntries([...INBOX_LEVELS.map(String), 'none'].map((name) => [name, entries.filter((entry) => levelName(entry) === name).length]))

// The text after `<refs>: ` of a line. until: the clause as waitText writes it, or ''.
export const gradedText = (subject, { why, result, detail }, until = '') => `${[`L${levelOf(subject)} ${subject}`, why, result, detail].join(JOIN)}${until}`

// A saved text read back. Everything is null for a line without a level, and for one whose level is not
// its subject's: a cost can never show at level 2.
export function readGraded(text) {
  const [head, ...parts] = `${text ?? ''}`.replace(UNTIL_CLAUSE, '').split(JOIN)
  const [, level, subject] = head.match(/^L([1-4]) ([a-z]+)$/) ?? []
  if (parts.length !== INBOX_PARTS.length || parts.some((part) => !part.trim() || part.includes(PART_SEPARATOR)) || !level || levelOf(subject) !== Number(level)) return { level: null, subject: null, why: null, result: null, detail: null }
  return { level: Number(level), subject, ...Object.fromEntries(INBOX_PARTS.map((name, index) => [name, parts[index]])) }
}

// What keeps these parts out of a line: `missing` names, and a sentence for each part that cannot be written.
export function partProblems(parts) {
  const missing = INBOX_PARTS.filter((name) => !parts[name]?.trim())
  const wrong = INBOX_PARTS.filter((name) => !missing.includes(name)).flatMap((name) => [
    ...(/[\r\n]/.test(parts[name]) ? [`${name}에 줄바꿈이 있습니다`] : []),
    ...(parts[name].includes(PART_SEPARATOR) ? [`${name}에 구분 기호 ${PART_SEPARATOR}가 있습니다`] : []),
    ...(/ — until@[^\s:`]+: `/.test(parts[name]) ? [`${name}에 until@ 절이 있습니다(--until로 줍니다)`] : []),
    ...(name !== 'detail' && [...parts[name]].length > INBOX_PART.max ? [`${name}가 ${INBOX_PART.max}자를 넘습니다(${[...parts[name]].length}자)`] : []),
  ])
  return { missing, wrong }
}

// The lines a refusal carries: a session reads them as its instruction.
export const PART_RULES = [
  `옵션 넷: --about <주제> --why <왜 owner가 골라야 하는지 한 문장, ${INBOX_PART.max}자까지> --result <승인하면 제품이 어떻게 되는지 한 문장, ${INBOX_PART.max}자까지> --detail <질문·고른 안·다른 안·이유, 주차면 필요한 것>`,
  `주제: ${Object.keys(INBOX_SUBJECTS).join('|')} (단계는 CLI가 정한다)`,
  '--file은 why:·result:·detail: 세 줄이다(주제는 --about으로).',
]

// Text the CLI builds into a part of its own line: a refused line would be lost.
export const plainPart = (text) => `${text ?? ''}`.replace(new RegExp(`\\s*[\\r\\n${PART_SEPARATOR}]+\\s*`, 'g'), ' ').trim()

// The lines the CLI writes by itself: the subject of each, why it is there and what comes of it, as [English, Korean].
const CLI_LINES = {
  slowCheck: { about: 'speed', why: ['Moving a check changes the verification tiers in ARCH, which only a planning change may do.', '검사를 옮기면 ARCH의 검증 단계가 바뀌고, 그것은 기획 변경으로만 할 수 있습니다.'],
    result: ['Tasks finish sooner, and the check still runs once at the final gate.', '태스크가 더 빨리 끝나고, 그 검사는 최종 관문에서 한 번 돕니다.'] },
  reviewRemains: { about: 'quality', why: ['The review still blocks this work after the last automatic repair.', '마지막 자동 수리 뒤에도 리뷰가 이 작업을 막고 있습니다.'],
    result: ['The work goes on the way you decide, and the session can merge.', '정한 대로 작업을 이어 가고 세션이 합쳐질 수 있습니다.'] },
  reviewMissing: { about: 'quality', why: ['No review of this finished task gave a verdict, and that holds the merge of its session.', '끝난 이 태스크의 리뷰가 판정을 내지 못했고, 그래서 세션의 병합이 멈춰 있습니다.'],
    result: ['The task is reviewed again, and the session merges once a review gives a verdict.', '태스크를 다시 리뷰하고, 리뷰가 판정을 내면 세션이 합쳐집니다.'] },
  brokenCheck: { about: 'quality', why: ['A failed check of this task holds the merge of its session.', '이 태스크의 실패한 검사가 세션의 병합을 막고 있습니다.'],
    result: ['The session merges once the failure is repaired or you accept it.', '실패를 고치거나 받아들이면 세션이 합쳐집니다.'] },
  unitsEnded: { about: 'upkeep', why: ['Automatic retries did not finish this task, so it waits for you.', '자동 재시도로 이 태스크를 끝내지 못해 결정을 기다립니다.'],
    result: ['The task starts again with a smaller split or more time.', '더 작게 나누거나 시간을 늘려 태스크를 다시 시작합니다.'] },
  inputTooLarge: { about: 'upkeep', why: ['The input of this task is too large to send, so no session can start it.', '이 태스크의 입력이 너무 커서 어떤 세션도 시작할 수 없습니다.'],
    result: ['The task starts again once its input is smaller.', '입력이 작아지면 태스크를 다시 시작합니다.'] },
  closeFailed: { about: 'quality', why: ['The task reported completed, but its spec close still fails after a repair.', '태스크가 완료로 보고됐지만 수리 뒤에도 spec 마감이 실패합니다.'],
    result: ['The task closes with a valid spec.', 'spec이 올바른 상태로 태스크가 닫힙니다.'] },
  secretLeak: { about: 'security', why: ['A session wrote a secret value into its work, and only you can judge how the task may use it.', '세션이 작업에 secret 값을 썼고, 태스크가 그 값을 어떻게 쓸지는 소유자만 판단할 수 있습니다.'],
    result: ['The task runs again without the value in the repository.', '저장소에 그 값이 없는 상태로 태스크를 다시 실행합니다.'] },
  spendCap: { about: 'cost', why: ['A toolkit reached its spend cap, and only you can allow more spending.', '툴킷이 지출 한도에 닿았고, 더 쓰는 것은 소유자만 허락할 수 있습니다.'],
    result: ['The tasks of the toolkit start again and can spend up to the new cap.', '툴킷의 태스크가 다시 시작되고 새 한도까지 지출할 수 있습니다.'] },
  outsideWait: { about: 'upkeep', why: ['The task waits for work that goes on outside any session.', '태스크가 세션 밖에서 진행되는 일을 기다립니다.'],
    result: ['The task goes on by itself when the command says the wait is over.', '명령이 끝났다고 알리면 태스크가 저절로 이어집니다.'] },
  login: { about: 'upkeep', why: ['Only you can sign in to this tool.', '이 도구에는 소유자만 로그인할 수 있습니다.'],
    result: ['Sessions can run on this tool again.', '세션이 이 도구를 다시 쓸 수 있습니다.'] },
  taskTaken: { about: 'record', why: ['No choice is needed: this records that the session stopped a task another one took.', '고를 것은 없습니다. 다른 세션이 가져간 태스크를 이 세션이 멈췄다는 기록입니다.'],
    result: ['The result of the other session is the one that counts.', '다른 세션의 결과를 따릅니다.'] },
  routeChanged: { about: 'record', why: ['No choice is needed: this records that a task moved to another tool or model.', '고를 것은 없습니다. 태스크를 다른 도구나 모델로 옮겼다는 기록입니다.'],
    result: ['The task goes on with the new tool or model.', '새 도구나 모델로 태스크를 이어 갑니다.'] },
  oldCapNotes: { about: 'upkeep', why: ['Older entries choose workarounds that sessions still follow, and only you can settle them.', '예전 줄이 고른 우회 방법을 세션이 아직 따르고 있고, 그 줄은 소유자만 정리할 수 있습니다.'],
    result: ['Sessions use the built-in adapter again.', '세션이 내장 어댑터를 다시 씁니다.'] },
}
export const CLI_LINE_NAMES = Object.keys(CLI_LINES)
// The text of [English, Korean] for the owner: Korean for cfg.lang ko, English for any other language (ARCH-35).
export const inLang = (text, lang) => Array.isArray(text) ? text[/^ko\b/i.test(lang ?? '') ? 1 : 0] : text
// The subject and the parts of one of those lines. detail: [English, Korean], or one text where the CLI has no other.
export const cliLine = (name, lang, detail) => ({ about: CLI_LINES[name].about, why: inLang(CLI_LINES[name].why, lang), result: inLang(CLI_LINES[name].result, lang), detail: plainPart(inLang(detail, lang)) })
