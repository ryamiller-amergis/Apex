import { z } from 'zod';

export const DELIVERY_DOCUMENTS_KIND = 'delivery-documents@1';

const markdownPath = z.string().max(240).regex(
  /^(?:[A-Za-z0-9][A-Za-z0-9_.-]*\/)*[A-Za-z0-9][A-Za-z0-9_.-]*\.md$/,
  'Use a repo-relative Markdown file path.',
);

const packageSchema = z.object({
  files: z.array(z.object({
    path: markdownPath,
    markdown: z.string().min(1).max(24_000).refine((text) => text.trim().length > 0),
  }).strict()).min(1).max(3),
}).strict().refine(({ files }) => files.reduce((total, { markdown }) => total + markdown.length, 0) <= 24_000,
  'Keep each document package within 24,000 characters.');

export type PlaybookDeliveryDocument = z.infer<typeof packageSchema>['files'][number];

export function parseDeliveryDocuments(text: string): PlaybookDeliveryDocument[] {
  const { files } = packageSchema.parse(JSON.parse(text));
  assertDistinctDeliveryPaths(files);
  return files;
}

export function parseApprovedDeliveryDocuments(
  specification: string | undefined, implementationPlan: string | undefined,
): PlaybookDeliveryDocument[] {
  if (specification === undefined && implementationPlan === undefined) return [];
  if (!specification || !implementationPlan) throw new Error('Provide both approved document packages.');
  const files = [...parseDeliveryDocuments(specification), ...parseDeliveryDocuments(implementationPlan)];
  assertDistinctDeliveryPaths(files);
  return files;
}

function assertDistinctDeliveryPaths(files: readonly PlaybookDeliveryDocument[]): void {
  if (new Set(files.map(({ path }) => path.toLowerCase())).size !== files.length) {
    throw new Error('Approved documents must have distinct file paths.');
  }
}

/** Git and editors can change line endings or add the final newline without changing Markdown. */
export function normalizeDeliveryMarkdown(markdown: string): string {
  return markdown.replace(/\r\n/g, '\n').replace(/\n+$/, '');
}
