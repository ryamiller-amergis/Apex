/**
 * The `cursor-agent` step type (the Agent task).
 *
 * This file is the autonomous mode. When the pinned Skill declares `skill-type: interactive`,
 * `executeCursorAgentStep` hands the step to `agentTaskChat.ts` instead, which chats with an
 * assignee and resumes on approval. Everything below describes the autonomous mode.
 *
 * Its one hard rule is negative: it must never await the agent run's completion. A process-resident
 * waiter is precisely what the engine was adopted to eliminate, so the adapter enqueues, records the
 * correlation, parks the step, and returns — all in the same tick. What resumes the step is a
 * terminal agent-run event, or failing that the reconciliation sweep, neither of which needs this
 * process to still be alive. TBI-017's definition of done asks for a test that kills the process
 * right after enqueue and finds the step still suspended; that test is only meaningful because
 * nothing here is holding it open.
 *
 * Ordering matters on the failure path. The correlation row is written from the id `enqueue`
 * returns, never optimistically before the call, so a rejected enqueue cannot leave
 * `playbook_step_runs.agent_run_id` pointing at an agent run that does not exist.
 *
 * Thread-per-step rather than thread-per-run: `chat_threads.active_run_id` holds one run, so two
 * concurrent agent steps in one Playbook sharing a thread would collide.
 */
import { randomUUID } from 'node:crypto';
import { createThread, getThread, prepareBackgroundWorkflowTurn } from '../chatAgentService';
import { enqueue } from '../agentRunLifecycleService';
import { routeBackgroundWorkflow } from '../backgroundWorkflowRouter';
import { isFeatureEnabled } from '../featureFlagService';
import { getSkillConfig } from '../projectSettingsService';
import { getDefaultModel } from '../appSettingsService';
import {
  PlaybookMcpCapabilityError,
  resolvePlaybookMcpCapability,
} from '../playbookMcpCapabilityService';
import {
  loadPlaybookSkillCompanions,
  loadPlaybookSkillContent,
  PlaybookExecutionCapabilityError,
  playbookSkillPath,
  resolvePlaybookAgentRunPolicy,
} from '../playbookExecutionCapabilityService';
import {
  loadStoredProjectSkill,
  projectSkillVersionIdFromPath,
} from '../playbookProjectSkillService';
import { agentTaskModeOfSkill, assertAgentTaskConfigForMode, assertAgentTaskHandoffTarget } from '../playbookAgentTaskMode';
import { iterationIndex } from '../playbookLoopCursor';
import { startAgentTaskChat } from './agentTaskChat';
import { parseStepInput } from './descriptorValidation';
import { promptWithOutcomes } from './agentOutcome';
import { assertSkillAllowed, resolveDeadlineMs } from './registry';
import {
  deadlineFromNow,
  failStepRun,
  failStepRunForHuman,
  suspendStepRun,
  PlaybookStepExecutionContext,
  PlaybookStepOutcome,
} from './stepRuns';
import { workItemPromptSection } from './workItemContext';
import type { CursorAgentStepConfig } from '../../../shared/types/playbook';
import type { ExecutionSnapshot } from '../../../shared/types/agentRunLifecycle';
import type { PlaybookAgentRunPolicy } from '../../../shared/types/playbookExecutionCapability';

/**
 * How much longer the step waits than the agent run it is watching.
 *
 * The agent run and the step deadline cannot be the same instant. If they were, the reconciliation
 * sweep could expire a step in the same moment its agent run went terminal, and which of the two
 * won would decide whether the run reads as "expired" or "failed" — for the same event. Giving the
 * step a few minutes more means the terminal event always has room to land first, and the sweep
 * only ever fires when nothing arrived at all.
 */
const STEP_TYPE = 'cursor-agent';
const TERMINAL_EVENT_GRACE_MS = 5 * 60 * 1000;
const V2_TRANSPORT_FLAG = 'ai-runs-v2-transport';

async function isV2TransportEnabled(userId: string, project: string): Promise<boolean> {
  try {
    return await isFeatureEnabled(V2_TRANSPORT_FLAG, { userId, project, caller: 'playbook-step' });
  } catch {
    // An unreadable flag keeps the V1 path, as the background router does.
    return false;
  }
}

/**
 * Admits the step's agent run on the V2 document lane and returns its run id, or null when the
 * router did not reach a worker. The router's in-process fallback is a no-op here: running the
 * agent on App Service would hide a V2 failure, so the caller fails the step as retryable instead.
 */
/**
 * The V2 specification must carry the same Skill bytes the policy was hashed from.
 * `prepareBackgroundWorkflowTurn` loads a catalog copy, and that copy can differ from the
 * App Service file the policy already pinned. The worker then refuses the run.
 */
