/**
 * The only place a Playbook step type is declared.
 *
 * TBI-016 asks for the smallest registry that works, and the smallest thing that works is a map
 * built from three literals at module load. There is no discovery, no plugin scan and no dynamic
 * registration: a closed set validated up front, in the spirit of `CONFIGURABLE_MENU_ITEMS` in
 * `src/shared/types/menuSettings.ts`.
 *
 * A descriptor is the whole of what the rest of Apex may know about a step type without running
 * one: what it takes and returns (Zod, per TBI-032), what executing it does outside its own row and
 * what the initiator must hold to do that (TBI-033), whether it suspends and for how long.
 * Everything that reasons about steps — the publish-time gate rule, the execution-time permission
 * re-check, the agent-step cap — reads this rather than branching on a step type's name.
 *
 * Four rules are enforced at registration: BR-005's deadline (a suspension with no deadline is a
 * run that waits forever, and no reconciliation sweep can ever end it), both schemas being real Zod
 * schemas, a non-empty permission list, and a classification from the current vocabulary. The
 * registry refuses to exist rather than letting any of those through, so the failure is a boot
 * failure and not a run that dies on its third step.
 */
import { z } from 'zod';
import { PLAYBOOK_CONNECTOR_IDS } from '../../../shared/types/playbookConnectors';
import { isInteractiveTaskDraft } from '../../../shared/utils/playbookAgentTask';
import {
  PLAYBOOK_GATE_NOTE_MAX,
  PLAYBOOK_MAX_OUTCOMES,
  PLAYBOOK_OUTCOME_PATTERN,
  PLAYBOOK_STEP_SIDE_EFFECTS,
} from '../../../shared/types/playbook';
import type {
  ApprovalGateStepConfig,
  BranchStepConfig,
  CursorAgentStepConfig,
  DeterministicVerifyStepConfig,
  ExportTemplateStepConfig,
  IngestArtifactStepConfig,
  IngestDocumentsStepConfig,
  InterviewStepConfig,
  NotifyStepConfig,
  PlaybookStepSideEffect,
  PlaybookStepTypeDescriptor,
  PlaybookSuspendReason,
} from '../../../shared/types/playbook';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * Deadline defaults.
 *
 * `cursor-agent` is 60 minutes because that is what the existing validation watcher already allows
 * an agent turn — a 5-second poll over 720 attempts in `documentValidationService.ts` — and BR-005
 * asks for the deadline to be derived from observed behaviour rather than chosen.
 *
 * `approval-gate` is 48 hours, which has no equivalent to derive from: a human wait is not an agent
 * wait. It is overridable per definition precisely because 48 hours is a guess and some gates will
 * want hours rather than days.
 */
export const CURSOR_AGENT_DEADLINE_MS = 60 * MINUTE_MS;
export const APPROVAL_GATE_DEADLINE_MS = 48 * HOUR_MS;

/**
 * An interview outlives the request that started it.
 *
 * Seven days is long enough for a BA to leave and return, and short enough for the sweep to end
 * an abandoned run. A node may set `deadlineMs` from 1 hour through 14 days.
 */
export const INTERVIEW_DEADLINE_MS = 7 * 24 * HOUR_MS;
export const INTERVIEW_MIN_DEADLINE_MS = HOUR_MS;
export const INTERVIEW_MAX_DEADLINE_MS = 14 * 24 * HOUR_MS;

/**
 * A completion time somebody can read as a time.
 *
 * Deliberately looser than a strict RFC 3339 check. What this is protecting against is a step
 * recording a completion time that is not a time at all — a run id, an empty string, a placeholder
 * — because the status view and the reconciliation sweep both treat this value as a moment. A
 * timestamp that parses but uses an unusual shape is not the failure worth refusing output over.
 */
const READABLE_TIMESTAMP = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), 'must be a timestamp that reads as a time');

/**
 * What each step type takes and returns, per TBI-032.
 *
 * Input schemas are the authority for a graph node's `config`; the matching interfaces in
 * `src/shared/types/playbook.ts` mirror them for callers holding a config at compile time. Output
 * schemas are parsed at the durable completion boundary, so a step cannot be recorded as complete
 * carrying something the next step's condition could not be evaluated against.
 */
const CURSOR_AGENT_INPUT_SCHEMA = z.object({
  skillPath: z.string().min(1).optional(),
  prompt: z.string().min(1),
  model: z.string().optional(),
  // Optional for immutable Phase 0 history; every newly published graph is checked separately.
  mcpProfile: z.enum(['repository-read-only']).optional().describe(
    'Read-only repository and network access; no external writes or deployment.'
  ),
  // The outer bound is the longest an interactive task may wait. An autonomous task is held to
  // CURSOR_AGENT_DEADLINE_MS by `resolveDeadlineMs` and by the publish check, which both know the
  // Skill; the schema alone does not.
  deadlineMs: z.number().positive().max(INTERVIEW_MAX_DEADLINE_MS).optional(),
  threadId: z.string().min(1).optional(),
  // Used only when the Skill is interactive. Publish refuses an interactive task without one.
  assigneeUserId: z.string().min(1).optional(),
  assigneeEmail: z.string().email().optional(),
  outcomes: z
    .array(z.string().regex(PLAYBOOK_OUTCOME_PATTERN))
    .min(2)
    .max(PLAYBOOK_MAX_OUTCOMES)
    .refine((values) => new Set(values).size === values.length, 'outcomes must be different')
    .optional()
    .describe('Results the agent picks from. A branch can route on the one it picked.'),
});

