import {
  isCursorModelParamList,
  isEffortLevel,
  type CursorModelParam,
  type EffortLevel,
} from './effort';
import type { BackgroundWorkflowClass } from './backgroundWorkflow';
import type { SkillProvider } from './projectSettings';
import {
  isJudgeOutputSchema,
  isWorkflowEvaluationRunIdentity,
  JUDGE_RESULT_FILE,
  WORKFLOW_EVALUATION_SCRATCH_PATHS,
  type WorkflowEvaluationRunIdentity,
} from './aiRunV2EvaluationSpec';
import {
  isPlaybookAgentRunPolicy,
  type PlaybookAgentRunPolicy,
} from './playbookExecutionCapability';

export const AI_RUN_V2_DOCUMENT_WORKFLOW_CLASSES = [
  'prd',
  'adr',
  'design-doc',
  'validation',
  'test-cases',
  'walkthrough-smart-tagging',
  'playbook-step',
  'evaluation-judge',
  'evaluation-promptfoo',
  'skill-learning',
  'observability-po-digest',
  'product-request',
] as const satisfies readonly BackgroundWorkflowClass[];

const JUDGE_SCRATCH_PATHS: readonly string[] = Object.values(WORKFLOW_EVALUATION_SCRATCH_PATHS);

/** Inputs and the one result file of a `skill-learning` run (candidate drafts, sampled judging, check mining). */
export const SKILL_LEARNING_SCRATCH_PATHS = {
  input: '.ai-pilot/skill-learning/input.json',
  outputSchema: '.ai-pilot/skill-learning/output-schema.json',
} as const;
export const SKILL_LEARNING_RESULT_FILE = 'skill-learning-result.json';
const SKILL_LEARNING_SCRATCH_PATH_LIST: readonly string[] = Object.values(SKILL_LEARNING_SCRATCH_PATHS);

/** Inputs and the one result file of an `observability-po-digest` run. */
export const OBSERVABILITY_PO_DIGEST_SCRATCH_PATHS = {
  input: '.ai-pilot/observability-po-digest/telemetry-rollup.md',
  outputSchema: '.ai-pilot/observability-po-digest/output-schema.json',
} as const;
export const OBSERVABILITY_PO_DIGEST_RESULT_FILE = 'observability-po-digest.json';
const OBSERVABILITY_PO_DIGEST_SCRATCH_PATH_LIST: readonly string[] = Object.values(
  OBSERVABILITY_PO_DIGEST_SCRATCH_PATHS,
);

/**
 * Inputs and the one result file of a `product-request` run (Request a Product evaluation or
 * AI draft edit). The intake answers go in `.ai-pilot/kickoff-context.md`.
 */
export const PRODUCT_REQUEST_SCRATCH_PATHS = {
  outputSchema: '.ai-pilot/product-request/output-schema.json',
  referenceFiles: '.ai-pilot/product-request/reference-files.md',
  currentDraft: '.ai-pilot/product-request/current-draft.json',
  editInstruction: '.ai-pilot/product-request/edit-instruction.md',
} as const;
export const PRODUCT_REQUEST_RESULT_FILE = 'product-request-result.json';
const PRODUCT_REQUEST_SCRATCH_PATH_LIST: readonly string[] = Object.values(PRODUCT_REQUEST_SCRATCH_PATHS);

/** Workflows whose single JSON result the worker checks against `outputSchema` before upload. */
export function documentWorkflowResultFile(workflowClass: BackgroundWorkflowClass): string | null {
  switch (workflowClass) {
    case 'evaluation-judge':
      return JUDGE_RESULT_FILE;
    case 'skill-learning':
      return SKILL_LEARNING_RESULT_FILE;
    case 'observability-po-digest':
      return OBSERVABILITY_PO_DIGEST_RESULT_FILE;
    case 'product-request':
      return PRODUCT_REQUEST_RESULT_FILE;
    case 'prd':
    case 'adr':
    case 'design-doc':
    case 'validation':
    case 'test-cases':
    case 'walkthrough-smart-tagging':
    case 'playbook-step':
    case 'evaluation-promptfoo':
      return null;
    default: {
      const unhandled: never = workflowClass;
      throw new Error(`Unsupported document workflow: ${String(unhandled)}`);
    }
  }
}

export type AiRunV2DocumentScratchInput = Readonly<{
  path: string;
  content: string;
}>;

/**
 * Frozen App Service decisions consumed by the document worker.
 *
 * `effort: null` is an explicit decision to use the provider's model default;
 * absence is invalid because a worker may not invent that decision.
 */
