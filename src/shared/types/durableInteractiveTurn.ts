import { isAiRunBlobRef, type AiRunBlobRef } from './aiRunV2';
import {
  isBrainstormTurnArtifact,
  isBrainstormTurnIntent,
  isBrainstormTurnSources,
} from './aiRunV2BrainstormSpec';
import type { BrainstormTurnSources } from './brainstormSources';
import type { BrainstormTurnIntent, FrozenBrainstormArtifact } from './brainstormArtifact';
import { isHarnessAreaId, type HarnessAreaId } from './chatHarness';
import {
  isCursorModelParamList,
  isEffortLevel,
  type CursorModelParam,
  type EffortLevel,
} from './effort';
import {
  INTERACTIVE_WORKFLOW_CLASSES,
  type InteractiveWorkflowClass,
} from './interactiveWorkflow';
import {
  GUIDED_INTERVIEW_STEP_PHASES,
  type GuidedInterviewTurn,
  type InterviewRepositoryPhase,
} from './interview';
import {
  isPlaybookAgentRunPolicy,
  type PlaybookAgentRunPolicy,
} from './playbookExecutionCapability';

export const DURABLE_INTERACTIVE_SPEC_VERSION = 1 as const;

export const INTERACTIVE_CLASSES = ['fast', 'agentic'] as const;
export type InteractiveClass = (typeof INTERACTIVE_CLASSES)[number];

export const INTERACTIVE_CAPABILITIES = [
  'plain-chat',
  'workspace',
  'attachments',
  'ado',
  'mcp',
  'tool-heavy',
] as const;
export type InteractiveCapability = (typeof INTERACTIVE_CAPABILITIES)[number];

export type InteractiveDeadlinePolicy = Readonly<{
  absoluteTurnMs: 300_000 | 1_200_000;
  repositoryPreparationMs: number | null;
  firstEventMs: number;
  toolCallMs: number;
}>;

export type ImmutableInteractiveAttachmentRef = Readonly<{
  attachmentId: string;
  name: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  blobRef: AiRunBlobRef;
  materializedPath: string;
}>;

export type FrozenInteractiveMcpDescriptor =
  | Readonly<{
      kind: 'internal-proxy';
      serverName: 'ado-skills' | 'calendar-assistant' | 'maxview';
      profileId?: string;
      calendarSessionId?: string;
      enableRepoBrowse: boolean;
    }>
  | Readonly<{
      kind: 'internal-proxy';
      serverName: 'mcp-server';
      connectionId: string;
      boundUserId: string;
      enableRepoBrowse: false;
    }>
  | Readonly<{
      /** Answered in-process by App Service from the attempt's frozen specification. */
      kind: 'internal-proxy';
      serverName: 'brainstorm-artifact';
      enableRepoBrowse: false;
    }>
  | Readonly<{
      kind: 'external-http-proxy';
      serverName: string;
      url: string;
      headerEnvRefs: Readonly<Record<string, string>>;
    }>
  | Readonly<{
      kind: 'custom-tool';
      serverName: string;
      toolName: string;
      proxyTarget: string;
      writes: boolean;
      enableRepoBrowse: false;
    }>;

export type FrozenHarnessCustomTool = Readonly<{
  name: string;
  description: string;
  inputSchema: Readonly<Record<string, unknown>>;
  writes: boolean;
  proxyTarget: string;
}>;

export type FrozenHarnessWriteConfirmation = Readonly<{
  tool: string;
  writes: boolean;
  mode: 'ask' | 'allow';
}>;

export type FrozenHarnessSafety = Readonly<{
  repositoryCode: 'none' | 'read';
  shell: 'none' | 'scrubbed';
  settingSources: readonly [];
}>;

export type FrozenHarnessSpec = Readonly<{
  area: HarnessAreaId;
  version: number;
  /** Saved revision used to ground the turn. Never supplied by the model. */
  productIntakeRevision?: number;
  operation?: 'summarize';
  toolAllowlist: ReadonlyArray<string>;
  customTools: ReadonlyArray<FrozenHarnessCustomTool>;
  writeConfirmation: ReadonlyArray<FrozenHarnessWriteConfirmation>;
  safety?: FrozenHarnessSafety;
}>;