const CURSOR_AGENT_OUTPUT_SCHEMA = z.object({
  // An interactive task has one agent run per chat turn, so it has no single run id to report.
  agentRunId: z.string().optional(),
  /** Who approved the result. Set only by an interactive task. */
  approvedBy: z.string().optional(),
  completedAt: READABLE_TIMESTAMP,
  threadId: z.string().optional(),
  scorecard: z.unknown().optional(),
  reportMd: z.string().optional(),
  /** What the agent produced: a Skill's report if it wrote one, else its last reply. */
  output: z.string().optional(),
  /** The result the agent picked from the step's `outcomes`. */
  outcome: z.string().optional(),
});

const APPROVAL_GATE_INPUT_SCHEMA = z.object({
  // `positive()` also excludes NaN and Infinity, which is the whole requirement: a deadline that
  // never arrives is the thing BR-005 exists to prevent.
  deadlineMs: z.number().positive().optional(),
  subject: z.string().optional(),
  // Optional only for Phase 1 rows. Production gates provide both values together.
  approverPool: z.enum(['prd', 'design_doc', 'design_prototype', 'test_case', 'adr']).optional(),
  gatedStepId: z.string().min(1).optional(),
  notifyApprovers: z.boolean().optional(),
});

const APPROVAL_GATE_OUTPUT_SCHEMA = z.object({
  decision: z.enum(['approved', 'rejected']),
  decidedBy: z.string(),
  /** What the decider wrote for the steps after the gate, for example which fix option to take. */
  note: z.string().max(PLAYBOOK_GATE_NOTE_MAX).optional(),
  /** Optional structured payload passed downstream (e.g. finalized edits from Learning Harness). */
  payload: z.record(z.string(), z.unknown()).optional(),
  /** Top-level pass-through of `payload.cellUpdates` so downstream `export-template` steps can bind `${steps.<gate>.cellUpdates}`. */
  cellUpdates: z.array(
    z.object({
      sheet: z.string().min(1),
      cell: z.string().min(2),
      value: z.union([z.string(), z.number()]),
    }),
  ).optional(),
  /** Top-level pass-through of `payload.values` for downstream step bindings `${steps.<gate>.values}`. */
  values: z.record(z.string(), z.unknown()).optional(),
});

const CONNECTOR_INPUT_SCHEMA = z.object({
  integration: z.enum(PLAYBOOK_CONNECTOR_IDS),
  operation: z.string().min(1),
  parameters: z.record(z.string(), z.string()).optional(),
});

const CONNECTOR_OUTPUT_SCHEMA = z.object({
  integration: z.string(),
  operation: z.string(),
  parameters: z.record(z.string(), z.string()).optional(),
  /** The system's response as text. Later steps read it with `${steps.<id>.result}`. */
  result: z.string().optional(),
  /** True when `result` was cut to the size limit. */
  truncated: z.boolean().optional(),
  recordedAt: READABLE_TIMESTAMP,
});

const NOTIFY_INPUT_SCHEMA = z.object({
  title: z.string({ error: 'Give the notification a title.' }).min(1, 'Give the notification a title.'),
  body: z.string().optional(),
  link: z.string().optional(),
  recipientUserId: z.string().optional(),
});

const NOTIFY_OUTPUT_SCHEMA = z.object({
  notificationId: z.string(),
  // Required on the way out even though the config may omit it: by the time the step completes the
  // run initiator has been resolved, and "who was told" is the only thing this output is for.
  recipientUserId: z.string(),
});

const INGEST_ARTIFACT_INPUT_SCHEMA = z.object({
  documentType: z.enum(['design_doc', 'prd']),
  documentId: z.string().min(1),
  validationThreadId: z.string().min(1),
  scorecard: z.union([z.string().min(1), z.record(z.string(), z.unknown())]).optional(),
  reportMd: z.string().optional(),
});

const INGEST_ARTIFACT_OUTPUT_SCHEMA = z.object({
  outcome: z.enum(['applied', 'stale']),
  status: z.string().optional(),
  verdict: z.string().optional(),
  isReady: z.boolean().optional(),
});

const BRANCH_CONDITION_SCHEMA = z.object({
  sourceStepId: z.string().min(1),
  field: z.string().min(1),
  operator: z.enum(['eq', 'neq', 'in', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists', 'missing']),
  value: z.unknown(),
});

const BRANCH_INPUT_SCHEMA = z.object({
  condition: BRANCH_CONDITION_SCHEMA,
  whenTrue: z.string().min(1),
  whenFalse: z.string().min(1),
});

const BRANCH_OUTPUT_SCHEMA = z.object({
  matched: z.boolean(),
  continuation: z.string().min(1),
});

const INTERVIEW_INPUT_SCHEMA = z.object({
  mode: z.enum(['human_led', 'multi_agent_assisted']),
  profileKey: z.string().refine((value) => value.trim().length > 0, 'must be nonblank'),
  deadlineMs: z
    .number()
    .refine(
      (value) =>
        Number.isFinite(value) &&
        value >= INTERVIEW_MIN_DEADLINE_MS &&
        value <= INTERVIEW_MAX_DEADLINE_MS,
      'must be from 1 hour through 14 days'
    )
    .optional(),
  openingMessage: z.string().refine((value) => value.trim().length > 0, 'must be nonblank').optional(),
  skillSettingsId: z.string().refine((value) => value.trim().length > 0, 'must be nonblank').optional(),
});

/** A build can sit through several revisions plus requester wait. Not overridable. */
export const BUILD_STEP_DEADLINE_MS = INTERVIEW_MAX_DEADLINE_MS;

const BUILD_INPUT_SCHEMA = z.object({
  buildRunId: z.string().min(1),
  briefId: z.string().min(1),
  interviewId: z.string().min(1),
});

const BUILD_OUTPUT_SCHEMA = z.object({
  buildRunId: z.string().min(1),
  status: z.enum(['accepted', 'cancelled', 'failed']),
  pullRequestUrl: z.string().min(1).optional(),
});

const INTERVIEW_OUTPUT_SCHEMA = z.object({
  interviewId: z.string().min(1),
  briefId: z.string().min(1),
  briefVersion: z
    .number()
    .refine((value) => Number.isInteger(value) && value > 0, 'must be a positive integer'),
  approvedBy: z.string().min(1),
  approvedAt: READABLE_TIMESTAMP,
  unresolvedCount: z
    .number()
    .refine((value) => Number.isFinite(value) && value >= 0, 'must be nonnegative'),
});

const APEX_ACTION_INPUT_SCHEMA = z.object({
  operation: z.enum(['create-ado-items', 'create-work-item', 'post-ado-comment', 'set-document-status']),
  parameters: z.record(z.string(), z.unknown()),
}).superRefine((value, ctx) => {
  const parsed = apexActionParameterSchema(value.operation).safeParse(value.parameters);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: issue ? `${field}${issue.message}` : 'Check the action parameters.',
      path: ['parameters', ...(issue?.path ?? [])],
    });
  }
});

