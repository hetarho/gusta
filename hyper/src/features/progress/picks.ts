// The requests that a pick in Progress puts into the input box of a new conversation (HYPER-42). The owner can change
// them first and sends them.
import type { ProgressProposal, ProgressTask } from '../../api/progress';
import { fill, t, type Language } from '../../i18n/strings';

/** The words for the kind of a proposal, in its row and in its request. */
export const proposalKinds = {
  sketch: 'progressSketch', showcase: 'progressShowcase', yammy: 'progressYammy',
} as const satisfies Record<ProgressProposal['kind'], string>;

export function taskRequest(lang: Language, { id, title }: ProgressTask) {
  return title ? fill(t(lang, 'requestTask'), { id, title }) : fill(t(lang, 'requestTasks'), { ids: id });
}

export function allTasksRequest(lang: Language, rows: ProgressTask[]) {
  return fill(t(lang, 'requestTasks'), { ids: rows.map(({ id }) => id).join(', ') });
}

export function proposalRequest(lang: Language, { kind, id, title }: ProgressProposal) {
  return fill(t(lang, 'requestProposal'), { kind: t(lang, proposalKinds[kind]), title, id });
}
