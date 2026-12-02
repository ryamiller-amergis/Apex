/**
 * Completion payload for a cloud-agent step whose run finished.
 *
 * The live NOTIFY path and the reconciliation sweep must record the same output.
 */
import { eq } from 'drizzle-orm';
import { db } from '../../db/drizzle';
import { agentRuns } from '../../db/schema';
import { parseStepOutput } from './descriptorValidation';

export async function cloudAgentCompletionOutput(agentRunId: string): Promise<Record<string, unknown>> {
  const run = await db.query.agentRuns.findFirst({
    where: eq(agentRuns.id, agentRunId),
    columns: { cloudPrUrl: true },
  });
  return parseStepOutput('cloud-agent', {
    runId: agentRunId,
    status: 'completed',
    pullRequestUrl: run?.cloudPrUrl ?? null,
  });
}