export type FrozenInteractiveToolGrant = Readonly<{
  userId: string;
  projectId: string;
  allowedOperations: ReadonlyArray<'ado:read' | 'ado:write'>;
  expiresAt: string;
  encryptedAdoToken: null | Readonly<{
    algorithm: 'aes-256-gcm';
    iv: string;
    ciphertext: string;
    authTag: string;
  }>;
}>;

/**
 * Server-controlled interview turn resolved on App Service. The worker uses
 * `phase` to choose repository tools and `turn` to normalize the reply.
 */
export type FrozenGuidedInterview = Readonly<{
  phase: InterviewRepositoryPhase;
  turn: Readonly<GuidedInterviewTurn>;
}>;

/**
 * Server-controlled Brainstorm turn context resolved on App Service. The worker
 * reads every limit from here and holds no Brainstorm default of its own.
 */
export type FrozenBrainstormTurn = Readonly<{
  sessionId: string;
  creatorContext: Readonly<{
    displayName: string;
    roles: ReadonlyArray<string>;
    groups: ReadonlyArray<string>;
    bio: string | null;
  }>;
  sourceLimits: Readonly<{
    workspaceMaxBytes: number;
    maxConcurrentClones: number;
    inactivityMs: number;
  }>;
  /** Ready clones, unavailable sources, and read-only MCP tools. Required. */
  sources: BrainstormTurnSources;
  /** The artifact as of admission; `version` is the base for this turn's artifact changes. Required. */
  artifact: FrozenBrainstormArtifact;
  /** Whether the turn's artifact change is a chat edit or a type switch. Required. */
  intent: BrainstormTurnIntent;
}>;

export type DurableInteractiveTurnSpecification = Readonly<{
  schemaVersion: typeof DURABLE_INTERACTIVE_SPEC_VERSION;
  kind: 'interactive-turn';
  turnId: string;
  threadId: string;
  userId: string;
  projectId: string;
  interactiveClass: InteractiveClass;
  workflowClass: InteractiveWorkflowClass;
  model: string;
  effort: EffortLevel | null;
  /** Resolved Cursor SDK model parameters frozen on App Service (e.g. `reasoning_effort` vs `effort`). */
  modelParams?: ReadonlyArray<CursorModelParam>;
  skill: null | Readonly<{
    name: string;
    path: string;
    sha256: string;
    content: string;
  }>;
  currentMessage: Readonly<{
    id: string;
    text: string;
    hidden: boolean;
    attachments: ReadonlyArray<ImmutableInteractiveAttachmentRef>;
  }>;
  transcript: ReadonlyArray<
    Readonly<{
      id: string;
      role: 'user' | 'agent';
      text: string;
      timestamp: string;
    }>
  >;
  grounding: null | Readonly<{
    provider: 'ado' | 'github';
    project: string;
    repository: string;
    sha: string;
    profileId: string;
  }>;
  mcpServers: ReadonlyArray<FrozenInteractiveMcpDescriptor>;
  toolGrant: FrozenInteractiveToolGrant | null;
  currentPrompt: string;
  recreationPrompt: string;
  deadlines: InteractiveDeadlinePolicy;
  /** Present only for guided interview turns. */
  guidedInterview?: FrozenGuidedInterview;
  /** Present exactly when `workflowClass` is `brainstorm`. */
  brainstorm?: FrozenBrainstormTurn;
  /**
   * Read-only reference repositories for an `interview` turn, mounted under
   * `sources/<id>` the same way as Brainstorm sources. Never set with `brainstorm`.
   */
  referenceSources?: BrainstormTurnSources;
  /** Shared chat harness specification block resolved on App Service. */
  harness?: FrozenHarnessSpec;
  /** Playbook step execution capability policy resolved on App Service. */
  playbookAgentPolicy?: PlaybookAgentRunPolicy;
}>;