const APEX_ACTION_OUTPUT_SCHEMA = z.object({
  operation: z.string().min(1),
  summary: z.string().min(1),
  workItemId: z.number().int().positive().optional(),
});

const CLOUD_AGENT_DEADLINE_MS = 6 * HOUR_MS;

const BINDING_STRING = z.string().regex(
  /^\$\{(?:input\.[A-Za-z][A-Za-z0-9_]*|steps\.[A-Za-z][A-Za-z0-9_-]*\.[A-Za-z][A-Za-z0-9_]*)\}$/,
);

/**
 * Every work item field is optional. Without `workItemId` the step uses the nearest earlier step
 * that produced one, then the run input's `workItemId` (an Azure DevOps trigger sets it). Without
 * type or state the step reads them from Azure DevOps.
 */
const CLOUD_AGENT_INPUT_SCHEMA = z.object({
  workItemId: z.union([z.number().int().positive(), BINDING_STRING]).optional(),
  /** Set when the author asked for a specific id. Absent means the step may infer one. */
  workItemSource: z.enum(['automatic', 'manual']).optional(),
  workItemType: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
  tags: z.string().optional(),
  prompt: z.string().optional(),
  model: z.string().min(1).optional(),
  deadlineMs: z.number().positive().optional(),
});

const CLOUD_AGENT_OUTPUT_SCHEMA = z.object({
  runId: z.string().min(1),
  status: z.string().min(1),
  pullRequestUrl: z.string().nullable(),
});

const JOIN_INPUT_SCHEMA = z.object({
  predecessors: z.array(z.string().min(1)).min(2),
  policy: z.union([
    z.literal('all'),
    z.object({ atLeast: z.number().int().positive() }),
  ]),
});

const JOIN_OUTPUT_SCHEMA = z.object({
  arms: z.record(z.string(), z.record(z.string(), z.unknown())),
});

const LOOP_INPUT_SCHEMA = z.object({
  maxIterations: z.number().int().positive(),
});

const FOREACH_INPUT_SCHEMA = LOOP_INPUT_SCHEMA.extend({
  // A binding is resolved when the step runs, so the list can come from an earlier step.
  items: z.union([z.array(z.unknown()), BINDING_STRING]),
});

const UNTIL_INPUT_SCHEMA = LOOP_INPUT_SCHEMA.extend({
  // A binding lets the check read the body step, which runs before each check.
  done: z.union([z.boolean(), BINDING_STRING]),
  iteration: z.number().int().nonnegative(),
});

const LOOP_OUTPUT_SCHEMA = z.object({
  iterations: z.number().int().nonnegative(),
  /** False once an until condition is met. Absent on foreach, which uses `iterations`. */
  continue: z.boolean().optional(),
});

export function apexActionParameterSchema(operation: string): z.ZodTypeAny {
  if (operation === 'create-ado-items') {
    return z.object({
      epic: z.object({ id: z.string().min(1), title: z.string().min(1) }),
      features: z.array(z.object({
        id: z.string().min(1),
        title: z.string().min(1),
      })).default([]),
      pbis: z.array(z.object({
        id: z.string().min(1),
        parentId: z.string().min(1),
        title: z.string().min(1),
      })).default([]),
    });
  }
  if (operation === 'create-work-item') {
    return z.object({
      workItemType: z.string().min(1),
      title: z.string().min(1),
      description: z.string().min(1),
    });
  }
  if (operation === 'post-ado-comment') {
    return z.object({
      workItemId: z.union([z.number().int().positive(), BINDING_STRING]),
      text: z.string().min(1),
      /** `markdown` converts the text to Azure DevOps HTML first. The default posts it as written. */
      format: z.enum(['html', 'markdown']).optional(),
      /** Added to the work item after the comment is posted. */
      tag: z.string().trim().max(100).regex(/^[^;,]*$/, 'A tag cannot contain ; or ,').optional(),
      /** Mentions whoever created the work item, so Azure DevOps notifies them. */
      mentionCreator: z.boolean().optional(),
      /** Azure DevOps team, group, or user display names, separated by commas. Each one is mentioned. */
      mentions: z.string().trim().max(500).optional(),
    });
  }
  if (operation === 'set-document-status') {
    return z.object({
      documentType: z.enum(['design_doc', 'prd']),
      documentId: z.string().min(1),
      status: z.literal('approved'),
    });
  }
  return z.never();
}

const INGEST_DOCUMENTS_INPUT_SCHEMA = z.object({
  files: z.union([
    z
      .array(
        z.object({
          path: z.string().min(1),
          label: z.string().min(1).optional(),
          mimeType: z.string().min(1).optional(),
        })
      )
      .min(1),
    BINDING_STRING,
  ]),
  ocrMinCharsPerPage: z.number().int().positive().max(10_000).optional(),
  windowSizePages: z.number().int().positive().max(200).optional(),
  windowOverlapPages: z.number().int().nonnegative().max(20).optional(),
});

