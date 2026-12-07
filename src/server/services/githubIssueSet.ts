import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { changeIssueReceipts } from './githubIssueReceipts';
import type { ProposedGitHubIssue } from './githubIssueProposal';

export class RetryableIssueSetError extends Error {}

const positiveNumber = z.number().int().positive();
export const gitHubIssueSetOutput = z.object({
  issueNumber: positiveNumber, issueUrl: z.url(), issueLinks: z.string().min(1),
});
type IssueSetGitHub = {
  create(item: ProposedGitHubIssue): Promise<unknown>;
  recover(marker: string, since: string): Promise<unknown>;
  definitelyRejected(error: unknown): boolean;
};

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export async function publishGitHubIssueSet(
  stepRunId: string,
  repository: string,
  items: ProposedGitHubIssue[],
  github: IssueSetGitHub,
) {
  const fingerprint = hash(JSON.stringify([repository.toLowerCase(), items]));
  const links: string[] = [];
  let primary = 0;
  const url = (number: number) => `https://github.com/${repository}/issues/${number}`;
  try {
    for (const [index, item] of items.entries()) {
      const { fresh, receipt } = await changeIssueReceipts(stepRunId, fingerprint, receipts => {
        const existing = receipts[index];
        if (existing) return { fresh: false, receipt: existing };
        // GitHub filters since by last update. A one-hour margin includes a newly created issue
        // despite clock skew; keep the original lower bound across every recovery attempt.
        const since = new Date(Date.now() - 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
        const claim = { marker: randomUUID(), since, number: undefined };
        receipts[index] = claim;
        return { fresh: true, receipt: claim };
      });
      let number = receipt.number;
      if (!number) {
        const marker = `<!-- apex-issue-set:${receipt.marker} -->`;
        if (fresh) {
          const tracking = index ? `\n\nTracking issue: ${url(primary)}` : '';
          const sent = await changeIssueReceipts(stepRunId, fingerprint, async receipts => {
            const current = receipts[index];
            if (current?.marker !== receipt.marker) throw new Error('The publication receipt changed.');
            if (current.number) return { number: current.number };
            try {
              current.number = positiveNumber.parse(await github.create({
                title: item.title, body: `${item.body}${tracking}\n\n${marker}`,
              }));
              return { number: current.number };
            } catch (error) {
              // A validation/permission rejection created nothing. A timeout or 5xx might have.
              if (!github.definitelyRejected(error)) throw error;
              delete receipts[index];
              return { error };
            }
          });
          if ('error' in sent) throw sent.error;
          number = sent.number;
        } else {
          const found = await github.recover(marker, receipt.since);
          if (found === null) {
            throw new Error('GitHub has not confirmed the earlier issue create. Retry this step to check again. ' +
              `Check ${repository} for "${item.title}", including closed issues. If the approved issue exists, ` +
              `put ${marker} on its own line in the body and retry this step. If you confirm no issue was created, ` +
              `create the approved issue with that marker, then retry. Apex will not send this POST again.`);
          }
          const confirmed = positiveNumber.parse(found);
          number = confirmed;
          await changeIssueReceipts(stepRunId, fingerprint, receipts => {
            if (receipts[index]?.marker !== receipt.marker || (receipts[index].number && receipts[index].number !== confirmed)) {
              throw new Error('The issue publication receipt changed; check the GitHub issue before retrying.');
            }
            receipts[index].number = confirmed;
          });
        }
      }
      if (index === 0) primary = number;
      links.push(`${index === 0 ? 'Primary' : 'Related'} #${number}: ${item.title} — ${url(number)}`);
    }
  } catch (error) {
    throw new RetryableIssueSetError(error instanceof Error ? error.message : String(error));
  }
  return { issueNumber: primary, issueUrl: url(primary), issueLinks: links.join('\n') };
}