export type InteractiveDispatchOutboxPayload = Readonly<{
  schemaVersion: 2;
  kind: 'interactive_dispatch';
  transport: 'dapr-actor-v2';
  runId: string;
  attemptId: string;
  attemptNumber: number;
  dispatchMessageId: string;
  threadId: string;
  userId: string;
  interactiveClass: InteractiveClass;
  workloadLane: InteractiveClass;
  capacityClass: 'interactive';
  deadlineAt: string;
  /**
   * Set when the turn was accepted over the user's running-turn limit. The orchestrator holds it
   * until the user has a free slot and fails it if it is still waiting at this time.
   */
  userSlotQueuedUntil?: string;
}>;

/** Longest a turn accepted over the user's limit may wait for a slot. */
export const INTERACTIVE_USER_SLOT_MAX_WAIT_MS = 15 * 60_000;

/** Turns a user may have waiting for a slot; one more is refused. */
export const INTERACTIVE_USER_SLOT_WAITING_CAP = 3;

/** Progress label of a turn waiting for one of the user's own turns to finish. */
export const INTERACTIVE_USER_SLOT_WAIT_LABEL =
  'Waiting for your other chat to finish';

export const INTERACTIVE_TURN_ACCEPTED_STATUSES = [
  'queued',
  'dispatched',
  'running',
  'completed',
  'failed',
  'cancelled',
] as const;
export type InteractiveTurnAcceptedStatus =
  (typeof INTERACTIVE_TURN_ACCEPTED_STATUSES)[number];

export type InteractiveTurnAcceptedResponse = Readonly<{
  turnId: string;
  runId: string;
  status: InteractiveTurnAcceptedStatus;
  interactiveClass: InteractiveClass;
  /** Internal App Service hint; omitted from the HTTP response. */
  idempotent?: boolean;
  /** Internal App Service hint; the HTTP route intentionally omits it. */
  shouldReflectThreadState?: boolean;
}>;

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const CANONICAL_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-](\d{2}):(\d{2}))$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isCanonicalUuid(value: unknown): value is string {
  return typeof value === 'string' && CANONICAL_UUID_PATTERN.test(value);
}

export function isDurableUserIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 256 &&
    value.trim().length > 0 &&
    value === value.trim() &&
    !value.includes('\0')
  );
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = ISO_TIMESTAMP_PATTERN.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const timezone = match[8];
  const offsetHour = match[9] === undefined ? 0 : Number(match[9]);
  const offsetMinute = match[10] === undefined ? 0 : Number(match[10]);

  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysPerMonth = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ] as const;
  const maxDay = daysPerMonth[month - 1];

  if (
    maxDay === undefined ||
    day < 1 ||
    day > maxDay ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return false;
  }

  if (
    timezone !== 'Z' &&
    (offsetHour > 14 ||
      offsetMinute > 59 ||
      (offsetHour === 14 && offsetMinute !== 0))
  ) {
    return false;
  }

  return Number.isFinite(Date.parse(value));
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256_PATTERN.test(value);
}

function isInteractiveClass(value: unknown): value is InteractiveClass {
  return (
    typeof value === 'string' &&
    (INTERACTIVE_CLASSES as readonly string[]).includes(value)
  );
}

function isWorkflowClass(value: unknown): value is InteractiveWorkflowClass {
  return (
    typeof value === 'string' &&
    (INTERACTIVE_WORKFLOW_CLASSES as readonly string[]).includes(value)
  );
}

function isAttachmentRef(
  value: unknown
): value is ImmutableInteractiveAttachmentRef {
  if (!isRecord(value)) return false;
  return (
    isCanonicalUuid(value.attachmentId) &&
    isNonEmptyString(value.name) &&
    isNonEmptyString(value.contentType) &&
    isNonNegativeInteger(value.sizeBytes) &&
    isSha256(value.sha256) &&
    isAiRunBlobRef(value.blobRef) &&
    isNonEmptyString(value.materializedPath)
  );
}