const INGEST_DOCUMENTS_OUTPUT_SCHEMA = z.object({
  totalFiles: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
  scannedCandidateCount: z.number().int().nonnegative(),
  scannedCandidatePages: z.array(
    z.object({
      file: z.string(),
      pageNum: z.number().int().positive(),
      charCount: z.number().int().nonnegative(),
    })
  ),
  files: z.array(
    z.object({
      file: z.string(),
      format: z.enum(['pdf', 'docx', 'xlsx', 'text']),
      pageCount: z.number().int().nonnegative(),
      totalChars: z.number().int().nonnegative(),
      sha256: z.string().min(64),
    })
  ),
  pages: z.array(
    z.object({
      file: z.string(),
      pageNum: z.number().int().positive(),
      charCount: z.number().int().nonnegative(),
      scannedCandidate: z.boolean(),
      text: z.string(),
    })
  ),
  windows: z.array(
    z.object({
      windowIndex: z.number().int().nonnegative(),
      file: z.string(),
      startPage: z.number().int().positive(),
      endPage: z.number().int().positive(),
      pageCount: z.number().int().positive(),
      text: z.string(),
    })
  ),
  completedAt: READABLE_TIMESTAMP,
});

const DETERMINISTIC_VERIFY_INPUT_SCHEMA = z.object({
  pages: z.union([
    z
      .array(
        z.object({
          file: z.string().min(1),
          pageNum: z.number().int().positive(),
          text: z.string(),
          charCount: z.number().int().nonnegative().optional(),
          scannedCandidate: z.boolean().optional(),
        })
      )
      .min(1),
    BINDING_STRING,
  ]),
  extractedItems: z
    .union([
      z.array(
        z.object({
          id: z.string().optional(),
          page: z.union([z.number().int().positive(), z.string()]).optional(),
          pages: z.array(z.number().int().positive()).optional(),
          category: z.string().optional(),
          ref: z.string().optional(),
          summary: z.string().optional(),
        })
      ),
      BINDING_STRING,
    ])
    .optional(),
  patterns: z
    .array(
      z.object({
        id: z.string().min(1),
        label: z.string().min(1),
        severity: z.enum(['critical', 'high', 'medium', 'low']),
        requireCitation: z.boolean().optional(),
        pattern: z.string().min(1),
        flags: z.string().optional(),
      })
    )
    .optional(),
  patternsFilePath: z.string().min(1).optional(),
  ocrMinCharsPerPage: z.number().int().positive().max(10_000).optional(),
}).refine(
  (value) => (Array.isArray(value.patterns) && value.patterns.length > 0) || Boolean(value.patternsFilePath),
  { message: 'Provide either inline patterns or a patternsFilePath JSON rule pack.' },
);

const DETERMINISTIC_VERIFY_OUTPUT_SCHEMA = z.object({
  totalPages: z.number().int().nonnegative(),
  citedPagesCount: z.number().int().nonnegative(),
  scannedCandidateCount: z.number().int().nonnegative(),
  scannedCandidatePages: z.array(
    z.object({
      file: z.string(),
      pageNum: z.number().int().positive(),
      charCount: z.number().int().nonnegative(),
    })
  ),
  needsRescuePass: z.boolean(),
  uncitedHighRiskCount: z.number().int().nonnegative(),
  uncitedHighRiskPages: z.array(
    z.object({
      file: z.string(),
      pageNum: z.number().int().positive(),
      categories: z.array(z.string()),
      snippet: z.string(),
    })
  ),
  categoryCounts: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      severity: z.enum(['critical', 'high', 'medium', 'low']),
      totalHits: z.number().int().nonnegative(),
      matchedPageCount: z.number().int().nonnegative(),
      samplePages: z.array(z.number().int().positive()),
    })
  ),
  auditRows: z.array(z.array(z.union([z.string(), z.number()]))),
  completedAt: READABLE_TIMESTAMP,
});

const EXPORT_TEMPLATE_INPUT_SCHEMA = z.object({
  format: z.enum(['docx', 'xlsx']),
  fileName: z.string().min(1),
  outputDir: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  subtitle: z.string().optional(),
  sections: z
    .union([
      z.array(
        z.object({
          heading: z.string().min(1),
          intro: z.string().optional(),
          table: z
            .object({
              headers: z.array(z.string()).min(1),
              // A whole-string binding such as `${steps.ingest.totalFiles}` keeps its number type.
              rows: z.union([
                z.array(z.array(z.union([z.string(), z.number(), z.boolean()]))),
                BINDING_STRING,
              ]),
              columnWidths: z.array(z.number().int().positive()).optional(),
            })
            .optional(),
          paragraphs: z.union([z.array(z.string()), BINDING_STRING]).optional(),
        })
      ),
      BINDING_STRING,
    ])
    .optional(),
  sheets: z
    .union([
      z.array(
        z.object({
          name: z.string().min(1),
          headers: z.array(z.string()).min(1),
          rows: z.union([
            z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
            BINDING_STRING,
          ]),
        })
      ),
      BINDING_STRING,
    ])
    .optional(),
  templatePath: z.string().min(1).optional(),
  cellUpdates: z
    .union([
      z.array(
        z.object({
          sheet: z.string().min(1),
          cell: z.string().min(2),
          value: z.union([z.string(), z.number()]),
        })
      ),
      BINDING_STRING,
    ])
    .optional(),
});

const EXPORT_TEMPLATE_OUTPUT_SCHEMA = z.object({
  fileName: z.string().min(1),
  format: z.enum(['docx', 'xlsx']),
  outputPath: z.string().min(1),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().min(64),
  sheetCount: z.number().int().positive().optional(),
  sectionCount: z.number().int().positive().optional(),
  completedAt: READABLE_TIMESTAMP,
});

