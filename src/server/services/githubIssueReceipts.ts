import { and, eq } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { playbookStepRuns as steps } from '../db/schema';
import { issueSetOwnerWhere } from './playbookSteps/issueSetExecution';

export type IssueReceipts = NonNullable<typeof steps.$inferSelect.githubIssueReceipts>;

/** The reservation commits first. A separate transaction holds this step's row during its
 * bounded POST, so a stopped publisher returning late cannot send after a human has adopted
 * the issue. If the connection dies after GitHub accepted it, the reservation still exists. */
export async function changeIssueReceipts<T>(
  id: string, fingerprint: string, change: (items: IssueReceipts['items']) => T | Promise<T>,
) {
  const owner = issueSetOwnerWhere(id);
  if (!owner) throw new Error('Issue publication requires a claimed Playbook step.');
  return db.transaction(async tx => {
    const [row] = await tx.select({ receipts: steps.githubIssueReceipts }).from(steps)
      .where(and(eq(steps.id, id), eq(steps.status, 'running'), owner))
      .for('update');
    if (!row) throw new Error('This attempt no longer owns the running issue publication.');
    const ledger: IssueReceipts = row.receipts ?? { fingerprint, items: {} };
    if (ledger.fingerprint !== fingerprint) {
      throw new Error('The approved proposal or default repository changed after this step started publishing.');
    }
    const result = await change(ledger.items);
    await tx.update(steps).set({ githubIssueReceipts: ledger }).where(eq(steps.id, id));
    return result;
  });
}