function isMcpDescriptor(
  value: unknown
): value is FrozenInteractiveMcpDescriptor {
  if (!isRecord(value)) return false;

  if (value.kind === 'internal-proxy') {
    if (value.serverName === 'mcp-server') {
      return (
        isCanonicalUuid(value.connectionId) &&
        isDurableUserIdentity(value.boundUserId) &&
        value.enableRepoBrowse === false
      );
    }
    if (value.serverName === 'brainstorm-artifact') {
      return value.enableRepoBrowse === false;
    }
    return (
      (value.serverName === 'ado-skills' ||
        value.serverName === 'calendar-assistant' ||
        value.serverName === 'maxview') &&
      (value.profileId === undefined || isNonEmptyString(value.profileId)) &&
      (value.calendarSessionId === undefined ||
        isCanonicalUuid(value.calendarSessionId)) &&
      typeof value.enableRepoBrowse === 'boolean'
    );
  }

  if (value.kind === 'external-http-proxy') {
    if (
      !isNonEmptyString(value.serverName) ||
      !isNonEmptyString(value.url) ||
      !isRecord(value.headerEnvRefs)
    ) {
      return false;
    }
    try {
      const parsed = new URL(value.url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return false;
      }
    } catch {
      return false;
    }
    return Object.entries(value.headerEnvRefs).every(
      ([header, envRef]) => isNonEmptyString(header) && isNonEmptyString(envRef)
    );
  }

  if (value.kind === 'custom-tool') {
    return (
      isNonEmptyString(value.serverName) &&
      isNonEmptyString(value.toolName) &&
      isNonEmptyString(value.proxyTarget) &&
      typeof value.writes === 'boolean' &&
      value.enableRepoBrowse === false
    );
  }

  return false;
}

function isFrozenHarnessCustomTool(
  value: unknown
): value is FrozenHarnessCustomTool {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.name) &&
    typeof value.description === 'string' &&
    isRecord(value.inputSchema) &&
    typeof value.writes === 'boolean' &&
    isNonEmptyString(value.proxyTarget)
  );
}

function isFrozenHarnessWriteConfirmation(
  value: unknown
): value is FrozenHarnessWriteConfirmation {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.tool) &&
    typeof value.writes === 'boolean' &&
    (value.mode === 'ask' || value.mode === 'allow')
  );
}

function isFrozenHarnessSafety(value: unknown): value is FrozenHarnessSafety {
  if (!isRecord(value)) return false;
  return (
    (value.repositoryCode === 'none' || value.repositoryCode === 'read') &&
    (value.shell === 'none' || value.shell === 'scrubbed') &&
    Array.isArray(value.settingSources) &&
    value.settingSources.length === 0
  );
}

export function isFrozenHarnessSpec(value: unknown): value is FrozenHarnessSpec {
  if (!isRecord(value)) return false;
  return (
    isHarnessAreaId(value.area) &&
    Number.isSafeInteger(value.version) &&
    (value.version as number) > 0 &&
    (value.productIntakeRevision === undefined ||
      (value.area === 'product-intake' && Number.isSafeInteger(value.productIntakeRevision) && (value.productIntakeRevision as number) >= 0)) &&
    (value.operation === undefined || value.operation === 'summarize') &&
    Array.isArray(value.toolAllowlist) &&
    value.toolAllowlist.every(isNonEmptyString) &&
    Array.isArray(value.customTools) &&
    value.customTools.every(isFrozenHarnessCustomTool) &&
    Array.isArray(value.writeConfirmation) &&
    value.writeConfirmation.every(isFrozenHarnessWriteConfirmation) &&
    (value.safety === undefined || isFrozenHarnessSafety(value.safety))
  );
}

