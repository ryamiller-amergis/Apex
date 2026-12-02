/**
 * Durable AI-run V2 wire contracts and persistence vocabulary.
 *
 * Task 3 defines the closed enums and envelopes only. V1 HTTP/Files transport
 * remains the live path until Task 8 cutover.
 */
export const AI_RUN_V2_SCHEMA_VERSION = 2 as const;

export const AI_RUN_TRANSPORT_VERSIONS = [
  'http-files-v1',
  'servicebus-blob-v2',
  'dapr-actor-v2',
] as const;
export type AiRunTransportVersion = (typeof AI_RUN_TRANSPORT_VERSIONS)[number];

/**
 * V2 workload lanes. Distinct from `AgentRunLane` (background vs interactive):
 * these select the command queue, the provider, and the capacity floor.
 */
export const AI_RUN_V2_WORKLOAD_LANES = [
  'document',
  'visual',
  'fast',
  'agentic',
] as const;
export type AiRunV2WorkloadLane = (typeof AI_RUN_V2_WORKLOAD_LANES)[number];

/** Lanes that receive Service Bus dispatch commands (not direct actor dispatch). */
export const AI_RUN_V2_SERVICE_BUS_WORKLOAD_LANES = [
  'document',
  'visual',
] as const;
export type AiRunV2ServiceBusWorkloadLane =
  (typeof AI_RUN_V2_SERVICE_BUS_WORKLOAD_LANES)[number];

export const AI_RUN_V2_CAPACITY_CLASSES = [
  'interactive',
  'batch',
] as const;
export type AiRunV2CapacityClass =
  (typeof AI_RUN_V2_CAPACITY_CLASSES)[number];

export const AI_RUN_V2_LANE_QUEUES: Readonly<
  Record<AiRunV2ServiceBusWorkloadLane, string>
> = {
  document: 'ai-runs-v2-document',
  visual: 'ai-runs-v2-visual',
};

/** Attempt-local execution statuses. Header `agent_runs.status` stays V1 until Task 5. */
export const AI_RUN_V2_ATTEMPT_STATUSES = [
  'queued',
  'dispatched',
  'running',
  'checking_worker',
  'finalizing',
  'completed',
  'failed',
  'cancelled',
] as const;
export type AiRunV2AttemptStatus = (typeof AI_RUN_V2_ATTEMPT_STATUSES)[number];

export const AI_RUN_V2_ACTIVE_ATTEMPT_STATUSES = [
  'queued',
  'dispatched',
  'running',
  'checking_worker',
  'finalizing',
] as const;
export type AiRunV2ActiveAttemptStatus =
  (typeof AI_RUN_V2_ACTIVE_ATTEMPT_STATUSES)[number];

export const AI_RUN_V2_TERMINAL_ATTEMPT_STATUSES = [
  'completed',
  'failed',
  'cancelled',
] as const;
export type AiRunV2TerminalAttemptStatus =
  (typeof AI_RUN_V2_TERMINAL_ATTEMPT_STATUSES)[number];

export const AI_RUN_ARTIFACT_STATUSES = [
  'pending',
  'uploading',
  'manifest_written',
  'verified',
  'failed',
] as const;
export type AiRunArtifactStatus = (typeof AI_RUN_ARTIFACT_STATUSES)[number];

export const AI_RUN_V2_FAILURE_CATEGORIES = [
  'worker_lost',
  'progress_timeout',
  'queue_ttl',
  'dispatch_ttl',
  'forced_cancel',
  'poison_message',
  'artifact_verification_failed',
  'lease_lost',
  'internal_error',
  'hard_timeout',
  'tool_timeout',
  'worker_start_failed',
  'validation_failed',
  'rate_limited',
  'mcp_server_blocked',
] as const;
export type AiRunV2FailureCategory =
  (typeof AI_RUN_V2_FAILURE_CATEGORIES)[number];

/** Attempts per run, counting the first, before a lost worker stops being retried. */
export const AI_RUN_V2_MAX_ATTEMPTS = 3;

