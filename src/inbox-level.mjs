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

// The lines the CLI writes by itself: the subject of each, why it is there and what comes of it. The caller gives the detail.
export const CLI_LINES = {
  slowCheck: { about: 'speed', why: 'Moving a check changes the verification tiers in ARCH, which only a planning change may do.', result: 'Tasks finish sooner, and the check still runs once at the final gate.' },
  reviewRemains: { about: 'quality', why: 'The review still blocks this work after the last automatic repair.', result: 'The work goes on the way you decide, and the session can merge.' },
  brokenCheck: { about: 'quality', why: 'A failed check of this task holds the merge of its session.', result: 'The session merges once the failure is repaired or you accept it.' },
  unitsEnded: { about: 'upkeep', why: 'Automatic retries did not finish this task, so it waits for you.', result: 'The task starts again with a smaller split or more time.' },
  inputTooLarge: { about: 'upkeep', why: 'The input of this task is too large to send, so no session can start it.', result: 'The task starts again once its input is smaller.' },
  closeFailed: { about: 'quality', why: 'The task reported completed, but its spec close still fails after a repair.', result: 'The task closes with a valid spec.' },
  secretLeak: { about: 'security', why: 'A session wrote a secret value into its work, and only you can judge how the task may use it.', result: 'The task runs again without the value in the repository.' },
  spendCap: { about: 'cost', why: 'A toolkit reached its spend cap, and only you can allow more spending.', result: 'The tasks of the toolkit start again and can spend up to the new cap.' },
  outsideWait: { about: 'upkeep', why: 'The task waits for work that goes on outside any session.', result: 'The task goes on by itself when the command says the wait is over.' },
  login: { about: 'upkeep', why: 'Only you can sign in to this tool.', result: 'Sessions can run on this tool again.' },
  taskTaken: { about: 'record', why: 'No choice is needed: this records that the session stopped a task another one took.', result: 'The result of the other session is the one that counts.' },
  routeChanged: { about: 'record', why: 'No choice is needed: this records that a task moved to another tool or model.', result: 'The task goes on with the new tool or model.' },
  oldCapNotes: { about: 'upkeep', why: 'Older entries choose workarounds that sessions still follow, and only you can settle them.', result: 'Sessions use the built-in adapter again.' },
}