function isToolGrant(value: unknown): value is FrozenInteractiveToolGrant {
  if (!isRecord(value)) return false;
  if (
    !isDurableUserIdentity(value.userId) ||
    !isNonEmptyString(value.projectId) ||
    !Array.isArray(value.allowedOperations) ||
    !value.allowedOperations.every(
      (operation) => operation === 'ado:read' || operation === 'ado:write'
    ) ||
    !isIsoTimestamp(value.expiresAt)
  ) {
    return false;
  }
  if (value.encryptedAdoToken === null) return true;
  if (!isRecord(value.encryptedAdoToken)) return false;
  return (
    value.encryptedAdoToken.algorithm === 'aes-256-gcm' &&
    isNonEmptyString(value.encryptedAdoToken.iv) &&
    isNonEmptyString(value.encryptedAdoToken.ciphertext) &&
    isNonEmptyString(value.encryptedAdoToken.authTag)
  );
}

function isNullableNonNegativeInteger(value: unknown): value is number | null {
  return value === null || isNonNegativeInteger(value);
}

function isGuidedInterview(value: unknown): value is FrozenGuidedInterview {
  if (!isRecord(value) || !isRecord(value.turn)) return false;
  const turn = value.turn;
  return (
    (value.phase === 'product' || value.phase === 'technical') &&
    typeof turn.phase === 'string' &&
    (GUIDED_INTERVIEW_STEP_PHASES as readonly string[]).includes(turn.phase) &&
    isNullableNonNegativeInteger(turn.question) &&
    isNullableNonNegativeInteger(turn.total) &&
    typeof turn.topic === 'string' &&
    isNonEmptyString(turn.marker) &&
    (turn.followUpMarker === undefined ||
      isNonEmptyString(turn.followUpMarker)) &&
    typeof turn.instruction === 'string'
  );
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

export function isFrozenBrainstormTurn(value: unknown): value is FrozenBrainstormTurn {
  if (!isRecord(value) || !isRecord(value.creatorContext) || !isRecord(value.sourceLimits)) {
    return false;
  }
  const creator = value.creatorContext;
  const limits = value.sourceLimits;
  return (
    isCanonicalUuid(value.sessionId) &&
    typeof creator.displayName === 'string' &&
    isStringList(creator.roles) &&
    isStringList(creator.groups) &&
    (creator.bio === null || typeof creator.bio === 'string') &&
    isPositiveFiniteNumber(limits.workspaceMaxBytes) &&
    Number.isSafeInteger(limits.maxConcurrentClones) &&
    (limits.maxConcurrentClones as number) > 0 &&
    isPositiveFiniteNumber(limits.inactivityMs) &&
    isBrainstormTurnSources(value.sources) &&
    isBrainstormTurnArtifact(value.artifact) &&
    isBrainstormTurnIntent(value.intent)
  );
}

function isDeadlinePolicy(
  value: unknown,
  interactiveClass: InteractiveClass
): value is InteractiveDeadlinePolicy {
  if (!isRecord(value)) return false;
  return (
    value.absoluteTurnMs === absoluteTurnMsForClass(interactiveClass) &&
    (value.repositoryPreparationMs === null ||
      isPositiveFiniteNumber(value.repositoryPreparationMs)) &&
    isPositiveFiniteNumber(value.firstEventMs) &&
    isPositiveFiniteNumber(value.toolCallMs)
  );
}

export function absoluteTurnMsForClass(
  interactiveClass: InteractiveClass
): 300_000 | 1_200_000 {
  switch (interactiveClass) {
    case 'fast':
      return 300_000;
    case 'agentic':
      return 1_200_000;
    default: {
      const unhandled: never = interactiveClass;
      throw new Error(`Unsupported interactive class: ${String(unhandled)}`);
    }
  }
}

export function isDurableInteractiveTurnSpecification(
  value: unknown
): value is DurableInteractiveTurnSpecification {
  if (!isRecord(value)) return false;
  if (
    value.schemaVersion !== DURABLE_INTERACTIVE_SPEC_VERSION ||
    value.kind !== 'interactive-turn' ||
    !isCanonicalUuid(value.turnId) ||
    !isCanonicalUuid(value.threadId) ||
    !isDurableUserIdentity(value.userId) ||
    !isNonEmptyString(value.projectId) ||
    !isInteractiveClass(value.interactiveClass) ||
    !isWorkflowClass(value.workflowClass) ||
    !isNonEmptyString(value.model) ||
    !(value.effort === null || isEffortLevel(value.effort)) ||
    (value.modelParams !== undefined && !isCursorModelParamList(value.modelParams))
  ) {
    return false;
  }

  if (value.skill !== null) {
    if (
      !isRecord(value.skill) ||
      !isNonEmptyString(value.skill.name) ||
      !isNonEmptyString(value.skill.path) ||
      !isSha256(value.skill.sha256) ||
      typeof value.skill.content !== 'string'
    ) {
      return false;
    }
  }

  if (
    !isRecord(value.currentMessage) ||
    !isCanonicalUuid(value.currentMessage.id) ||
    typeof value.currentMessage.text !== 'string' ||
    typeof value.currentMessage.hidden !== 'boolean' ||
    !Array.isArray(value.currentMessage.attachments) ||
    !value.currentMessage.attachments.every(isAttachmentRef)
  ) {
    return false;
  }

  if (
    !Array.isArray(value.transcript) ||
    !value.transcript.every(
      (entry) =>
        isRecord(entry) &&
        isCanonicalUuid(entry.id) &&
        (entry.role === 'user' || entry.role === 'agent') &&
        typeof entry.text === 'string' &&
        isIsoTimestamp(entry.timestamp)
    )
  ) {
    return false;
  }

  if (value.grounding !== null) {
    if (
      !isRecord(value.grounding) ||
      !(
        value.grounding.provider === 'ado' ||
        value.grounding.provider === 'github'
      ) ||
      !isNonEmptyString(value.grounding.project) ||
      !isNonEmptyString(value.grounding.repository) ||
      !isNonEmptyString(value.grounding.sha) ||
      !isNonEmptyString(value.grounding.profileId)
    ) {
      return false;
    }
  }

  return (
    Array.isArray(value.mcpServers) &&
    value.mcpServers.every(isMcpDescriptor) &&
    (value.toolGrant === null || isToolGrant(value.toolGrant)) &&
    typeof value.currentPrompt === 'string' &&
    typeof value.recreationPrompt === 'string' &&
    isDeadlinePolicy(value.deadlines, value.interactiveClass) &&
    (value.guidedInterview === undefined ||
      isGuidedInterview(value.guidedInterview)) &&
    (value.workflowClass === 'brainstorm'
      ? isFrozenBrainstormTurn(value.brainstorm)
      : value.brainstorm === undefined) &&
    (value.referenceSources === undefined ||
      (value.workflowClass === 'interview' &&
        isBrainstormTurnSources(value.referenceSources))) &&
    (value.harness === undefined || isFrozenHarnessSpec(value.harness)) &&
    (value.playbookAgentPolicy === undefined ||
      isPlaybookAgentRunPolicy(value.playbookAgentPolicy))
  );
}

export function isInteractiveDispatchOutboxPayload(
  value: unknown
): value is InteractiveDispatchOutboxPayload {
  if (!isRecord(value)) return false;
  return (
    value.schemaVersion === 2 &&
    value.kind === 'interactive_dispatch' &&
    value.transport === 'dapr-actor-v2' &&
    isCanonicalUuid(value.runId) &&
    isCanonicalUuid(value.attemptId) &&
    Number.isSafeInteger(value.attemptNumber) &&
    (value.attemptNumber as number) > 0 &&
    isCanonicalUuid(value.dispatchMessageId) &&
    isCanonicalUuid(value.threadId) &&
    isDurableUserIdentity(value.userId) &&
    isInteractiveClass(value.interactiveClass) &&
    value.workloadLane === value.interactiveClass &&
    value.capacityClass === 'interactive' &&
    isIsoTimestamp(value.deadlineAt) &&
    (value.userSlotQueuedUntil === undefined ||
      isIsoTimestamp(value.userSlotQueuedUntil))
  );
}