export const AI_RUN_V2_COMMAND_KINDS = ['dispatch_command'] as const;
export type AiRunV2CommandKind = (typeof AI_RUN_V2_COMMAND_KINDS)[number];

export const AI_RUN_V2_CHECKPOINT_KINDS = [
  'started',
  'heartbeat',
  'progress',
] as const;
export type AiRunV2CheckpointKind = (typeof AI_RUN_V2_CHECKPOINT_KINDS)[number];

export const AI_RUN_V2_MAX_PROGRESS_TEXT_BYTES = 16 * 1024;

export type AiRunV2TextDeltaProgress = Readonly<{
  kind: 'text_delta';
  /** Character offset in the complete streamed text. */
  offset: number;
  text: string;
}>;

/**
 * A summarized Cursor event emitted by a worker. It is persisted to
 * agent_run_events so Playbook Agent tasks can replay their live activity.
 */
export type AiRunV2ActivityEventProgress = Readonly<{
  kind: 'activity_event';
  eventType: string;
  phase: string;
  status: string;
  detail?: string;
  event: Record<string, unknown>;
}>;

export type AiRunV2RunProgress =
  | AiRunV2TextDeltaProgress
  | AiRunV2ActivityEventProgress;

export const AI_RUN_V2_RESULT_KINDS = ['terminal'] as const;
export type AiRunV2ResultKind = (typeof AI_RUN_V2_RESULT_KINDS)[number];

export const AI_CONTROL_PLANE_LEASE_KEYS = [
  'admission',
  'recovery',
  'reaper',
  'outbox',
] as const;
export type AiControlPlaneLeaseKey =
  (typeof AI_CONTROL_PLANE_LEASE_KEYS)[number];

export type AiRunBlobRef = Readonly<{
  container: string;
  key: string;
}>;

type AiRunV2EnvelopeBase = Readonly<{
  schemaVersion: typeof AI_RUN_V2_SCHEMA_VERSION;
  eventId: string;
  runId: string;
  attemptId: string;
  attemptNumber: number;
  dispatchMessageId: string;
  timestamp: string;
}>;

export type AiRunV2Command = AiRunV2EnvelopeBase &
  Readonly<{
    kind: 'dispatch_command';
    transport: 'servicebus-blob-v2';
    workloadLane: AiRunV2WorkloadLane;
    capacityClass: AiRunV2CapacityClass;
    specRef: AiRunBlobRef;
    /** Absolute attempt deadline, resolved before dispatch by App Service. */
    deadlineAt?: string;
  }>;

export type AiRunV2StartedCheckpoint = AiRunV2EnvelopeBase &
  Readonly<{
    kind: 'started';
    checkpointSequence: number;
    containerAppsExecutionId: string;
  }>;

export type AiRunV2HeartbeatCheckpoint = AiRunV2EnvelopeBase &
  Readonly<{
    kind: 'heartbeat';
    checkpointSequence: number;
  }>;

export type AiRunV2ProgressCheckpoint = AiRunV2EnvelopeBase &
  Readonly<{
    kind: 'progress';
    checkpointSequence: number;
    phase: string;
    status: string;
    detail?: string;
    progress?: AiRunV2RunProgress;
  }>;

export type AiRunV2Checkpoint =
  | AiRunV2StartedCheckpoint
  | AiRunV2HeartbeatCheckpoint
  | AiRunV2ProgressCheckpoint;

export type AiRunV2TerminalResult = AiRunV2EnvelopeBase &
  Readonly<{
    kind: 'terminal';
    status: AiRunV2TerminalAttemptStatus;
    artifactStatus: AiRunArtifactStatus;
    failureCategory?: AiRunV2FailureCategory;
    detail?: string;
    manifestRef?: AiRunBlobRef;
    durationMs?: number;
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    costUsd?: number;
  }>;

export type AiRunV2Result = AiRunV2TerminalResult;

export type AiRunV2ArtifactManifestEntry = Readonly<{
  path: string;
  sha256: string;
  sizeBytes: number;
  ref: AiRunBlobRef;
}>;

