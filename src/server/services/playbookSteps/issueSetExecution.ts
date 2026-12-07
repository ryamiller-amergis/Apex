import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../db/drizzle';
import { playbookStepRuns as steps } from '../../db/schema';

const connector = 'connector';
const issueSet = { integration: 'github', operation: 'create-issue-set' };
export function isIssueSet(stepType: string, config?: Record<string, unknown> | null) {
  return stepType === connector && config?.integration === issueSet.integration && config.operation === issueSet.operation;
}

export function issueSetRowPredicate() {
  return and(eq(steps.stepType, connector), sql`${steps.inputInline} @> ${JSON.stringify(issueSet)}::jsonb`);
}

// Only this connector uses resume_token for a publishing attempt. Retry clears it, not the receipts.
const attempt = new AsyncLocalStorage<{ id: string; token: string }>();
const renewal = sql`now() + interval '2 minutes'`;

/** A worker returning after its lease was taken cannot publish a child or change the winner's status. */
export function issueSetOwnerWhere(id: string) {
  const owner = attempt.getStore();
  return owner?.id === id ? eq(steps.resumeToken, owner.token) : undefined;
}

export async function executeIssueSetOnce<T>(
  id: string, execute: (completed: boolean, stillOwns: () => Promise<boolean>) => Promise<T>,
): Promise<T | null> {
  const token = randomUUID();
  const [claimed] = await db.update(steps).set({ resumeToken: token, expiresAt: renewal })
    .where(and(eq(steps.id, id), inArray(steps.status, ['running', 'completed']),
      or(isNull(steps.resumeToken), sql`${steps.expiresAt} <= now()`)))
    .returning({ status: steps.status });
  if (!claimed) return null;
  const owned = and(eq(steps.id, id), eq(steps.resumeToken, token), inArray(steps.status, ['running', 'completed']));
  const heartbeat = setInterval(() => {
    void db.update(steps).set({ expiresAt: renewal })
      .where(owned)
      .catch(error => console.warn('[playbook] Could not renew issue publication:', error));
  }, 30_000);
  heartbeat.unref();
  try {
    // Keep ownership through the engine resume, not just the POST: a second worker observing
    // the completed step must not also start its successor.
    const stillOwns = async () => !!(await db.select({ id: steps.id }).from(steps).where(
      and(eq(steps.id, id), eq(steps.resumeToken, token), inArray(steps.status, ['running', 'completed', 'failed', 'failed_retryable'])),
    ))[0];
    return await attempt.run({ id, token }, () => execute(claimed.status === 'completed', stillOwns));
  } finally {
    clearInterval(heartbeat);
  }
}