/** The step types Apex ships. Adding a fourth is a change to this array and nowhere else. */
export const PRODUCTION_STEP_TYPES: readonly PlaybookStepTypeDescriptor[] = [
  {
    stepType: 'cursor-agent',
    schemaVersion: 1,
    canSuspend: true,
    defaultDeadlineMs: CURSOR_AGENT_DEADLINE_MS,
    // A definition may shorten the observed ceiling, but never extend it.
    deadlineOverridable: true,
    suspendReason: 'agent_run',
    isAgentStep: true,
    // Hands work to Cursor, which Apex does not own and cannot roll back.
    sideEffect: 'leaves-apex',
    requiredPermissions: ['playbooks:run'],
    inputSchema: CURSOR_AGENT_INPUT_SCHEMA,
    outputSchema: CURSOR_AGENT_OUTPUT_SCHEMA,
  },
  {
    stepType: 'ingest-artifact',
    schemaVersion: 1,
    canSuspend: false,
    isAgentStep: false,
    sideEffect: 'writes-apex',
    requiredPermissions: ['design-docs:review', 'prds:review'],
    inputSchema: INGEST_ARTIFACT_INPUT_SCHEMA,
    outputSchema: INGEST_ARTIFACT_OUTPUT_SCHEMA,
  },
  {
    stepType: 'branch',
    schemaVersion: 1,
    canSuspend: false,
    isAgentStep: false,
    sideEffect: 'read',
    requiredPermissions: ['playbooks:view'],
    inputSchema: BRANCH_INPUT_SCHEMA,
    outputSchema: BRANCH_OUTPUT_SCHEMA,
  },
  {
    stepType: 'approval-gate',
    schemaVersion: 1,
    canSuspend: true,
    defaultDeadlineMs: APPROVAL_GATE_DEADLINE_MS,
    deadlineOverridable: true,
    suspendReason: 'approval_gate',
    isAgentStep: false,
    // Waiting changes nothing; the decision it records lives on its own step-run row.
    sideEffect: 'read',
    // Reading the run is all a gate does before someone decides, so viewing is all it needs.
    requiredPermissions: ['playbooks:view'],
    inputSchema: APPROVAL_GATE_INPUT_SCHEMA,
    outputSchema: APPROVAL_GATE_OUTPUT_SCHEMA,
  },
  {
    stepType: 'notify',
    schemaVersion: 1,
    // Completes as soon as the notification row is written, so there is nothing to wait for and
    // therefore nothing to expire.
    canSuspend: false,
    isAgentStep: false,
    sideEffect: 'writes-apex',
    requiredPermissions: ['playbooks:run'],
    inputSchema: NOTIFY_INPUT_SCHEMA,
    outputSchema: NOTIFY_OUTPUT_SCHEMA,
  },
  {
    stepType: 'connector',
    schemaVersion: 1,
    canSuspend: false,
    isAgentStep: false,
    // Classified by step type as a read. An operation that writes outside Apex is caught by the
    // guard, which looks at the configured operation (`connectorConfigWrites`).
    sideEffect: 'read',
    requiredPermissions: ['playbooks:run'],
    inputSchema: CONNECTOR_INPUT_SCHEMA,
    outputSchema: CONNECTOR_OUTPUT_SCHEMA,
  },
  {
    stepType: 'interview',
    schemaVersion: 1,
    canSuspend: true,
    defaultDeadlineMs: INTERVIEW_DEADLINE_MS,
    deadlineOverridable: true,
    suspendReason: 'interview',
    isAgentStep: false,
    // Creates Apex interview and thread rows. It does not hand work to an external system.
    sideEffect: 'writes-apex',
    requiredPermissions: ['playbooks:run'],
    inputSchema: INTERVIEW_INPUT_SCHEMA,
    outputSchema: INTERVIEW_OUTPUT_SCHEMA,
  },
  {
    stepType: 'apex-action',
    schemaVersion: 1,
    canSuspend: false,
    isAgentStep: false,
    sideEffect: 'leaves-apex',
    requiredPermissions: ['playbooks:run'],
    inputSchema: APEX_ACTION_INPUT_SCHEMA,
    outputSchema: APEX_ACTION_OUTPUT_SCHEMA,
  },
  {
    stepType: 'cloud-agent',
    schemaVersion: 1,
    canSuspend: true,
    defaultDeadlineMs: CLOUD_AGENT_DEADLINE_MS,
    deadlineOverridable: true,
    suspendReason: 'agent_run',
    isAgentStep: true,
    sideEffect: 'leaves-apex',
    requiredPermissions: ['playbooks:run'],
    inputSchema: CLOUD_AGENT_INPUT_SCHEMA,
    outputSchema: CLOUD_AGENT_OUTPUT_SCHEMA,
  },
  {
    stepType: 'join',
    schemaVersion: 1,
    canSuspend: false,
    isAgentStep: false,
    sideEffect: 'read',
    requiredPermissions: ['playbooks:run'],
    inputSchema: JOIN_INPUT_SCHEMA,
    outputSchema: JOIN_OUTPUT_SCHEMA,
  },
  {
    stepType: 'foreach',
    schemaVersion: 1,
    canSuspend: false,
    isAgentStep: false,
    sideEffect: 'read',
    requiredPermissions: ['playbooks:run'],
    inputSchema: FOREACH_INPUT_SCHEMA,
    outputSchema: LOOP_OUTPUT_SCHEMA,
  },
  {
    stepType: 'until',
    schemaVersion: 1,
    canSuspend: false,
    isAgentStep: false,
    sideEffect: 'read',
    requiredPermissions: ['playbooks:run'],
    inputSchema: UNTIL_INPUT_SCHEMA,
    outputSchema: LOOP_OUTPUT_SCHEMA,
  },
  {
    stepType: 'build',
    schemaVersion: 1,
    canSuspend: true,
    defaultDeadlineMs: BUILD_STEP_DEADLINE_MS,
    deadlineOverridable: false,
    suspendReason: 'build',
    isAgentStep: false,
    // Writes Apex rows and parks. Cursor and Azure DevOps run from a later dispatcher.
    sideEffect: 'writes-apex',
    requiredPermissions: ['builds:run'],
    inputSchema: BUILD_INPUT_SCHEMA,
    outputSchema: BUILD_OUTPUT_SCHEMA,
  },
  {
    stepType: 'ingest-documents',
    schemaVersion: 1,
    canSuspend: false,
    isAgentStep: false,
    sideEffect: 'read',
    requiredPermissions: ['playbooks:run'],
    inputSchema: INGEST_DOCUMENTS_INPUT_SCHEMA,
    outputSchema: INGEST_DOCUMENTS_OUTPUT_SCHEMA,
  },
  {
    stepType: 'deterministic-verify',
    schemaVersion: 1,
    canSuspend: false,
    isAgentStep: false,
    sideEffect: 'read',
    requiredPermissions: ['playbooks:run'],
    inputSchema: DETERMINISTIC_VERIFY_INPUT_SCHEMA,
    outputSchema: DETERMINISTIC_VERIFY_OUTPUT_SCHEMA,
  },
  {
    stepType: 'export-template',
    schemaVersion: 1,
    canSuspend: false,
    isAgentStep: false,
    sideEffect: 'writes-apex',
    requiredPermissions: ['playbooks:run'],
    inputSchema: EXPORT_TEMPLATE_INPUT_SCHEMA,
    outputSchema: EXPORT_TEMPLATE_OUTPUT_SCHEMA,
  },
];

