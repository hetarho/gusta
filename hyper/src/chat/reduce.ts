export type Message = { who: string; text: string };
export type Plan = {
  plan?: { steps: string[]; completed: number };
  work?: { total: number; completed: number };
  check?: { index?: number; total?: number; elapsed?: number; quiet?: number };
};
export type RunStatus = { deadline?: string | number | null; step?: string; saved?: number; held?: number };
export type RunSummary = { saved?: { title: string }[]; held?: { item: number; reason?: string }[]; unavailable?: boolean };
type Options = { text: string; options: { label: string; text?: string }[] };
type Approval = { id: string; action?: string; work?: string };

export type Conversation = {
  messages: Message[];
  partial: string;
  active: boolean;
  historyUpdated: boolean;
  plan?: Plan;
  approval?: Approval | null;
  questions?: Options[] | { count: number } | null;
  run?: { status?: RunStatus | null };
  report?: RunSummary;
  error?: string;
};

export type ChatFrame =
  | { type: 'ready' }
  | { type: 'history'; messages: Message[]; updated?: boolean }
  | { type: 'start' | 'progress' | 'notice' | 'fatal'; text: string }
  | { type: 'plan'; snapshot: Plan }
  | { type: 'answer'; text: string; error?: boolean; approval?: Approval | null }
  | { type: 'questions'; questions: Conversation['questions'] }
  | { type: 'run'; state: string; status?: RunStatus | null; summary?: RunSummary };

export type InputFrame =
  | { type: 'send'; text: string }
  | { type: 'decision'; id: string; approve: boolean }
  | { type: 'stopRun' | 'runStatus' };

export const emptyConversation: Conversation = { messages: [], partial: '', active: false, historyUpdated: false };

export function reduceConversation(state: Conversation, frame: ChatFrame): Conversation {
  switch (frame.type) {
    case 'history':
      return { ...state, messages: frame.messages, partial: '', historyUpdated: Boolean(frame.updated && state.active) };
    case 'start':
      return { ...state, messages: [...state.messages, { who: 'user', text: frame.text }],
        active: true, historyUpdated: false, partial: '', approval: null, plan: undefined, error: undefined };
    case 'progress':
      return { ...state, partial: frame.text };
    case 'plan':
      return { ...state, plan: frame.snapshot };
    case 'answer':
      return { ...state, partial: '', active: false, approval: frame.approval, historyUpdated: false,
        error: frame.error ? frame.text : undefined,
        messages: state.historyUpdated || frame.error ? state.messages : [...state.messages, { who: 'assistant', text: frame.text }] };
    case 'questions':
      return { ...state, questions: frame.questions };
    case 'run':
      return frame.state === 'working' ? { ...state, run: { status: frame.status } }
        : { ...state, run: undefined, report: frame.summary ?? state.report };
    case 'notice':
      return { ...state, messages: [...state.messages, { who: 'assistant', text: frame.text }] };
    case 'fatal':
      return { ...state, active: false, partial: '', approval: null, error: frame.text };
    default:
      return state;
  }
}
