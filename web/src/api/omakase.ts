// Yammy Omakase (WEB-68 to WEB-70): the sheet, the room's state and the record, as the server says them. The server's side of
// this contract is in src/web-contract.mjs.
import contract from '@contract';
import type { Language } from '../i18n/strings';
import type { Room } from './transport';

export type OmakaseState = 'discussing' | 'planning' | 'proposing' | 'building' | 'checking' | 'publishing' | 'asking' | 'resting' | 'taken' | 'away';
export type OmakaseStep = 'trying' | 'discussing' | 'planning' | 'proposing' | 'foundation' | 'design' | 'building' | 'checking' | 'publishing' | 'waiting' | 'resting' | 'asking';
export type OmakaseRound = 'ideas' | 'objections' | 'vote';
export type OmakaseFeatureState = 'planned' | 'working' | 'landed' | 'left' | 'dropped';
export type OmakaseEndReason = 'trials' | 'period' | 'error' | 'foundation' | 'left-in-row' | 'nothing-landed' | 'no-idea' | 'blocked' | 'publish';
export type OmakaseRefusal = keyof typeof contract.omakaseRefusals;
export type OmakaseAnswer = 'stop' | 'go-on' | 'take' | 'approve' | 'another' | 'more' | 'away';

export const OMAKASE_HOURS: readonly number[] = contract.omakaseHours;
export const OMAKASE_DEFAULT_HOURS: number = contract.omakaseDefaultHours;
export const OMAKASE_TEXT_LENGTH: number = contract.omakaseTextLength;

/** The body of each answer. */
export type OmakaseBodies = {
  stop: Record<string, never>; 'go-on': Record<string, never>; take: Record<string, never>;
  approve: { version: number }; another: { text?: string };
  more: { hours: number; text: string; language: Language }; away: { yes: true };
};
/** `language`: that of the screen at the press. */
export type OmakaseStart = { hours: number; direction?: string; language: Language; press: string };

const roomPath = (path: string, project: string) => path.replace(':id', encodeURIComponent(project));
/** `GET` reads the sheet, `POST` starts. */
export const omakasePath = contract.routes.omakase.path;
export const roomOmakasePath = (project: string) => roomPath(contract.routes.roomOmakase.path, project);
export const omakaseTrialPath = (project: string) => roomPath(contract.routes.openOmakaseTrial.path, project);
export type TrialRefusal = keyof typeof contract.omakaseTrialRefusals;
export const omakaseLanguagePath = (project: string) => roomPath(contract.routes.languageOmakase.path, project);
export const omakasePicturePath = (project: string, look: string, index: number) =>
  roomPath(contract.routes.omakasePicture.path, project).replace(':look', encodeURIComponent(look)).replace(':picture', String(index));
const ANSWER_ROUTES = {
  stop: contract.routes.stopOmakase, 'go-on': contract.routes.goOnOmakase, take: contract.routes.takeOmakase,
  approve: contract.routes.approveOmakase, another: contract.routes.anotherOmakase, more: contract.routes.moreOmakase,
  away: contract.routes.awayOmakase,
};
export const omakaseAnswerPath = (project: string, answer: OmakaseAnswer) => roomPath(ANSWER_ROUTES[answer].path, project);

export type OmakaseAgent = { tool: string; ready: boolean; reason: string | null };
export type OmakaseSheet = { agents: OmakaseAgent[]; refusal: OmakaseRefusal | null; hours: number[]; atWork: number };
export type OmakaseStarted = { room: string; conversation: string };
export type OmakaseRefused = { reason: OmakaseRefusal };

/** `planned` is 0 before the plan. `named` false: the screen's own words stand in place of the room's name. */
export type OmakaseRoom = {
  step: OmakaseStep; landed: number; planned: number; deadline: string; state: OmakaseState; named: boolean;
  waitUntil: string | null; conversation: string;
};
export type ListedRoom = Room & { omakase?: OmakaseRoom | null };

