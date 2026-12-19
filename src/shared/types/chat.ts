import type { AiRunV2FailureCategory } from './aiRunV2';
import type {
  AgentActivityItem,
  HarnessAreaId,
  HarnessContextRef,
} from './chatHarness';
import type { EffortLevel } from './effort';

export type ChatMessageRole = 'user' | 'agent' | 'tool' | 'system';

export type AgentModuleId =
  | 'interview'
  | 'prd'
  | 'adr'
  | 'designDoc'
  | 'designDocAssistant'
  | 'designPrototype'
  | 'testCase'
  | 'designDocValidation'
  | 'prdAssistant'
  | 'prdValidation'
  | 'development'
  | 'standup'
  | 'featureRequest'
  | 'technical'
  | 'issue'
  | 'calendarAssistant'
  | 'designModule'
  | 'designModuleScoping'
  | 'releaseChangelog'
  | 'brainstorm';

export interface ChatMessage {
  id: string;
  role: ChatMessageRole;
  text: string;
  ts: string;
  /** For tool messages: the tool name that was called */
  toolName?: string;
  /** For tool messages: the raw input payload passed to the tool */
  toolInput?: Record<string, unknown>;
  /** User-uploaded context files attached to this message */
  attachments?: ChatAttachmentMeta[];
  /** When true, this message is an internal prompt and should not be shown in the UI */
  hidden?: boolean;
  /** Client command id that produced this message, used to match optimistic echoes */
  commandId?: string;
  /** Persisted thinking/tool activity items for an agent reply */
  activity?: AgentActivityItem[];
}

export interface ChatAttachment {
  id: string;
  name: string;
  type: string;
  size: number;
  content: string;
  /** 'base64' for binary files (images); absent/undefined for plain text */
  encoding?: 'base64';
}

export interface ChatAttachmentMeta {
  id: string;
  name: string;
  type: string;
  size: number;
  path?: string;
}

export interface ChatThreadKickoff {
  project: string;
  repo: string;
  /** Repository the skill is read from when it is not `repo` (the grounding repository). */
  skillRepo?: string;
  branch?: string;
  /** Branch to fetch skills from (defaults to `branch` if not set) */
  skillBranch?: string;
  /** Skill provider — 'ado' (default) or 'github' */
  skillProvider?: import('./projectSettings').SkillProvider;
  /** Optional — omit for a free-chat session with no skill pre-loaded */
  skillPath?: string;
  /**
   * Server-set when `skillPath` is Apex's default rather than a project setting.
   * The copy bundled with Apex may stand in when the project repository lacks it.
   */
  skillPathIsAppDefault?: boolean;
  /** Cursor SDK model ID to use for this thread (e.g. "claude-opus-4-6") */
  model?: string;
  /** Server-set module identity. Client-supplied values are discarded by client-facing routes. */
  agentModule?: AgentModuleId;
  /** Server-resolved once at kickoff. Client-supplied values are discarded. */
  effort?: EffortLevel;
  /** Raw transcript text pasted by the user */
  transcript?: string;
  /** Additional freeform context */
  freeformContext?: string;
  /** MCP pill selected on the home page — wires an external MCP server into this thread */
  mcpPill?: import('./projectSettings').QuickMcpPill;
  /** Server-verified MCP profile applied to a Playbook cursor-agent thread. */
  playbookMcpProfile?: string;
  /** Identifies the type of assistant thread — controls system prompt behavior */
  assistantType?: 'design-doc' | 'prd' | 'adr' | 'calendar-work-item' | 'mcp-server';
  /** Integration assistant: the one connection this thread may call */
  mcpServerId?: string;
  /** Calendar assistant: anchor work item ID */
  calendarAnchorWorkItemId?: number;
  /** Calendar assistant: selected work item IDs (immutable after session start) */
  calendarSelectedWorkItemIds?: number[];
  /** Calendar assistant: session ID in work_item_assistant_sessions */
  calendarAssistantSessionId?: string;
  /** My Work item chat: the row this thread is about. Set server-side only. */
  myWorkItem?: import('./devWorkbench').MyWorkItemChatRef;
  /** Server-only binding. A new evaluation isolates prior file evidence and chat history. */
  productIntake?: { requestId: string; evaluationId: string | null };
  /** QA Lab Ask Apex: the one ADO test suite this thread may change */
  qaLabSuiteId?: string;
  /** Server-set: the thread backs an Ask Apex panel session and stays out of Home history. */
  askApex?: boolean;
  /** Human-readable label from the QuickSkillPill or QuickMcpPill selected on the home page */
  pillLabel?: string;
  /** Short description from the pill, used as a subtitle in the thread title */
  pillDescription?: string;
  /** When true, the scope guardrail is omitted from the system prompt for this thread */
  pillBypassScopePolicy?: boolean;
  /**
   * Server-set for interview threads when the project enables live web research.
   * Relaxes the scope policy with a narrow web-research carve-out (does NOT fully bypass it).
   */
  webResearchEnabled?: boolean;
  /** Thread mode — controls system prompt behavior */
  mode?:
    | 'development'
    | 'standup-participant'
    | 'standup-facilitator'
    | 'standup-followup';
  /** Work item ID driving the development session */
  workItemId?: number;
  /** True only when server-side package-manager-aware dependency bootstrap completed */
  dependenciesPrepared?: boolean;
  /** Selected project_skill_settings row id — drives repo/branch/config resolution */
  skillSettingsId?: string | null;
  /** Standup session ID (for standup-* modes) */
  standupSessionId?: string;
  /** Standup participant row ID (for standup-participant mode) */
  standupParticipantId?: string;
  /** Resolved standup skill path (for standup-participant mode with custom skill) */
  standupSkillPath?: string;
  /** Display name of the standup participant (for grounding ADO queries by assignee) */
  standupUserDisplayName?: string;
  /** Email/ADO uniqueName of the standup participant (for [System.AssignedTo] filters) */
  standupUserEmail?: string;
}

