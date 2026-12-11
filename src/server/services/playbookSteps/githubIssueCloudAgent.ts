import { randomUUID } from 'node:crypto';
import { MY_WORK_CLOUD_AGENT_FLAG } from '../../../shared/types/featureFlags';
import type { CloudAgentStepConfig } from '../../../shared/types/playbook';
import { devSessions } from '../../db/schema';
import { enqueue } from '../agentRunLifecycleService';
import { getGitHubIssueCloudTarget } from '../cloudAgentDeliverySettings';
import { CLOUD_AGENT_QUEUE_WAIT_MS } from '../cloudAgentQueue';
import { CloudAgentEligibilityError, pumpCloudAgentQueue } from '../cloudAgentService';
import { isFeatureEnabled } from '../featureFlagService';
import { parseApprovedDeliveryDocuments } from '../playbookDeliveryDocuments';
import { suspendStepRunWithQueuedAgent, type PlaybookStepExecutionContext } from './stepRuns';

export async function executeGitHubIssueCloudAgent(
  context: PlaybookStepExecutionContext,
  config: Extract<CloudAgentStepConfig, { source: 'github-issue' }>,
  expiresAt: string,
) {
  const { project, initiatorUserId: userId } = context;
  const issue = config.issueNumber;
  if (typeof issue !== 'number' || !Number.isSafeInteger(issue) || issue < 1) {
    throw new CloudAgentEligibilityError('The GitHub issue number must resolve to a positive integer.');
  }
  const documents = parseApprovedDeliveryDocuments(config.specification, config.implementationPlan);
  const enabled = await isFeatureEnabled(MY_WORK_CLOUD_AGENT_FLAG, { project, userId });
  const target = enabled ? await getGitHubIssueCloudTarget(project) : null;

  let publishQueued: (() => Promise<void>) | undefined;
  const outcome = await suspendStepRunWithQueuedAgent(
    { stepRunId: context.stepRunId, runId: context.runId, project, expiresAt },
    async (tx) => {
      if (!target) throw new CloudAgentEligibilityError('Cloud Development is not enabled for this project.');
      if (target.error) throw new CloudAgentEligibilityError(target.error);
      const { repository, targetBranch, requiredReviewers, development } = target;
      if (config.issueUrl && config.issueUrl.toLowerCase() !== `https://github.com/${repository}/issues/${issue}`.toLowerCase()) {
        throw new CloudAgentEligibilityError('The approved GitHub issue does not match the delivery repository and issue number. Start a new run for the intended issue.');
      }
      const sessionId = randomUUID();
      const runId = randomUUID();
      const title = `${repository}#${issue}`;
      const prompt = [
        `Implement GitHub issue ${title} in this repository. Follow the approved specification and plan below.`,
        config.prompt.trim(),
        ...(documents.length ? [
          'Before changing product code, write each approved Markdown document below to its exact repo-relative path. Copy the decoded markdown verbatim. Read those files as the source for implementation and verification.',
          'Commit all approved documents with the implementation and tests. Include absolute GitHub blob links to each of those files on the PR head branch or commit in the PR description. If implementation reveals a conflict with the approved documents, report it instead of silently changing them.',
          JSON.stringify({ files: documents }),
        ] : []),
        `Work on the Cursor agent branch based on ${targetBranch}. Commit the implementation and tests there.`,
        `Cursor opens the pull request into ${targetBranch}. Do not open a second PR, merge, or push to the base branch. Reference ${title} in the change summary.`,
        ...(requiredReviewers.length
          ? [`Review handoff: ${requiredReviewers.join(', ')}. These are project reviewer names; the GitHub App does not assign them. List them in the change summary for manual review.`]
          : []),
      ].join('\n\n');
      await tx.insert(devSessions).values({
        id: sessionId, project, authorId: userId, status: 'in_progress', currentRunId: runId,
      });
      await enqueue({
        runId,
        devSessionId: sessionId,
        threadId: sessionId,
        projectId: project,
        requestedByUserId: userId,
        lane: 'cloud-agent',
        workflowClass: 'implementation',
        executor: tx,
        afterCommit: (publish) => { publishQueued = publish; },
        timeoutAt: new Date(Date.now() + CLOUD_AGENT_QUEUE_WAIT_MS).toISOString(),
        snapshot: {
          workspaceRef: sessionId,
          threadId: sessionId,
          projectId: project,
          workflowClass: 'cloud-agent-implementation',
          provider: 'github',
          repository,
          model: config.model?.trim() || development.model,
          skillPath: development.skillPath,
          prompt,
          cloudAgent: {
            delivery: 'github-issue',
            cursorCredential: 'github-playbook-service',
            opensPullRequest: true,
            baseBranch: targetBranch,
            workItemTitle: title,
          },
        },
      });
      return { runId, sessionId };
    },
  );
  // The recurring pump also claims this job if this process stops just after commit.
  await publishQueued?.();
  if (outcome.kind === 'suspended') void pumpCloudAgentQueue();
  return outcome;
}