/** `number`: from 1, what tells participants apart where `tool` is not told (an external session). */
export type OmakaseParticipant = { id: string; number: number; tool: string | null; model: string | null; replaces: string | null };
/** `points`: those of the ideas after this message. `text` is '' in an event for a message that was sent before. */
export type OmakaseMessage = {
  id: string; round: OmakaseRound; participant: string; line: string; text: string;
  objections: { idea: string; text: string }[]; points: Record<string, number>; at: string;
};
export type OmakaseIdea = {
  id: string; name: string; purpose: string; message: string; points: number; barred: boolean;
  withdrawn: { reason: string; message: string } | null;
  rejected: { reason: 'common' | 'late'; message: string } | null;
};
export type OmakaseFeature = { id: string; title: string; want: string; state: OmakaseFeatureState; reason: string | null };
export type OmakaseDecision = { id: string; at: string; about: string; choice: string; reason: string };
export type OmakaseLook = {
  id: string; feature: string; at: string; seen: boolean; state: 'open' | 'done' | 'skipped';
  pictures: { path: string; width: number }[];
  changes: { kind: 'add' | 'change' | 'drop' | 'reorder' | 'revisit' | 'concept'; feature: string | null; reason: string; decision: string }[];
};
export type OmakaseAdvice = { id: string; at: string; text: string; readAt: string | null };
export const REPORT_KEYS = ['what', 'why', 'value', 'appeal', 'audience'] as const;
export type OmakaseReport = Record<typeof REPORT_KEYS[number], { line: string; detail: string }> & {
  differences?: { line: string; why: string }[]; seen?: boolean;
};
export type OmakaseAsk = {
  report?: OmakaseReport;
  deployed: boolean; reason: OmakaseEndReason | null; address: string | null; purpose: string; landed: string[];
  left: { title: string; reason: string }[]; missing: string[];
};
export type OmakasePlan = {
  name: string; purpose: string; who: string; instead: string; better: string; features: { title: string; want: string }[]; without: string[];
};
export type OmakaseChange = { part: string; kind: 'new' | 'changed' | 'gone'; text: string };
/** One version of a proposal. The versions of one proposal share `cycle` and `discussion`. */
export type OmakaseProposal = {
  version: number; at: string; cycle: number; discussion: number; plan: OmakasePlan; changes: OmakaseChange[];
  questions: {
    question: string; mark: string; state: 'passed' | 'changed' | 'untried'; value: string; how: string; limits: string;
    judges: string[]; missed: string | null; change: string | null;
  }[];
  objection: { text: string; answer: string } | null;
  departure: { what: string; why: string; better: string } | null;
  beforeCore: boolean; canOpen: boolean;
  approvedAt: string | null; turnedDown: { at: string; text: string | null } | null;
};
/** `by`: `owner` or a participant id. `answers`: the messages of the owner it answers. `version`: the one it brought. */
export type OmakaseTalk = {
  id: string; at: string; cycle: number; discussion: number; by: string; text: string; answers: string[]; version: number | null;
};
/** Every text of it was written by a session or the owner and is shown as plain text. */
export type OmakaseRecord = {
  state: OmakaseState; step: OmakaseStep; deadline: string; hours: number; direction: string; cycle: number; waitUntil: string | null;
  /** Where the stage stands, after a take-over too. '' from a server that does not tell it. */
  conversation: string;
  participants: OmakaseParticipant[]; orchestrator: string | null; messages: OmakaseMessage[]; ideas: OmakaseIdea[];
  /** The newest last. `answering`: a message of the owner has no answer yet. */
  proposals: OmakaseProposal[]; talk: OmakaseTalk[]; answering: boolean;
  product: { name: string; purpose: string }; features: OmakaseFeature[]; looks: OmakaseLook[]; decisions: OmakaseDecision[]; advice: OmakaseAdvice[];
  end: { reason: OmakaseEndReason; at: string } | null; ask: OmakaseAsk | null;
};