export type ChatThreadStatus = 'idle' | 'running' | 'error' | 'closed';

export type GroundingBinding =
  | { mode: 'local'; sha: string }
  | { mode: 'remote'; sha: null };

export type BindingRecreationReason =
  | 'legacy-binding-missing'
  | 'binding-malformed'
  | 'sha-changed'
  | 'mode-changed';

export type BindingContinuityDecision =
  | { decision: 'resume' }
  | { decision: 'recreate'; reason: BindingRecreationReason };

export interface ChatThread {
  id: string;
  /** Azure AD user identifier from the session */
  userId: string;
  kickoff: ChatThreadKickoff;
  messages: ChatMessage[];
  status: ChatThreadStatus;
  /** Cursor SDK agentId — used to resume across process restarts */
  cursorAgentId?: string;
  /** Grounding mode bound to the Cursor agent; absent on legacy threads */
  groundingMode?: GroundingBinding['mode'];
  /** Commit bound to a local agent; null for remote and legacy threads */
  groundedSha?: string | null;
  /** SHA-256 of the SKILL.md content loaded most recently; null before any skill load */
  skillSha256?: string | null;
  /** Active run ID for the current turn */
  activeRunId?: string;
  /** Path to the temp workspace directory */
  workspaceDir: string;
  /** Latest error message if status === 'error' */
  lastError?: string;
  /** Wiki page URL if the PRD has been saved */
  savedWikiUrl?: string;
  /** True when the user has flagged this thread for follow-up */
  flagged: boolean;
  /** ISO timestamp of when the thread was flagged (undefined when not flagged) */
  flaggedAt?: string;
  /** Computed at request time: true when a durable PRD output file exists for this thread */
  prdReady?: boolean;
  /** Shared chat harness area id stamped on the thread, if any */
  harnessArea?: HarnessAreaId | null;
  /** Shared chat harness profile version stamped on the thread, if any */
  harnessVersion?: number | null;
  createdAt: string;
  lastActivityAt: string;
}

// ── SSE event shapes sent to the browser ──────────────────────────────────────

export type SseEventType =
  | 'token' // partial text from the agent
  | 'message' // complete agent message (role + full text)
  | 'tool_call' // agent invoked a tool
  | 'thinking' // model thinking/reasoning text
  | 'phase' // durable semantic run progress
  | 'health' // durable watchdog/recovery state (not meaningful progress)
  | 'tool_status' // tool execution progress (running/completed/error)
  | 'status' // thread status changed
  | 'grounding' // repository checkout preparation progress
  | 'summary' // SDK 1.4.0 conversation summarization status
  | 'error' // run-level error
  | 'retrying' // server is transparently retrying a transient failure
  | 'done'; // turn completed

export interface SseTokenEvent {
  type: 'token';
  text: string;
  /** Character offset for durable streamed text; absent on legacy chat tokens. */
  streamOffset?: number;
  /** Raw end offset when sanitized durable text consumed hidden bytes. */
  streamEndOffset?: number;
  /** Full final text snapshot used to recover any missing streamed tail. */
  streamSnapshot?: boolean;
}