function bindPolicySkill<T extends { prompt: string; skillContent?: string }>(
  prepared: T,
  skillContent: string,
  policy: PlaybookAgentRunPolicy,
  skillCompanions: Array<{ path: string; content: string }>,
): T & {
  skillPath: string;
  skillContent: string;
  skillSha256: string;
  skillCompanions?: Array<{ path: string; content: string }>;
} {
  const catalogSkill = prepared.skillContent;
  const prompt = catalogSkill
    && catalogSkill !== skillContent
    && prepared.prompt.includes(catalogSkill)
    ? prepared.prompt.replace(catalogSkill, skillContent)
    : prepared.prompt;
  return {
    ...prepared,
    prompt,
    skillPath: policy.skill.path,
    skillContent,
    skillSha256: policy.skill.sha256,
    ...(skillCompanions.length ? { skillCompanions } : {}),
  };
}

async function routeStepThroughV2(input: {
  userId: string;
  project: string;
  threadId: string;
  prompt: string;
  model: string;
  skillContent: string;
  skillCompanions: Array<{ path: string; content: string }>;
  policy: PlaybookAgentRunPolicy;
}): Promise<string | null> {
  const decision = await routeBackgroundWorkflow({
    userId: input.userId,
    workflowClass: 'playbook-step',
    destinationRun: { runType: 'chat', runId: input.threadId, project: input.project },
    // The validation thread is reused across Playbook runs and retries; the terminal-event
    // listener correlates on this id, so each step needs its own.
    agentRunId: randomUUID(),
    threadId: input.threadId,
    playbookAgentPolicy: input.policy,
    prepareWorker: async () => bindPolicySkill(
      {
        ...(await prepareBackgroundWorkflowTurn(input.threadId, input.prompt)),
        model: input.model,
      },
      input.skillContent,
      input.policy,
      input.skillCompanions,
    ),
    runInProcess: () => undefined,
    reportRecoverablePreparationFailure: () => undefined,
  });
  return decision.route === 'worker' ? decision.runId : null;
}

/** A failed read still runs the step: the agent is told the item could not be read. */
async function withWorkItemSection(
  prompt: string,
  context: PlaybookStepExecutionContext,
): Promise<string> {
  try {
    const section = await workItemPromptSection(context);
    return section ? `${prompt}\n\n${section}` : prompt;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`[playbook] cursor-agent step ${context.stepId} could not read its work item: ${reason}`);
    return `${prompt}\n\n## Azure DevOps work item\n\nApex could not read the work item for this run: ${reason}`;
  }
}