type Fields = Record<string, unknown>;
const fields = (value: unknown) => (value && typeof value === 'object' ? value : {}) as Fields;
const text = (value: unknown) => typeof value === 'string' ? value : '';
const orNull = (value: unknown) => text(value) || null;
const count = (value: unknown) => typeof value === 'number' && value > 0 ? value : 0;
const list = <T>(value: unknown, read: (item: unknown) => T | undefined) =>
  Array.isArray(value) ? value.flatMap((item) => read(item) ?? []) : [];
const oneOf = <T extends string>(names: readonly string[], value: unknown) =>
  typeof value === 'string' && names.includes(value) ? value as T : undefined;
const refusalOf = (value: unknown) => oneOf<OmakaseRefusal>(Object.keys(contract.omakaseRefusals), value);
const endOf = (value: unknown) => oneOf<OmakaseEndReason>(contract.omakaseEndReasons, value);
const stateOf = (value: unknown) => oneOf<OmakaseState>(contract.omakaseStates, value);
const stepOf = (value: unknown) => oneOf<OmakaseStep>(contract.omakaseSteps, value);
const word = (value: unknown) => text(value) || undefined;

export function readOmakaseSheet(data: unknown): OmakaseSheet | undefined {
  const { agents, refusal, hours, atWork } = fields(data);
  if (!Array.isArray(agents)) return undefined;
  return {
    agents: list(agents, (item) => {
      const { tool, ready, reason } = fields(item);
      return text(tool) ? { tool: text(tool), ready: ready === true, reason: orNull(reason) } : undefined;
    }),
    refusal: refusalOf(refusal) ?? null,
    hours: list(hours, (item) => count(item) || undefined),
    atWork: count(atWork),
  };
}

export function readOmakaseStarted(data: unknown): OmakaseStarted | undefined {
  const { room, conversation } = fields(data);
  return text(room) && text(conversation) ? { room: text(room), conversation: text(conversation) } : undefined;
}

/** `data`: that of the refused request. */
export function readOmakaseRefusal(data: unknown): OmakaseRefused | undefined {
  const { reason } = fields(data);
  const known = refusalOf(reason);
  return known && { reason: known };
}

/** The `omakase` of a room. null: an ordinary room, or one taken over. */
export function readOmakaseRoom(data: unknown): OmakaseRoom | null {
  const { step, landed, planned, deadline, state, named, waitUntil, conversation } = fields(data);
  const knownStep = stepOf(step), knownState = stateOf(state);
  if (!knownStep || !knownState) return null;
  return {
    step: knownStep, landed: count(landed), planned: count(planned), deadline: text(deadline), state: knownState,
    named: named === true, waitUntil: orNull(waitUntil), conversation: text(conversation),
  };
}

const WORKING: readonly OmakaseState[] = ['discussing', 'planning', 'proposing', 'building', 'checking', 'publishing', 'resting'];
/** Whether the end is still to come, also while a proposal waits. */
export function omakaseWorks(data: unknown) {
  const room = readOmakaseRoom(data);
  return Boolean(room && WORKING.includes(room.state));
}

function readMessage(data: unknown): OmakaseMessage | undefined {
  const { id, round, participant, line, text: words, objections, points, at } = fields(data);
  const known = oneOf<OmakaseRound>(contract.omakaseRounds, round);
  if (!text(id) || !known) return undefined;
  return {
    id: text(id), round: known, participant: text(participant), line: text(line), text: text(words),
    objections: list(objections, (item) => {
      const { idea, text: said } = fields(item);
      return text(idea) ? { idea: text(idea), text: text(said) } : undefined;
    }),
    points: Object.fromEntries(Object.entries(fields(points)).map(([idea, value]) => [idea, count(value)])),
    at: text(at),
  };
}