export interface SseMessageEvent {
  type: 'message';
  message: ChatMessage;
}

export interface SseToolCallEvent {
  type: 'tool_call';
  toolName: string;
  input: unknown;
  /** Optional group identifier when one model step issues multiple tool requests. */
  groupId?: string;
}

export interface SseStatusEvent {
  type: 'status';
  status: ChatThreadStatus;
  /** True when durable terminals/replay are authoritative and polling is disabled. */
  eventDrivenTermination?: boolean;
}

export type GroundingPreparationStatus = 'preparing' | 'ready' | 'failed';

export interface SseGroundingEvent {
  type: 'grounding';
  status: GroundingPreparationStatus;
  message: string;
  retryAfterMs?: number;
}

export type SseErrorCode =
  | 'transient'
  | 'rate_limit'
  | 'context_overflow'
  | 'auth'
  | 'fatal';

export interface SseErrorEvent {
  type: 'error';
  error: string;
  errorCode?: SseErrorCode;
  runId?: string;
  failureCategory?: AiRunV2FailureCategory;
  retryAfterSeconds?: number;
}

export interface SseRetryingEvent {
  type: 'retrying';
  attempt: number;
  maxAttempts: number;
  /**
   * Optional retry cause. `reconnecting` is emitted when an event-driven run
   * produced no first stream event and is being transparently recreated;
   * `sdk-reconnecting` is emitted when the SDK transport reconnects mid-turn.
   */
  reason?: 'reconnecting' | 'sdk-reconnecting';
}

export interface SseDoneEvent {
  type: 'done';
  runId?: string;
  prdReady?: boolean;
  backlogReady?: boolean;
  /** The failed attempt is being re-run under the same run id; the turn has not ended. */
  autoRetry?: boolean;
}

export interface SseThinkingEvent {
  type: 'thinking';
  text: string;
  durationMs?: number;
  /**
   * Set when `text` is a raw streamed piece with its spacing intact. Pieces are
   * joined as-is in `seq` order; a piece whose `seq` was already seen is a repeat.
   */
  seq?: number;
}

export type AgentRunPhase =
  | 'queued'
  | 'dispatched'
  | 'setup'
  | 'planning'
  | 'approval'
  | 'dependencies'
  | 'analysis'
  | 'implementation'
  | 'testing'
  | 'typecheck'
  | 'push'
  | 'completion';

export type AgentRunEventStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface SsePhaseEvent {
  type: 'phase';
  phase: AgentRunPhase;
  status: AgentRunEventStatus;
  detail?: string;
  durationMs?: number;
  /** Added by the durable SSE transport when the event is replayable. */
  runId?: string;
  /** Original server timestamp; clients must not replace replay time with Date.now(). */
  eventTimestamp?: string;
}

export type AgentRunHealth =
  | 'healthy'
  | 'progress_stale'
  | 'progress_timeout'
  | 'long_running'
  | 'worker_lost'
  | 'hard_timeout'
  | 'never_claimed';

export interface SseHealthEvent {
  type: 'health';
  health: AgentRunHealth;
  detail: string;
  runId?: string;
  eventTimestamp?: string;
}

export interface SseToolStatusEvent {
  type: 'tool_status';
  toolName: string;
  callId: string;
  status: 'running' | 'completed' | 'error';
  args?: unknown;
  result?: string;
  /** Optional group identifier when one model step issues multiple tool requests. */
  groupId?: string;
}

export type SseSummaryStatus = 'running' | 'completed' | 'error' | 'fallback';

export interface SseSummaryEvent {
  type: 'summary';
  status: SseSummaryStatus;
}

export interface SseDurableEventMetadata {
  runId?: string;
  eventTimestamp?: string;
  semanticPhase?: AgentRunPhase;
  semanticStatus?: AgentRunEventStatus;
  semanticDetail?: string;
}

type SseEventPayload =
  | SseTokenEvent
  | SseMessageEvent
  | SseToolCallEvent
  | SseThinkingEvent
  | SsePhaseEvent
  | SseHealthEvent
  | SseToolStatusEvent
  | SseStatusEvent
  | SseGroundingEvent
  | SseSummaryEvent
  | SseErrorEvent
  | SseRetryingEvent
  | SseDoneEvent;

export type SseEvent = SseEventPayload & SseDurableEventMetadata;

