import type { LiveBuild, LiveHosts, LiveState } from '../api/live';
import type { PublishRequest } from '../api/publish';

/** All times are epoch milliseconds on the mock clock. Compare them with `mockNow()` / `useNow()`, not `Date.now()`. */
export type Time = number;

export type Tool = 'claude' | 'codex' | 'agy';

export interface Project {
  id: string;
  name: string;
  description: string;
}

export interface Account {
  id: string;
  tool: Tool;
  label: string;
}

export interface Usage {
  accountId: string;
  percent: number | 'unknown';
  /** null when the tool does not report it. */
  resetsAt: Time | null;
}

export type MessageAuthor = 'owner' | 'coordinator' | 'hyper';

/**
 * sending -> sent | failed (retry with `retrySend`)
 * queued: accepted, waits for the current turn, question or run to finish
 * streaming -> sent, for coordinator and hyper messages
 */
export type MessageState = 'sending' | 'sent' | 'failed' | 'queued' | 'streaming';

export interface Message {
  id: string;
  author: MessageAuthor;
  /** Untrusted Markdown-like text: paragraphs, **bold**, `code`, fenced blocks, "- " / "1. " lists, [label](url). Never HTML. */
  text: string;
  at: Time;
  state: MessageState;
  /** Set on a hyper reply that put the request into a project's room. */
  routedTo?: string;
  /** Set on an owner message that reached the room through the lobby. */
  viaLobby?: boolean;
}

export interface ProgressStep {
  id: string;
  label: string;
  state: 'pending' | 'active' | 'done';
}

/** The latest turn's plan. It stays readable after the turn, with `active` false. */
export interface Plan {
  steps: ProgressStep[];
  active: boolean;
}

export interface QuestionOption {
  id: string;
  label: string;
  description: string;
  recommended?: boolean;
  /** A preview in the same room that shows this option. */
  previewId?: string;
}

export interface Question {
  id: string;
  text: string;
  options: QuestionOption[];
  at: Time;
  /** null while the question waits. A typed reply has `text` and no `optionId`. */
  answer: { optionId?: string; text: string; at: Time } | null;
}

export interface RunBand {
  id: string;
  statusLine: string;
  startedAt: Time;
  deadline: Time;
  currentStep: string;
  /** 1-based position of `currentStep`. */
  stepNumber: number;
  stepCount: number;
  /** Stop was pressed and the run is winding down. */
  stopping: boolean;
}

export interface Link {
  kind: 'report' | 'preview';
  label: string;
  url: string;
}

export interface Report {
  id: string;
  outcome: 'done' | 'stopped';
  title: string;
  at: Time;
  done: string[];
  decided: string[];
  parked: string[];
  checks: { label: string; state: 'passed' | 'failed' | 'not-run' }[];
  next: string[];
  links: Link[];
}

export type TimelineEntry =
  | { type: 'message'; id: string; message: Message }
  | { type: 'question'; id: string; question: Question }
  | { type: 'report'; id: string; report: Report };

export interface Preview {
  id: string;
  name: string;
  kind: 'branch' | 'variant';
  state: 'starting' | 'live' | 'stopped';
  url: string;
}

export interface Room {
  projectId: string;
  /** Everything said in the room, oldest first. */
  timeline: TimelineEntry[];
  plan: Plan | null;
  /** While set, the room is locked and the run band replaces the composer. */
  run: RunBand | null;
  previews: Preview[];
  accountId: string;
  unread: number;
}

/** Derived by `roomStatus()`; never stored. */
export type RoomStatus = 'idle' | 'working' | 'question' | 'running' | 'ended';

export interface Notice {
  id: string;
  kind: 'done' | 'question' | 'stopped' | 'account-switch';
  projectId: string;
  summary: string;
  at: Time;
  read: boolean;
  /** Report link first, then preview links. */
  links: Link[];
  /** Only for account-switch. */
  accounts?: { fromId: string; toId: string };
}

export interface Lobby {
  /** Owner and hyper messages, oldest first. */
  messages: Message[];
  /** Newest first. */
  notices: Notice[];
}

export interface Connection {
  /** connecting: first load (?mock=slow). lost -> reconnecting -> online. */
  state: 'connecting' | 'online' | 'lost' | 'reconnecting';
  since: Time;
}

export type MockMode = 'default' | 'empty' | 'error' | 'slow';

/** What one project hosts, and what Live asks about it. */
export interface MockProduct {
  /**
   * `addresses` is derived from `base` and the connected host names, `lastBuild` from `failed` and `builds`.
   * No saved value is kept, only its name.
   */
  live: Omit<LiveState, 'addresses' | 'lastBuild'>;
  /** The address under the preview base. null before the first publishing. */
  base: string | null;
  hosts: LiveHosts['names'];
  values: string[];
  /** The release branch, oldest first. Its last commit is what Live publishes. */
  log: { id: string; subject: string }[];
  /** The build records of the kept versions, by version id. */
  builds: Record<string, LiveBuild>;
  /** The record of the last publishing when it failed. */
  failed: LiveBuild | null;
  requests: PublishRequest[];
}

export interface MockState {
  connection: Connection;
  projects: Project[];
  rooms: Record<string, Room | undefined>;
  lobby: Lobby;
  accounts: Account[];
  usage: Usage[];
  /** By project id. A project without an entry is not set up. */
  live: Record<string, MockProduct | undefined>;
}