function readIdea(data: unknown): OmakaseIdea | undefined {
  const { id, name, purpose, message, points, barred, withdrawn, rejected } = fields(data);
  if (!text(id)) return undefined;
  const gone = fields(withdrawn), rejection = fields(rejected);
  const reason = oneOf<'common' | 'late'>(contract.omakaseRejections, rejection.reason);
  return {
    id: text(id), name: text(name), purpose: text(purpose), message: text(message), points: count(points), barred: barred === true,
    withdrawn: withdrawn ? { reason: text(gone.reason), message: text(gone.message) } : null,
    rejected: reason && typeof rejection.message === 'string' && rejection.message ? { reason, message: rejection.message } : null,
  };
}

function readLook(data: unknown): OmakaseLook | undefined {
  const { id, feature, at, state, seen, pictures, changes } = fields(data);
  const known = oneOf<OmakaseLook['state']>(['open', 'done', 'skipped'], state);
  if (!known || !text(id) || !text(feature)) return undefined;
  // Keep the original positions. The picture route uses the index, never the captured path.
  const images = list(pictures, (item) => ({ path: text(fields(item).path), width: count(fields(item).width) }));
  return {
    id: text(id), feature: text(feature), at: text(at), state: known, seen: seen === true && images.length > 0, pictures: images,
    changes: list(changes, (item) => {
      const { kind, feature, reason, decision } = fields(item);
      const action = oneOf<OmakaseLook['changes'][number]['kind']>(['add', 'change', 'drop', 'reorder', 'revisit', 'concept'], kind);
      return action ? { kind: action, feature: orNull(feature), reason: text(reason), decision: text(decision) } : undefined;
    }),
  };
}

function plainLine(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value.trim());
}

function readHandover(data: unknown): OmakaseReport | undefined {
  const source = fields(data), report = {} as OmakaseReport;
  for (const key of REPORT_KEYS) {
    const { line, detail } = fields(source[key]);
    if (!plainLine(line) || !plainLine(detail)) return undefined;
    report[key] = { line, detail };
  }
  if (!Object.hasOwn(source, 'differences') && !Object.hasOwn(source, 'seen')) return report;
  const { differences, seen } = source;
  if (!Array.isArray(differences) || typeof seen !== 'boolean') return undefined;
  report.seen = seen;
  report.differences = [];
  for (const entry of differences) {
    const { line, why } = fields(entry);
    if (!plainLine(line) || !plainLine(why)) return undefined;
    report.differences.push({ line, why });
  }
  return report;
}

function readAsk(data: unknown): OmakaseAsk | null {
  if (!data || typeof data !== 'object') return null;
  const { deployed, reason, address, purpose, landed, left, missing } = fields(data);
  return {
    report: readHandover(fields(data).report),
    deployed: deployed === true, reason: endOf(reason) ?? null, address: orNull(address), purpose: text(purpose),
    landed: list(landed, word),
    left: list(left, (item) => {
      const { title, reason: why } = fields(item);
      return text(title) ? { title: text(title), reason: text(why) } : undefined;
    }),
    missing: list(missing, word),
  };
}

function readProposal(data: unknown): OmakaseProposal | undefined {
  const { version, at, cycle, discussion, plan: planned, changes, approvedAt, turnedDown } = fields(data);
  const { questions, objection, departure, beforeCore, canOpen } = fields(data);
  const plan = fields(planned), turned = fields(turnedDown);
  if (!count(version) || !text(plan.name)) return undefined;
  return {
    version: count(version), at: text(at), cycle: count(cycle), discussion: count(discussion),
    plan: {
      name: text(plan.name), purpose: text(plan.purpose), who: text(plan.who), instead: text(plan.instead), better: text(plan.better),
      features: list(plan.features, (item) => {
        const { title, want } = fields(item);
        return text(title) ? { title: text(title), want: text(want) } : undefined;
      }),
      without: list(plan.without, word),
    },
    changes: list(changes, (item) => {
      const { part, kind, text: said } = fields(item), known = oneOf<OmakaseChange['kind']>(['new', 'changed', 'gone'], kind);
      return text(part) && known ? { part: text(part), kind: known, text: text(said) } : undefined;
    }),
    questions: list(questions, item => {
      const { question, mark, state, value, how, limits, judges, missed, change } = fields(item);
      const known = oneOf<OmakaseProposal['questions'][number]['state']>(['passed', 'changed', 'untried'], state);
      return known && text(question) ? {
        question: text(question), mark: text(mark), state: known, value: text(value), how: text(how), limits: text(limits),
        judges: list(judges, word), missed: orNull(missed), change: orNull(change),
      } : undefined;
    }),
    objection: objection ? { text: text(fields(objection).text), answer: text(fields(objection).answer) } : null,
    departure: departure ? {
      what: text(fields(departure).what), why: text(fields(departure).why), better: text(fields(departure).better),
    } : null,
    beforeCore: beforeCore === true, canOpen: canOpen === true,
    approvedAt: orNull(approvedAt), turnedDown: turnedDown ? { at: text(turned.at), text: orNull(turned.text) } : null,
  };
}