export class PlaybookStepTypeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlaybookStepTypeError';
  }
}

export class UnknownPlaybookStepTypeError extends PlaybookStepTypeError {
  constructor(stepType: string, known: readonly string[]) {
    super(`Unknown Playbook step type "${stepType}". Registered types: ${known.join(', ')}.`);
    this.name = 'UnknownPlaybookStepTypeError';
  }
}

/**
 * Whether a declared schema is a Zod schema, rather than something shaped like one.
 *
 * `instanceof` and not a check for a `parse` method: an object with the right method names is
 * exactly what a hand-rolled stand-in looks like, and one that validates nothing would let every
 * later parse call succeed on anything. Nothing is parsed here — a schema of entirely optional
 * fields is perfectly valid, and inventing sample data to try it against would be testing the
 * sample rather than the declaration.
 */
function assertZodSchema(stepType: string, field: string, schema: unknown): void {
  if (!(schema instanceof z.ZodType)) {
    throw new PlaybookStepTypeError(
      `Step type "${stepType}" declares no usable Zod ${field}. ` +
        'Every step type states what it takes and what it returns, and an object that merely ' +
        'looks like a schema validates nothing.'
    );
  }
}

/**
 * The rules the registry exists to enforce, stated once.
 *
 * The descriptor type already makes most of these fail to compile — a suspendable type with no
 * deadline, an empty permission tuple, a classification that no longer exists. This is the runtime
 * half, and it is not redundant: a descriptor assembled from configuration, widened through a cast,
 * or arriving from a test helper never meets the compiler's version of the rule.
 */
export function validateStepTypeDescriptor(descriptor: PlaybookStepTypeDescriptor): void {
  const { stepType } = descriptor;

  if (!stepType || !stepType.trim()) {
    throw new PlaybookStepTypeError('A Playbook step type descriptor must declare a stepType.');
  }

  if (!Number.isInteger(descriptor.schemaVersion) || descriptor.schemaVersion < 1) {
    throw new PlaybookStepTypeError(
      `Step type "${stepType}" must declare a positive integer schemaVersion.`
    );
  }

  assertZodSchema(stepType, 'inputSchema', descriptor.inputSchema);
  assertZodSchema(stepType, 'outputSchema', descriptor.outputSchema);

  if (!PLAYBOOK_STEP_SIDE_EFFECTS.includes(descriptor.sideEffect)) {
    throw new PlaybookStepTypeError(
      `Step type "${stepType}" declares the sideEffect "${descriptor.sideEffect}", which is not ` +
        `one of: ${PLAYBOOK_STEP_SIDE_EFFECTS.join(', ')}.`
    );
  }

  const permissions = descriptor.requiredPermissions;
  const declaresPermission =
    Array.isArray(permissions) &&
    permissions.length > 0 &&
    permissions.every((permission) => typeof permission === 'string' && permission.trim() !== '');

  if (!declaresPermission) {
    throw new PlaybookStepTypeError(
      `Step type "${stepType}" declares no usable requiredPermissions. ` +
        'A step type that names no permission executes on whatever authority admitted the run, ' +
        'which is not the same thing as being permitted.'
    );
  }

  if (descriptor.canSuspend) {
    const deadline = descriptor.defaultDeadlineMs;
    if (typeof deadline !== 'number' || !Number.isFinite(deadline) || deadline <= 0) {
      throw new PlaybookStepTypeError(
        `Step type "${stepType}" can suspend but declares no usable defaultDeadlineMs. ` +
          'Every suspension needs a deadline, or the run waits forever and no sweep can end it.'
      );
    }
  } else if (descriptor.defaultDeadlineMs !== undefined) {
    throw new PlaybookStepTypeError(
      `Step type "${stepType}" cannot suspend, so a defaultDeadlineMs would never be read. ` +
        'Remove it rather than leaving a value that looks meaningful.'
    );
  }
}