export type AiRunV2DocumentSpecification = Readonly<{
  workloadLane: 'document';
  prompt: string;
  model: string;
  effort: EffortLevel | null;
  /** Resolved Cursor SDK model parameters frozen on App Service. */
  modelParams?: ReadonlyArray<CursorModelParam>;
  skillPath: string;
  skillContent: string;
  skillSha256: string;
  /** Markdown files that sit next to SKILL.md. The worker writes them beside the frozen skill. */
  skillCompanions?: ReadonlyArray<AiRunV2DocumentScratchInput>;
  workflowClass: BackgroundWorkflowClass;
  projectId: string;
  threadId: string;
  deadlineMs: number;
  scratchInputs: ReadonlyArray<AiRunV2DocumentScratchInput>;
  groundedSha?: string;
  repository?: string;
  provider?: SkillProvider;
  /** Required for `evaluation-judge`, `skill-learning`, `observability-po-digest` and `product-request`; refused for every other workflow. */
  outputSchema?: Record<string, unknown>;
  /** Required for `evaluation-judge` and refused for every other workflow. */
  evaluation?: WorkflowEvaluationRunIdentity;
  /** Required for Playbook steps; resolved on App Service and applied without worker defaults. */
  playbookAgentPolicy?: PlaybookAgentRunPolicy;
}>;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isDocumentWorkflowClass(
  value: unknown,
): value is BackgroundWorkflowClass {
  return (
    typeof value === 'string'
    && (AI_RUN_V2_DOCUMENT_WORKFLOW_CLASSES as readonly string[]).includes(value)
  );
}

export function documentWorkflowRequiresRepository(
  workflowClass: BackgroundWorkflowClass,
): boolean {
  switch (workflowClass) {
    case 'prd':
    case 'adr':
    case 'design-doc':
    case 'test-cases':
      return true;
    case 'validation':
    case 'walkthrough-smart-tagging':
    case 'playbook-step':
    case 'evaluation-judge':
    case 'evaluation-promptfoo':
    case 'skill-learning':
    case 'observability-po-digest':
    case 'product-request':
      return false;
    default: {
      const unhandled: never = workflowClass;
      throw new Error(`Unsupported document workflow: ${String(unhandled)}`);
    }
  }
}

function isPortableScratchPath(value: string): boolean {
  return (
    value.startsWith('.ai-pilot/')
    && !value.includes('\\')
    && !value.split('/').includes('..')
  );
}

export function isAllowedDocumentScratchInputPath(
  workflowClass: BackgroundWorkflowClass,
  value: string,
): boolean {
  if (!isPortableScratchPath(value)) return false;
  if (
    value === '.ai-pilot/kickoff-context.md'
    || value === '.ai-pilot/session.json'
  ) {
    return true;
  }

  switch (workflowClass) {
    case 'prd':
    case 'adr':
      return value === '.ai-pilot/kickoff-transcript.md';
    case 'test-cases':
      return (
        value === '.ai-pilot/test-plans.md'
        || value === '.ai-pilot/existing-test-cases.json'
        || value === '.ai-pilot/test-case-index.md'
        || /^\.ai-pilot\/output\/[^/]+\.prd\.md$/i.test(value)
        || /^\.ai-pilot\/output\/[^/]+\.backlog\.json$/i.test(value)
      );
    case 'evaluation-judge':
      return JUDGE_SCRATCH_PATHS.includes(value);
    case 'skill-learning':
      return SKILL_LEARNING_SCRATCH_PATH_LIST.includes(value);
    case 'observability-po-digest':
      return OBSERVABILITY_PO_DIGEST_SCRATCH_PATH_LIST.includes(value);
    case 'product-request':
      return PRODUCT_REQUEST_SCRATCH_PATH_LIST.includes(value);
    case 'design-doc':
    case 'validation':
    case 'walkthrough-smart-tagging':
    case 'playbook-step':
    case 'evaluation-promptfoo':
      return false;
    default: {
      const unhandled: never = workflowClass;
      throw new Error(`Unsupported document workflow: ${String(unhandled)}`);
    }
  }
}

export function hasRequiredScratchInputs(
  workflowClass: BackgroundWorkflowClass,
  inputs: ReadonlyArray<AiRunV2DocumentScratchInput>,
): boolean {
  const paths = inputs.map((input) => input.path);
  switch (workflowClass) {
    case 'prd':
    case 'adr':
      return paths.includes('.ai-pilot/kickoff-transcript.md');
    case 'design-doc':
    case 'validation':
    case 'walkthrough-smart-tagging':
    case 'playbook-step':
      return paths.includes('.ai-pilot/kickoff-context.md');
    case 'test-cases':
      return (
        paths.includes('.ai-pilot/kickoff-context.md')
        && paths.some((value) => /\.prd\.md$/i.test(value))
        && paths.some((value) => /\.backlog\.json$/i.test(value))
      );
    case 'evaluation-judge':
      return JUDGE_SCRATCH_PATHS.every((value) => paths.includes(value));
    case 'skill-learning':
      return SKILL_LEARNING_SCRATCH_PATH_LIST.every((value) => paths.includes(value));
    case 'observability-po-digest':
      return OBSERVABILITY_PO_DIGEST_SCRATCH_PATH_LIST.every((value) => paths.includes(value));
    case 'product-request':
      return (
        paths.includes('.ai-pilot/kickoff-context.md')
        && paths.includes(PRODUCT_REQUEST_SCRATCH_PATHS.outputSchema)
      );
    case 'evaluation-promptfoo':
      // Promptfoo has its own specification; the document guard never accepts it.
      return false;
    default: {
      const unhandled: never = workflowClass;
      throw new Error(`Unsupported document workflow: ${String(unhandled)}`);
    }
  }
}