function readTalk(data: unknown): OmakaseTalk | undefined {
  const { id, at, cycle, discussion, by, text: said, answers, version } = fields(data);
  if (!text(id)) return undefined;
  return {
    id: text(id), at: text(at), cycle: count(cycle), discussion: count(discussion), by: text(by), text: text(said),
    answers: list(answers, word), version: count(version) || null,
  };
}

/** The answer of `GET` and of each answer, and the data of an `omakase` event. */
export function readOmakaseRecord(data: unknown): OmakaseRecord | undefined {
  const record = fields(data);
  const state = stateOf(record.state), step = stepOf(record.step);
  if (!state || !step) return undefined;
  const product = fields(record.product), end = fields(record.end), reason = endOf(end.reason);
  return {
    state, step, deadline: text(record.deadline), hours: count(record.hours), direction: text(record.direction),
    cycle: count(record.cycle), waitUntil: orNull(record.waitUntil), conversation: text(record.conversation),
    participants: list(record.participants, (item) => {
      const { id, number, tool, model, replaces } = fields(item);
      return text(id) ? { id: text(id), number: count(number), tool: orNull(tool), model: orNull(model), replaces: orNull(replaces) } : undefined;
    }).map((participant, index) => ({ ...participant, number: participant.number || index + 1 })),
    orchestrator: orNull(record.orchestrator),
    messages: list(record.messages, readMessage),
    ideas: list(record.ideas, readIdea),
    proposals: list(record.proposals, readProposal), talk: list(record.talk, readTalk), answering: record.answering === true,
    product: { name: text(product.name), purpose: text(product.purpose) },
    features: list(record.features, (item) => {
      const { id, title, want, state: at, reason: why } = fields(item);
      const known = oneOf<OmakaseFeatureState>(contract.omakaseFeatureStates, at);
      return text(id) && known ? { id: text(id), title: text(title), want: text(want), state: known, reason: orNull(why) } : undefined;
    }),
    looks: list(record.looks, readLook),
    decisions: list(record.decisions, (item) => {
      const { id, at, about, choice, reason: why } = fields(item);
      return text(id) ? { id: text(id), at: text(at), about: text(about), choice: text(choice), reason: text(why) } : undefined;
    }),
    advice: list(record.advice, (item) => {
      const { id, at, text: said, readAt } = fields(item);
      return text(id) ? { id: text(id), at: text(at), text: text(said), readAt: orNull(readAt) } : undefined;
    }),
    end: reason ? { reason, at: text(end.at) } : null,
    ask: readAsk(record.ask),
  };
}

/** The record of an event on top of the one read before: a message sent before keeps its text. */
export function mergeOmakaseRecord(before: OmakaseRecord | undefined, changed: OmakaseRecord): OmakaseRecord {
  const texts = new Map(before?.messages.map((message) => [message.id, message.text]));
  return { ...changed, messages: changed.messages.map((message) => message.text ? message : { ...message, text: texts.get(message.id) ?? '' }) };
}