/**
 * Builds a registry, validating every descriptor on the way in.
 *
 * A factory rather than a mutable global with a `register()` function, so that a test can build a
 * registry from a deliberately malformed descriptor without leaving the real one damaged for every
 * test that follows.
 */
export function createStepTypeRegistry(
  descriptors: readonly PlaybookStepTypeDescriptor[]
): ReadonlyMap<string, PlaybookStepTypeDescriptor> {
  const registry = new Map<string, PlaybookStepTypeDescriptor>();

  for (const descriptor of descriptors) {
    validateStepTypeDescriptor(descriptor);
    if (registry.has(descriptor.stepType)) {
      throw new PlaybookStepTypeError(
        `Playbook step type "${descriptor.stepType}" is declared twice. ` +
          'Two descriptors for one type means the behaviour depends on array order.'
      );
    }
    registry.set(descriptor.stepType, descriptor);
  }

  return registry;
}

/**
 * Built at module load, not on first use.
 *
 * TBI-016's non-functional requirement is that a bad descriptor fails at startup. Building here
 * means importing this module is what surfaces the failure, and `src/server/index.ts` imports it
 * during boot — so the process dies before it serves a request rather than when a run first reaches
 * a step.
 */
const stepTypeRegistry = createStepTypeRegistry(PRODUCTION_STEP_TYPES);

export function listStepTypeDescriptors(): readonly PlaybookStepTypeDescriptor[] {
  return [...stepTypeRegistry.values()];
}

export function isRegisteredStepType(stepType: string): boolean {
  return stepTypeRegistry.has(stepType);
}

/** Phase 2 types, including the production form of the existing approval gate. */
export function isProductionAdapterStep(
  stepType: string,
  config: Record<string, unknown> = {},
): boolean {
  return stepType === 'ingest-artifact'
    || stepType === 'branch'
    || (stepType === 'approval-gate' && Boolean(config.approverPool));
}

export const isApprovalGateStepType = (stepType: string): boolean =>
  stepType === 'approval-gate';

export const isBranchStepType = (stepType: string): boolean =>
  stepType === 'branch';

export const INGEST_DOCUMENTS_STEP_TYPE = 'ingest-documents';

export const isIngestDocumentsStepType = (stepType: string): boolean =>
  stepType === INGEST_DOCUMENTS_STEP_TYPE;

export const isDeterministicVerifyStepType = (stepType: string): boolean =>
  stepType === 'deterministic-verify';

export const isExportTemplateStepType = (stepType: string): boolean =>
  stepType === 'export-template';

export function requiredPermissionsForStep(
  stepType: string,
  config: Record<string, unknown>,
): readonly string[] {
  const declared = getStepTypeDescriptor(stepType).requiredPermissions;
  if (stepType === 'apex-action' && config.operation === 'set-document-status') {
    const parameters = config.parameters;
    const documentType = parameters && typeof parameters === 'object'
      ? (parameters as { documentType?: unknown }).documentType
      : undefined;
    return documentType === 'prd' ? ['prds:review'] : ['design-docs:review'];
  }
  if (stepType !== 'ingest-artifact') return declared;
  return config.documentType === 'design_doc'
    ? ['design-docs:review']
    : ['prds:review'];
}

/** Looks up a descriptor, refusing rather than returning undefined for an unknown type. */
export function getStepTypeDescriptor(stepType: string): PlaybookStepTypeDescriptor {
  const descriptor = stepTypeRegistry.get(stepType);
  if (!descriptor) {
    throw new UnknownPlaybookStepTypeError(stepType, [...stepTypeRegistry.keys()]);
  }
  return descriptor;
}

/**
 * How long a step of this type waits, given what the definition asked for.
 *
 * An override on a type that does not permit one is refused rather than ignored: silently using a
 * different number than the definition states is how a gate that was meant to expire in an hour
 * sits open for two days.
 */
export function resolveDeadlineMs(
  stepType: string,
  overrideMs?: number,
  options: { interactive?: boolean } = {},
): number {
  const descriptor = getStepTypeDescriptor(stepType);

  if (!descriptor.canSuspend) {
    throw new PlaybookStepTypeError(
      `Step type "${stepType}" cannot suspend, so it has no deadline to resolve.`
    );
  }

  // An Agent task whose Skill is interactive waits for a person, like an interview does.
  const waitsForPerson = stepType === 'interview' || (stepType === 'cursor-agent' && options.interactive === true);
  const defaultMs = waitsForPerson ? INTERVIEW_DEADLINE_MS : descriptor.defaultDeadlineMs;

  if (overrideMs === undefined) return defaultMs;

  if (!descriptor.deadlineOverridable) {
    throw new PlaybookStepTypeError(
      `Step type "${stepType}" does not allow a per-definition deadline; its default is derived ` +
        'from what the platform tolerates, not chosen.'
    );
  }

  if (!Number.isFinite(overrideMs) || overrideMs <= 0) {
    throw new PlaybookStepTypeError(
      `Deadline override for step type "${stepType}" must be a positive number of milliseconds.`
    );
  }

  if (!waitsForPerson && (stepType === 'cursor-agent' || stepType === 'cloud-agent') && overrideMs > descriptor.defaultDeadlineMs) {
    throw new PlaybookStepTypeError(
      stepType === 'cursor-agent'
        ? 'An autonomous Agent task may shorten its 60-minute limit but not exceed it. Use an interactive Skill for a longer wait.'
        : `Deadline override for step type "${stepType}" may shorten the derived default but not exceed it.`
    );
  }

  if (waitsForPerson && (overrideMs < INTERVIEW_MIN_DEADLINE_MS || overrideMs > INTERVIEW_MAX_DEADLINE_MS)) {
    throw new PlaybookStepTypeError(
      `Deadline override for step type "${stepType}" must be from 1 hour through 14 days.`
    );
  }

  return overrideMs;
}

