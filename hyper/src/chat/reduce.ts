export type Message = { who: string; text: string };
export type Plan = {
  plan?: { steps: string[]; completed: number };
  work?: { total: number; completed: number };
  check?: { index?: number; total?: number; elapsed?: number; quiet?: number };
};
export type RunStatus = { deadline?: string | number | null; step?: string; saved?: number; held?: number };
export type RunSummary = { saved?: { title: string }[]; held?: { item: number; reason?: string }[]; unavailable?: boolean; limit?: string };
type Options = { text: string; options: { label: string; text?: string }[] };
type Approval = { id: string; action?: string; work?: string; preview?: string };

export type Conversation = {
  messages: Message[];
  partial: string;
  active: boolean;
  turn?: { started: number; updated: number; activity?: string };
  plan?: Plan;
  approval?: Approval | null;
  questions?: Options[] | { count: number; work?: string } | null;
  run?: { status?: RunStatus | null };
  report?: RunSummary;
  showRunSummary?: boolean;
  error?: string;
};

export type ChatFrame =
  | { type: 'ready' }
  | { type: 'history'; messages: Message[]; updated?: boolean }
  | { type: 'start' | 'notice' | 'fatal'; text: string }
  | { type: 'progress'; text: string; activity?: string }
  | { type: 'plan'; snapshot: Plan }
  | { type: 'answer'; text: string; error?: boolean; approval?: Approval | null }
  | { type: 'questions'; questions: Conversation['questions'] }
  | { type: 'run'; state: string; status?: RunStatus | null; summary?: RunSummary };

export type InputFrame =
  | { type: 'send'; text: string }
  | { type: 'decision'; id: string; approve: boolean }
  | { type: 'stopRun' | 'runStatus' | 'interrupt' };

export const emptyConversation: Conversation = { messages: [], partial: '', active: false };

export function reduceConversation(state: Conversation, frame: ChatFrame, at = 0): Conversation {
  if (state.turn) state = { ...state, turn: { ...state.turn, updated: Math.max(at, state.turn.updated) } };
  switch (frame.type) {
    case 'ready':
      return { ...state, active: false, turn: undefined, partial: '', plan: undefined, approval: null,
        questions: null, run: undefined, error: undefined };
    case 'history': {
      const last = state.messages.at(-1);
      if (frame.updated && !(state.active && last?.who === 'user' && last.text === '/clear')) return state;
      return { ...state, messages: frame.messages, partial: '' };
    }
    case 'start':
      return { ...state, messages: [...state.messages, { who: 'user', text: frame.text }],
        active: true, turn: { started: at, updated: at }, partial: '', approval: null,
        plan: undefined, error: undefined, showRunSummary: false };
    case 'progress':
      return { ...state, partial: frame.text,
        turn: state.turn && { ...state.turn, activity: frame.activity } };
    case 'plan':
      return { ...state, plan: frame.snapshot };
    case 'answer':
      return { ...state, partial: '', active: false, turn: undefined, approval: frame.approval,
        error: frame.error ? frame.text : undefined,
        messages: !frame.text.trim() || frame.error ? state.messages : [...state.messages, { who: 'assistant', text: frame.text }] };
    case 'questions':
      return { ...state, questions: frame.questions };
    case 'run':
      return frame.state === 'working' ? { ...state, run: { status: frame.status } }
        : { ...state, run: undefined, report: frame.summary ?? state.report,
          showRunSummary: Boolean(frame.summary) };
    case 'notice':
      return { ...state, messages: [...state.messages, { who: 'assistant', text: frame.text }] };
    case 'fatal':
      return { ...state, active: false, turn: undefined, partial: '', approval: null, error: frame.text };
    default:
      return state;
  }
}