function isSkillProvider(value: unknown): value is SkillProvider {
  return value === 'ado' || value === 'github';
}

const SKILL_COMPANION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.[A-Za-z0-9]{1,16}$/;

function isSkillCompanionList(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return false;
    const companion = raw as Record<string, unknown>;
    if (
      typeof companion.path !== 'string'
      || companion.path === 'SKILL.md'
      || !SKILL_COMPANION_NAME.test(companion.path)
      || seen.has(companion.path)
    ) {
      return false;
    }
    if (typeof companion.content !== 'string') return false;
    seen.add(companion.path);
  }
  return true;
}

export function isAiRunV2DocumentSpecification(
  value: unknown,
): value is AiRunV2DocumentSpecification {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.workloadLane !== 'document') return false;
  if (!isNonEmptyString(candidate.prompt)) return false;
  if (!isNonEmptyString(candidate.model)) return false;
  if (!Object.prototype.hasOwnProperty.call(candidate, 'effort')) return false;
  if (candidate.effort !== null && !isEffortLevel(candidate.effort)) return false;
  if (candidate.modelParams !== undefined && !isCursorModelParamList(candidate.modelParams)) {
    return false;
  }
  if (!isNonEmptyString(candidate.skillPath)) return false;
  if (!isNonEmptyString(candidate.skillContent)) return false;
  if (
    typeof candidate.skillSha256 !== 'string'
    || !/^[a-f0-9]{64}$/i.test(candidate.skillSha256)
  ) {
    return false;
  }
  if (
    candidate.skillCompanions !== undefined
    && !isSkillCompanionList(candidate.skillCompanions)
  ) {
    return false;
  }
  if (!isDocumentWorkflowClass(candidate.workflowClass)) return false;
  if (
    candidate.workflowClass === 'playbook-step'
    && !isPlaybookAgentRunPolicy(candidate.playbookAgentPolicy)
  ) {
    return false;
  }
  if (!isNonEmptyString(candidate.projectId)) return false;
  if (!isNonEmptyString(candidate.threadId)) return false;
  if (
    typeof candidate.deadlineMs !== 'number'
    || !Number.isSafeInteger(candidate.deadlineMs)
    || candidate.deadlineMs <= 0
  ) {
    return false;
  }
  if (!Array.isArray(candidate.scratchInputs)) return false;

  const scratchInputs: AiRunV2DocumentScratchInput[] = [];
  const seenPaths = new Set<string>();
  for (const raw of candidate.scratchInputs) {
    if (!raw || typeof raw !== 'object') return false;
    const input = raw as Record<string, unknown>;
    if (!isNonEmptyString(input.path) || typeof input.content !== 'string') {
      return false;
    }
    if (
      !isAllowedDocumentScratchInputPath(candidate.workflowClass, input.path)
      || seenPaths.has(input.path)
    ) {
      return false;
    }
    seenPaths.add(input.path);
    scratchInputs.push({ path: input.path, content: input.content });
  }
  if (!hasRequiredScratchInputs(candidate.workflowClass, scratchInputs)) {
    return false;
  }

  for (const hostPathField of [
    'workspaceRef',
    'checkoutRef',
    'mirrorRef',
  ] as const) {
    if (candidate[hostPathField] !== undefined) return false;
  }
  for (const field of ['groundedSha', 'repository'] as const) {
    if (candidate[field] !== undefined && !isNonEmptyString(candidate[field])) {
      return false;
    }
  }
  if (candidate.provider !== undefined && !isSkillProvider(candidate.provider)) {
    return false;
  }
  if (
    documentWorkflowRequiresRepository(candidate.workflowClass)
    && (
      !isNonEmptyString(candidate.groundedSha)
      || !isNonEmptyString(candidate.repository)
      || !isSkillProvider(candidate.provider)
    )
  ) {
    return false;
  }
  if (candidate.workflowClass === 'evaluation-judge') {
    if (!isJudgeOutputSchema(candidate.outputSchema)) return false;
    if (!isWorkflowEvaluationRunIdentity(candidate.evaluation)) return false;
    // The judge reads only its package, so it never opens a repository.
    for (const field of ['groundedSha', 'repository', 'provider'] as const) {
      if (candidate[field] !== undefined) return false;
    }
  } else if (
    candidate.workflowClass === 'skill-learning'
    || candidate.workflowClass === 'observability-po-digest'
    || candidate.workflowClass === 'product-request'
  ) {
    if (!isJudgeOutputSchema(candidate.outputSchema)) return false;
    if (candidate.evaluation !== undefined) return false;
    for (const field of ['groundedSha', 'repository', 'provider'] as const) {
      if (candidate[field] !== undefined) return false;
    }
  } else if (candidate.outputSchema !== undefined || candidate.evaluation !== undefined) {
    return false;
  }
  return true;
}
