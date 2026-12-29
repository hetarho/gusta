// The words of `/gusta-yammy`. The web client bundles this module (web/src/features/yammy/message.ts), so that it judges a
// typed message as the server does: it imports nothing.
export const yammyCommand = /^\/gusta-yammy(?=\s|$)/u

// A request to show or choose a saved candidate (ARCH-50) stays a message of its conversation (WEB-28): it names a candidate
// and what to do with it, names the id of one, or is nothing but such a word.
const CANDIDATE = /\bcandidates?\b|후보/iu, CANDIDATE_ID = /\byammy[:/]\S/iu
const CHOOSES = /\b(?:show|list|open|choose|pick|select|apply|adopt|drop|discard|compare)\b|보기|보여|목록|선택|골라|고르|고를|고른|반영|적용|채택|버려|비교|열어/iu
const CHOICE_ALONE = /^(?:show|list|choose|pick|select|apply|adopt|choices|보기|목록|선택|반영)(?:[\s,#]+(?:all|\d+번?|[0-9a-f]{7,40}))*$/iu
const chooses = text => CANDIDATE_ID.test(text) || CANDIDATE.test(text) && CHOOSES.test(text) || CHOICE_ALONE.test(text)

// Whether a typed line starts a run (WEB-28).
export const startsRun = line => yammyCommand.test(line) && !chooses(line.replace(yammyCommand, '').trim())
