import { z } from 'zod';

/** The intake and the GitHub connector validate the same proposal, before review and before filing. */
export const GITHUB_ISSUES_KIND = 'github-issues@1';
const issue = z.strictObject({
  title: z.string().trim().min(1).max(256).regex(/^[^\r\n]+$/),
  body: z.string().max(16_000).refine(value => Boolean(value.trim()), 'Body is required.'),
});
const proposal = issue.extend({ children: z.array(issue).max(5).optional() });
export type ProposedGitHubIssue = z.infer<typeof issue>;

export function parseGitHubIssueProposal(raw: string): ProposedGitHubIssue[] {
  if (Buffer.byteLength(raw, 'utf8') > 65_536) throw new Error('Issue proposal exceeds 64 KiB.');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('Issue proposal must be a JSON object.'); }
  const parsed = proposal.safeParse(value);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(`Invalid issue proposal at ${first.path.join('.') || 'root'}: ${first.message}`);
  }
  const { title, body, children = [] } = parsed.data;
  return [{ title, body }, ...children];
}