export async function executeCursorAgentStep(
  context: PlaybookStepExecutionContext
): Promise<PlaybookStepOutcome> {
  const config = parseStepInput<CursorAgentStepConfig>(STEP_TYPE, context.config);

  /*
   * Before anything exists to clean up. Validating after the thread and agent run were created
   * would mean a refusal that has already cost a run, and TBI-017 is explicit that the check comes
   * first. See the registry for what this does and does not guarantee.
   */
  if (config.skillPath) assertSkillAllowed(STEP_TYPE, config.skillPath);
  const skillPath = playbookSkillPath(config.skillPath);
  const stepPrompt = promptWithOutcomes(config.prompt, config.outcomes);
  const mcpCapability = resolvePlaybookMcpCapability(config.mcpProfile);
  // Undefined is tolerated only for immutable versions published before FEAT-014. New publication
  // requires a profile; any explicitly named non-read profile is also refused again at execution.
  if (config.mcpProfile !== undefined && mcpCapability.mode !== 'read') {
    throw new PlaybookMcpCapabilityError(context.stepId, config.mcpProfile, mcpCapability.mode);
  }

  const skillConfig = await getSkillConfig(context.project);
  const versionId = projectSkillVersionIdFromPath(skillPath);
  const stored = versionId ? await loadStoredProjectSkill(versionId) : null;
  const skillContent = stored?.content ?? await loadPlaybookSkillContent(skillPath);
  const skillCompanions = stored
    ? stored.companions.map((companion) => ({ path: companion.path, content: companion.content }))
    : await loadPlaybookSkillCompanions(skillPath);
  const resolvedPolicy = resolvePlaybookAgentRunPolicy({
    nodeId: context.stepId,
    skillPath,
    skillContent,
    mcpProfile: config.mcpProfile,
    readOnlyHandoff: Boolean(config.handoffToGate),
    repository: skillConfig?.skillRepo ?? context.project,
    provider: skillConfig?.skillProvider,
    enforce: true,
    ...(stored && versionId
      ? { bundle: { skillVersionId: versionId, companions: stored.companions } }
      : {}),
  });
  const graphNodeId = config.handoffToGate ? iterationIndex(context.stepId).baseId : context.stepId;
  const frozenPolicy = context.graph?.nodes.find(
    (node) => node.id === graphNodeId
  )?.agentPolicy;
  if (
    frozenPolicy
    && (
      frozenPolicy.skill.path !== resolvedPolicy.skill.path
      || frozenPolicy.skill.sha256 !== resolvedPolicy.skill.sha256
      || (
        (frozenPolicy.bundleSha256 ?? resolvedPolicy.bundleSha256) !== undefined
        && frozenPolicy.bundleSha256 !== resolvedPolicy.bundleSha256
      )
    )
  ) {
    throw new PlaybookExecutionCapabilityError(
      `The published capability policy for step "${context.stepId}" no longer matches its Skill.`
    );
  }
  const policy = frozenPolicy
    ? { ...frozenPolicy, enforcement: 'enforce' as const }
    : resolvedPolicy;

  // The Skill decides how an Agent task runs. An interactive Skill opens a chat with the assignee
  // and waits for approval; any other Skill, or none, runs the agent on its own below. Each chat
  // turn adds the outcome instruction itself, so the opening context carries the bare prompt.
  const mode = agentTaskModeOfSkill(skillContent);
  if (config.handoffToGate) {
    assertAgentTaskConfigForMode(context.stepId, context.config, mode);
    assertAgentTaskHandoffTarget(context.graph, graphNodeId, config.handoffToGate);
  }
  if (mode === 'interactive') {
    return startAgentTaskChat({
      context,
      config,
      skillContent,
      skillConfig,
      prompt: await withWorkItemSection(config.prompt, context),
    });
  }

  const prompt = await withWorkItemSection(stepPrompt, context);

  const deadlineMs = resolveDeadlineMs(STEP_TYPE, config.deadlineMs);
  const agentTimeoutAt = deadlineFromNow(
    Math.max(1, deadlineMs - Math.min(TERMINAL_EVENT_GRACE_MS, deadlineMs / 2))
  );
  const stepExpiresAt = deadlineFromNow(deadlineMs);

  // The SDK rejects a blank model id outright, so a step in a project with no configured default
  // cannot fall through to the empty string. This is the resolution the interactive lane already
  // applies, which is why the gap only ever showed up on the Playbook path.
  const model =
    config.model?.trim() || skillConfig?.defaultModel?.trim() || (await getDefaultModel());

  const existingThread = config.threadId ? await getThread(config.threadId) : null;
  if (config.threadId && !existingThread) {
    throw new Error(`Validation thread "${config.threadId}" was not found.`);
  }

  const thread = existingThread ?? await createThread(
    // Every step executes as the run's initiator, never a service principal and never the approver
    // of some earlier gate (BR-003).
    context.initiatorUserId,
    {
      project: context.project,
      repo: skillConfig?.skillRepo ?? context.project,
      branch: skillConfig?.skillBranch ?? 'main',
      skillProvider: skillConfig?.skillProvider,
      skillPath: config.skillPath,
      freeformContext: prompt,
      model,
      playbookMcpProfile: config.mcpProfile,
    },
    // The adapter owns the enqueue, so the thread must not start a turn of its own.
    { skipAutoKickoff: true }
  );

  const snapshot: ExecutionSnapshot = {
    prompt,
    model,
    workspaceRef: thread.workspaceDir,
    workflowClass: 'playbook-step',
    skillPath,
    skillContent,
    skillSha256: policy.skill.sha256,
    projectId: context.project,
    threadId: thread.id,
    playbookAgentPolicy: policy,
  };

  if (await isV2TransportEnabled(context.initiatorUserId, context.project)) {
    let v2RunId: string | null;
    try {
      v2RunId = await routeStepThroughV2({
        userId: context.initiatorUserId,
        project: context.project,
        threadId: thread.id,
        prompt,
        model,
        skillContent,
        skillCompanions,
        policy,
      });
    } catch (error) {
      await failStepRun({
        stepRunId: context.stepRunId,
        reason: error instanceof Error ? error.message : 'Failed to admit the V2 agent run',
      });
      throw error;
    }
    if (!v2RunId) {
      // Same end state as an agent run that failed: parked, retryable by a person.
      await failStepRunForHuman({
        stepRunId: context.stepRunId,
        reason: 'The V2 runtime could not prepare this agent run.',
      });
      return { kind: 'suspended', expiresAt: stepExpiresAt };
    }
    await suspendStepRun({
      stepRunId: context.stepRunId,
      expiresAt: stepExpiresAt,
      agentRunId: v2RunId,
    });
    return { kind: 'suspended', expiresAt: stepExpiresAt, agentRunId: v2RunId };
  }

  let agentRunId: string;
  try {
    // The admission-governed path every background agent run already takes. At the in-flight cap
    // this returns a queued run rather than failing, which is PBI-001's second criterion — the step
    // waits for capacity exactly like anything else, because it is not a special case.
    ({ runId: agentRunId } = await enqueue({
      threadId: thread.id,
      projectId: context.project,
      snapshot,
      timeoutAt: agentTimeoutAt,
      lane: 'background',
    }));
  } catch (error) {
    // Nothing to correlate to, so nothing is written. The step fails through the ordinary path.
    await failStepRun({
      stepRunId: context.stepRunId,
      reason: error instanceof Error ? error.message : 'Failed to enqueue the agent run',
    });
    throw error;
  }

  await suspendStepRun({
    stepRunId: context.stepRunId,
    expiresAt: stepExpiresAt,
    agentRunId,
  });

  // Returns here. The agent run is somebody else's problem until its terminal event arrives, which
  // is the entire point of this adapter.
  return { kind: 'suspended', expiresAt: stepExpiresAt, agentRunId };
}