export type AiRunV2ArtifactManifest = Readonly<{
  schemaVersion: typeof AI_RUN_V2_SCHEMA_VERSION;
  transport: 'servicebus-blob-v2';
  runId: string;
  attemptId: string;
  attemptNumber: number;
  files: ReadonlyArray<AiRunV2ArtifactManifestEntry>;
  writtenAt: string;
}>;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isAiRunV2RunProgress(value: unknown): value is AiRunV2RunProgress {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.kind === 'text_delta'
    && Number.isSafeInteger(candidate.offset)
    && (candidate.offset as number) >= 0
    && isNonEmptyString(candidate.text)
    && new TextEncoder().encode(candidate.text).byteLength
      <= AI_RUN_V2_MAX_PROGRESS_TEXT_BYTES
  ) return true;
  return (
    candidate.kind === 'activity_event'
    && isNonEmptyString(candidate.eventType)
    && isNonEmptyString(candidate.phase)
    && isNonEmptyString(candidate.status)
    && candidate.event !== null
    && typeof candidate.event === 'object'
    && !Array.isArray(candidate.event)
    && (candidate.detail === undefined || typeof candidate.detail === 'string')
    && new TextEncoder().encode(JSON.stringify(candidate)).byteLength
      <= AI_RUN_V2_MAX_PROGRESS_TEXT_BYTES
  );
}

export function isAiRunTransportVersion(
  value: unknown
): value is AiRunTransportVersion {
  return (
    typeof value === 'string' &&
    (AI_RUN_TRANSPORT_VERSIONS as readonly string[]).includes(value)
  );
}

export function isAiRunV2AttemptStatus(
  value: unknown
): value is AiRunV2AttemptStatus {
  return (
    typeof value === 'string' &&
    (AI_RUN_V2_ATTEMPT_STATUSES as readonly string[]).includes(value)
  );
}

export function isAiRunV2ActiveAttemptStatus(
  value: unknown
): value is AiRunV2ActiveAttemptStatus {
  return (
    typeof value === 'string' &&
    (AI_RUN_V2_ACTIVE_ATTEMPT_STATUSES as readonly string[]).includes(value)
  );
}

export function isAiRunV2TerminalAttemptStatus(
  value: unknown
): value is AiRunV2TerminalAttemptStatus {
  return (
    typeof value === 'string' &&
    (AI_RUN_V2_TERMINAL_ATTEMPT_STATUSES as readonly string[]).includes(value)
  );
}

export function isAiRunArtifactStatus(
  value: unknown
): value is AiRunArtifactStatus {
  return (
    typeof value === 'string' &&
    (AI_RUN_ARTIFACT_STATUSES as readonly string[]).includes(value)
  );
}

export function isAiRunV2FailureCategory(
  value: unknown
): value is AiRunV2FailureCategory {
  return (
    typeof value === 'string' &&
    (AI_RUN_V2_FAILURE_CATEGORIES as readonly string[]).includes(value)
  );
}

export function isAiControlPlaneLeaseKey(
  value: unknown
): value is AiControlPlaneLeaseKey {
  return (
    typeof value === 'string' &&
    (AI_CONTROL_PLANE_LEASE_KEYS as readonly string[]).includes(value)
  );
}

export function isAiRunV2WorkloadLane(
  value: unknown
): value is AiRunV2WorkloadLane {
  return (
    typeof value === 'string' &&
    (AI_RUN_V2_WORKLOAD_LANES as readonly string[]).includes(value)
  );
}

export function isAiRunV2ServiceBusWorkloadLane(
  value: unknown,
): value is AiRunV2ServiceBusWorkloadLane {
  return (
    typeof value === 'string'
    && (AI_RUN_V2_SERVICE_BUS_WORKLOAD_LANES as readonly string[]).includes(
      value,
    )
  );
}

export function isAiRunV2CapacityClass(
  value: unknown,
): value is AiRunV2CapacityClass {
  return (
    typeof value === 'string'
    && (AI_RUN_V2_CAPACITY_CLASSES as readonly string[]).includes(value)
  );
}