/**
 * What a parked step of this type is waiting on.
 *
 * Deliberately tolerant of an unknown step type, unlike every other lookup here. This is read by
 * the status projection against historical rows, and a run recorded before a step type was renamed
 * or removed must still render rather than throwing. An unregistered type reads as `agent_run`
 * because no current adapter could have produced it, so it is not a gate anyone can go and approve.
 */
export function suspendReasonForStepType(stepType: string): PlaybookSuspendReason {
  const descriptor = stepTypeRegistry.get(stepType);
  return descriptor?.canSuspend ? descriptor.suspendReason : 'agent_run';
}

/**
 * Like `suspendReasonForStepType`, but reads the parked row. An Agent task is one step type that
 * waits on a machine or, for an interactive Skill, on a person; only the row's draft tells which.
 */
export function suspendReasonForStep(
  stepType: string,
  outputInline: unknown,
): PlaybookSuspendReason {
  if (isInteractiveAgentTaskRow(stepType, outputInline)) return 'interactive_agent';
  return suspendReasonForStepType(stepType);
}

/** True for an Agent task row that is a chat with an assignee rather than an autonomous run. */
export function isInteractiveAgentTaskRow(stepType: string, outputInline: unknown): boolean {
  return stepType === 'cursor-agent' && isInteractiveTaskDraft(outputInline);
}

/**
 * Whether this type counts against the agent-step cap.
 *
 * Tolerant of an unknown type for the same reason `suspendReasonForStepType` is: the guard runs
 * over stored definition graphs, and one naming a type that no longer exists should be refused by
 * the step-type check rather than crash the counter on its way there.
 */
export function isAgentStepType(stepType: string): boolean {
  return stepTypeRegistry.get(stepType)?.isAgentStep ?? false;
}

/**
 * What executing a step of this type does outside its own row.
 *
 * Undefined for a type nobody recognises, rather than any of the three classifications. A type the
 * registry cannot name has not been shown to be harmless, and a caller that wants to treat it as
 * such should have to say so.
 */
export function sideEffectOfStepType(stepType: string): PlaybookStepSideEffect | undefined {
  return stepTypeRegistry.get(stepType)?.sideEffect;
}

/**
 * Whether the execution-time permission re-check applies to this step type.
 *
 * A `read` step is left alone: re-checking it would cost a query per step to re-derive an answer
 * nothing acts on. Anything else is re-checked, and so is an unknown type — an unrecognised step
 * type is the one case where skipping the check cannot be justified, even though `executeStep`
 * refuses an unregistered type before this is ever consulted.
 */
export function requiresInitiatorPermissionRecheck(stepType: string): boolean {
  return sideEffectOfStepType(stepType) !== 'read';
}

/**
 * Refuses a Skill when this step type still names an explicit list.
 *
 * A missing list means the step type does not restrict the path. `cursor-agent` is in that
 * group: which Skill runs is the graph author's choice, and the capability policy is what
 * limits the run. An empty list still refuses every path.
 */
export function assertSkillAllowed(stepType: string, skillPath: string): void {
  const allowed = getStepTypeDescriptor(stepType).allowedSkillPaths;
  if (!allowed) return;

  // Project settings store repo-root paths with a leading '/'; a declared list does not.
  const repoRelativePath = skillPath.startsWith('/') ? skillPath.slice(1) : skillPath;

  if (!allowed.includes(repoRelativePath)) {
    throw new PlaybookStepTypeError(
      `Step type "${stepType}" may not run Skill "${skillPath}". ` +
        `Permitted: ${allowed.join(', ') || 'no Skills'}.`
    );
  }
}

/**
 * Called from `src/server/index.ts` during boot.
 *
 * The module-level build above already rejects a malformed descriptor, but it does so as an import
 * error, which surfaces as whichever module happened to pull this one in first. This gives the
 * failure a name and a place, and additionally asserts the things a per-descriptor check cannot
 * see: that the three types the product actually ships are present, and that a type permitted to
 * run Skills actually names some. An empty allow-list would be a step type that can never execute.
 *
 * The named three are a boot assertion, not a constraint on the registry — `createStepTypeRegistry`
 * stays generic so a fourth type can be registered by a caller without editing anything here.
 */
export function validateStepTypeRegistry(
  registry: { has(stepType: string): boolean } = stepTypeRegistry,
): void {
  const expected = [
    'cursor-agent',
    'approval-gate',
    'notify',
    'connector',
    'ingest-artifact',
    'branch',
    'interview',
    'apex-action',
    'cloud-agent',
    'join',
    'foreach',
    'until',
    'build',
    'ingest-documents',
    'deterministic-verify',
    'export-template',
  ];
  const missing = expected.filter((stepType) => !registry.has(stepType));

  if (missing.length > 0) {
    throw new PlaybookStepTypeError(
      `Playbook step type registry is missing: ${missing.join(', ')}. ` +
        'Apex ships every production step type.'
    );
  }

  for (const descriptor of stepTypeRegistry.values()) {
    if (descriptor.allowedSkillPaths && descriptor.allowedSkillPaths.length === 0) {
      throw new PlaybookStepTypeError(
        `Step type "${descriptor.stepType}" declares an empty Skill allow-list, so every step of ` +
          'that type would be refused. Remove the list or name a Skill.'
      );
    }
  }
}

/** Config shapes, re-exported so adapters import their contract from the registry they register with. */
export type {
  ApprovalGateStepConfig,
  BranchStepConfig,
  CursorAgentStepConfig,
  DeterministicVerifyStepConfig,
  ExportTemplateStepConfig,
  IngestArtifactStepConfig,
  IngestDocumentsStepConfig,
  InterviewStepConfig,
  NotifyStepConfig,
  PlaybookStepTypeDescriptor,
};
