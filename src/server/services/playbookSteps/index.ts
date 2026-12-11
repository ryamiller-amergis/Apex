/**
 * Step-type dispatch.
 *
 * Two tables live in this directory and it is worth being clear that they are not duplicates.
 * `registry.ts` declares what a step type *is* — whether it suspends, how long it waits, which
 * Skills it may run — and that description is shared with anything that needs to reason about step
 * types. This maps a step type to the function that *runs* it, which is server-only and has no
 * business in a descriptor.
 *
 * They are checked against each other by a test rather than by convention: a descriptor with no
 * adapter is a step type that fails the moment a run reaches it, and a run reaching a step is the
 * worst place to discover a wiring mistake.
 */
import { executeApprovalGateStep } from './approvalGateAdapter';
import { executeCursorAgentStep } from './cursorAgentAdapter';
import { executeNotifyStep } from './notifyAdapter';
import { executeIngestArtifactStep } from './ingestArtifactAdapter';
import { executeBranchStep } from './branchAdapter';
import { executeInterviewStep } from './interviewAdapter';
import { executeApexActionStep } from './apexActionAdapter';
import { executeCloudAgentStep } from './cloudAgentAdapter';
import { executeJoinStep } from './joinAdapter';
import { executeForeachStep, executeUntilStep } from './loopAdapters';
import { executeBuildStep } from './buildAdapter';
import { executeConnectorStep } from './connectorAdapter';
import { executeIngestDocumentsStep } from './ingestDocumentsAdapter';
import { executeDeterministicVerifyStep } from './deterministicVerifyAdapter';
import { executeExportTemplateStep } from './exportTemplateAdapter';
import { getUserPermissions } from '../rbacService';
import { isSuperAdminUserId } from '../../utils/superAdminUser';
import { parseStepInput } from './descriptorValidation';
import { getStepTypeDescriptor, requiredPermissionsForStep } from './registry';
import { configHasBindings } from '../playbookBindingResolver';
import { resolveRunStepConfig } from '../playbookStepBindings';
import {
  recordStepInput,
  type PlaybookStepAdapter,
  type PlaybookStepExecutionContext,
  type PlaybookStepOutcome,
} from './stepRuns';

const ADAPTERS: Readonly<Record<string, PlaybookStepAdapter>> = {
  'cursor-agent': executeCursorAgentStep,
  'approval-gate': executeApprovalGateStep,
  notify: executeNotifyStep,
  connector: executeConnectorStep,
  'ingest-artifact': executeIngestArtifactStep,
  branch: executeBranchStep,
  interview: executeInterviewStep,
  'apex-action': executeApexActionStep,
  'cloud-agent': executeCloudAgentStep,
  join: executeJoinStep,
  foreach: executeForeachStep,
  until: executeUntilStep,
  build: executeBuildStep,
  'ingest-documents': executeIngestDocumentsStep,
  'deterministic-verify': executeDeterministicVerifyStep,
  'export-template': executeExportTemplateStep,
};

/** The step types that can actually be executed. Compared against the registry by a test. */
export function adapterStepTypes(): readonly string[] {
  return Object.keys(ADAPTERS);
}

/**
 * Raised when the initiator has lost the access a step was about to act with.
 *
 * Carries the step it stopped, because by the time anyone reads this the run has been failing for
 * a while and "permission denied" without a location is not something you can act on.
 */
export class PlaybookPermissionRevokedError extends Error {
  constructor(stepId: string, project: string, missingPermissions: readonly string[]) {
    super(
      `Step "${stepId}" was not executed because the person who started this run is missing ` +
        `${missingPermissions.join(', ')} on ${project}.`
    );
    this.name = 'PlaybookPermissionRevokedError';
  }
}

export class PlaybookRunTerminatedError extends Error {
  constructor() {
    super('Playbook run ended because a stale ingestion produced no further work.');
    this.name = 'PlaybookRunTerminatedError';
  }
}

/**
 * TBI-033 — re-checks the initiator's descriptor permissions immediately before every step runs.
 *
 * BR-003 makes every step execute as the initiator, and a suspended run can sit for days. The
 * access checked when the run started is therefore not evidence of anything by the time a parked
 * step wakes: somebody may have left the project, or the team, in between.
 *
 * The registry is authoritative. `read` steps are included: classification describes effects,
 * while `requiredPermissions` describes who may execute the step.
 */
async function assertInitiatorStillPermitted(
  context: PlaybookStepExecutionContext,
  requiredPermissions: readonly string[]
): Promise<void> {
  if (await isSuperAdminUserId(context.initiatorUserId)) return;
  const permissions = await getUserPermissions(context.initiatorUserId, context.project);
  const missingPermissions = requiredPermissions.filter(
    (permission) => !permissions.has(permission)
  );
  if (missingPermissions.length > 0) {
    throw new PlaybookPermissionRevokedError(
      context.stepId,
      context.project,
      missingPermissions
    );
  }
}

/**
 * Runs one step.
 *
 * Looks the descriptor up first so an unregistered step type is refused by the registry's error,
 * naming what does exist, rather than by an undefined function call.
 */
export async function executeStep(
  context: PlaybookStepExecutionContext
): Promise<PlaybookStepOutcome> {
  getStepTypeDescriptor(context.stepType);

  const adapter = ADAPTERS[context.stepType];
  if (!adapter) {
    throw new Error(
      `Step type "${context.stepType}" is registered but has no adapter. ` +
        'A descriptor without an implementation cannot execute.'
    );
  }

  // Invalid stored config must cost nothing, including no permission query.
  const boundConfig = await resolveRunStepConfig(context.runId, context.config);
  if (configHasBindings(context.config)) {
    await recordStepInput({ stepRunId: context.stepRunId, inputInline: boundConfig });
  }
  const parsedConfig = parseStepInput(context.stepType, boundConfig);

  // Every descriptor is enforced, including `read`. Fetch once at the last boundary before
  // dispatch so a permission revoked while the run was parked cannot reach an adapter.
  await assertInitiatorStillPermitted(
    context,
    requiredPermissionsForStep(context.stepType, parsedConfig),
  );

  return adapter({ ...context, config: parsedConfig });
}

export * from './registry';
export * from './descriptorValidation';
export * from './stepRuns';