export function isAiRunBlobRef(value: unknown): value is AiRunBlobRef {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    isNonEmptyString(candidate.container) && isNonEmptyString(candidate.key)
  );
}

function hasEnvelopeBase(value: unknown): value is AiRunV2EnvelopeBase {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.schemaVersion === AI_RUN_V2_SCHEMA_VERSION &&
    isNonEmptyString(candidate.eventId) &&
    isNonEmptyString(candidate.runId) &&
    isNonEmptyString(candidate.attemptId) &&
    isPositiveInteger(candidate.attemptNumber) &&
    isNonEmptyString(candidate.dispatchMessageId) &&
    isNonEmptyString(candidate.timestamp)
  );
}

export function isAiRunV2Command(value: unknown): value is AiRunV2Command {
  if (!hasEnvelopeBase(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.kind === 'dispatch_command' &&
    candidate.transport === 'servicebus-blob-v2' &&
    isAiRunV2WorkloadLane(candidate.workloadLane) &&
    isAiRunV2CapacityClass(candidate.capacityClass) &&
    isAiRunBlobRef(candidate.specRef) &&
    (
      candidate.deadlineAt === undefined
      || (
        isNonEmptyString(candidate.deadlineAt)
        && Number.isFinite(Date.parse(candidate.deadlineAt))
      )
    )
  );
}

export function isAiRunV2Checkpoint(
  value: unknown
): value is AiRunV2Checkpoint {
  if (!hasEnvelopeBase(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (!isPositiveInteger(candidate.checkpointSequence)) return false;
  if (candidate.kind === 'started') {
    return isNonEmptyString(candidate.containerAppsExecutionId);
  }
  if (candidate.kind === 'heartbeat') {
    return true;
  }
  if (candidate.kind === 'progress') {
    return (
      isNonEmptyString(candidate.phase)
      && isNonEmptyString(candidate.status)
      && (
        candidate.progress === undefined
        || isAiRunV2RunProgress(candidate.progress)
      )
    );
  }
  return false;
}

export function isAiRunV2Result(value: unknown): value is AiRunV2Result {
  if (!hasEnvelopeBase(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.kind !== 'terminal') return false;
  if (!isAiRunV2TerminalAttemptStatus(candidate.status)) return false;
  if (!isAiRunArtifactStatus(candidate.artifactStatus)) return false;
  if (
    candidate.failureCategory !== undefined &&
    !isAiRunV2FailureCategory(candidate.failureCategory)
  ) {
    return false;
  }
  if (
    candidate.manifestRef !== undefined &&
    !isAiRunBlobRef(candidate.manifestRef)
  ) {
    return false;
  }
  if (candidate.detail !== undefined && typeof candidate.detail !== 'string') {
    return false;
  }
  for (const field of [
    'durationMs',
    'inputTokens',
    'outputTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'costUsd',
  ] as const) {
    if (
      candidate[field] !== undefined
      && !isNonNegativeNumber(candidate[field])
    ) {
      return false;
    }
  }
  return true;
}

export function isAiRunV2ArtifactManifest(
  value: unknown
): value is AiRunV2ArtifactManifest {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.schemaVersion !== AI_RUN_V2_SCHEMA_VERSION) return false;
  if (candidate.transport !== 'servicebus-blob-v2') return false;
  if (!isNonEmptyString(candidate.runId)) return false;
  if (!isNonEmptyString(candidate.attemptId)) return false;
  if (!isPositiveInteger(candidate.attemptNumber)) return false;
  if (!isNonEmptyString(candidate.writtenAt)) return false;
  if (!Array.isArray(candidate.files)) return false;
  return candidate.files.every((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const file = entry as Record<string, unknown>;
    return (
      isNonEmptyString(file.path) &&
      isNonEmptyString(file.sha256) &&
      isNonNegativeInteger(file.sizeBytes) &&
      isAiRunBlobRef(file.ref)
    );
  });
}