// ── Durable run-event transport ───────────────────────────────────────────────

export type AgentRunEventType =
  | 'token'
  | 'message'
  | 'phase'
  | 'health'
  | 'tool'
  | 'status'
  | 'grounding'
  | 'summary'
  | 'retrying'
  | 'error'
  | 'done'
  | 'cancel';

export interface AgentRunCancelEvent {
  type: 'cancel';
}

/**
 * One immutable event generated by the run owner before local delivery or
 * PostgreSQL fan-out. Event IDs are used as SSE IDs and for reconnect dedupe.
 */
export interface AgentRunEventEnvelope {
  eventId: string;
  threadId: string;
  runId: string;
  sourceInstance: string;
  sequence: number;
  timestamp: string;
  type: AgentRunEventType;
  phase: AgentRunPhase;
  status: AgentRunEventStatus;
  /** Sanitized, user-safe diagnostic. Never raw model thinking or secret values. */
  detail?: string;
  /** True when the event is live-only (e.g. Still working heartbeat) and must not be persisted for replay. */
  ephemeral?: boolean;
  event: SseEvent | AgentRunCancelEvent;
}

export interface AgentRunStatusResponse {
  runId: string | null;
  status: string;
  health: AgentRunHealth;
  lastError: string | null;
  progressAt: string | null;
  progressLabel: string | null;
  progressPhase: AgentRunPhase | null;
  startedAt: string | null;
  elapsedMs: number;
}

// ── Thread summary (lightweight, no messages) ─────────────────────────────────

export interface ChatThreadSummary {
  id: string;
  userId: string;
  title: string;
  status: ChatThreadStatus;
  kickoff: Pick<
    ChatThreadKickoff,
    'project' | 'repo' | 'skillPath' | 'pillLabel' | 'pillDescription'
  >;
  /** First user prompt snippet for `{process} - {description}` history labels */
  messagePreview?: string;
  flagged: boolean;
  flaggedAt?: string;
  /** Shared chat harness area id stamped on the thread, if any */
  harnessArea?: HarnessAreaId | null;
  /** Shared chat harness profile version stamped on the thread, if any */
  harnessVersion?: number | null;
  createdAt: string;
  lastActivityAt: string;
}

/** Matched visible message context for chat history search (FEAT-001). */
export interface ChatThreadMatch {
  messageId: string;
  role: 'user' | 'agent';
  /** Plain ~120-char excerpt around the first hit; no emphasis */
  snippet: string;
  /** ISO timestamp of the matched message */
  matchedAt: string;
}

/**
 * Thread summary enriched with search match context.
 * `match` is present for visible message hits; `titleOnly` is true when only the title matched.
 */
export interface ChatThreadSearchResult extends ChatThreadSummary {
  match?: ChatThreadMatch;
  titleOnly?: boolean;
}

/** Options when opening a chat thread from history (FEAT-003 / TBI-005). */
export interface SelectChatThreadOptions {
  /** When set, the opened thread scrolls to and briefly highlights this message. */
  focusMessageId?: string;
}

/**
 * Shared thread-selection callback used by the history sidebar consumers
 * (Home agent view and chat slide-out panel).
 */
export type SelectChatThreadHandler = (
  threadId: string,
  options?: SelectChatThreadOptions
) => void;

// ── REST request/response shapes ──────────────────────────────────────────────

export interface StartChatRequest {
  kickoff: ChatThreadKickoff;
  /**
   * When true, the server does not auto-send the hidden "Begin." message.
   * Use when the client will POST the user's first message immediately so the
   * transcript shows the request before the agent reply.
   */
  skipAutoKickoff?: boolean;
  /** Optional shared chat harness area to validate and stamp on the created thread. */
  harnessArea?: HarnessAreaId | string;
  /** Optional typed context reference validated against the area profile. */
  harnessContext?: HarnessContextRef;
}

export interface StartChatResponse {
  threadId: string;
}

export interface ChatTurnSkill {
  name: string;
  path: string;
}

export interface SendMessageRequest {
  /** Client-generated durable turn identity, stable across one send's network retries. */
  turnId: string;
  text: string;
  /** Optional model override for this turn. If different from the thread's current model,
   *  the agent will be disposed and resumed with the new model. */
  model?: string;
  /** Text file contents uploaded by the user as additional turn context. */
  attachments?: ChatAttachment[];
  /** Skill selected for this turn. The visible user message remains unchanged. */
  skill?: ChatTurnSkill;
}
