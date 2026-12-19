import type { FileContextLabel } from '../../../shared/types/productRequestEvaluation';
import { attachmentSetKey, buildFileContext, extractStoredFileText, type EvaluationAttachment } from './evaluationAdapter';
import { readRequestFile } from './fileStorage';

// The review page polls during evaluations. Cache readiness labels, not file text.
// This cache is for display only. Each approved run reads the files again.
const reviews = new Map<string, { expires: number; labels: Promise<FileContextLabel[]> }>();

export function reviewFiles(attachments: readonly EvaluationAttachment[], aiAllowed: boolean): Promise<FileContextLabel[]> {
  if (!attachments.length) return Promise.resolve([]);
  const key = `${aiAllowed}:${attachmentSetKey(attachments)}`;
  const existing = reviews.get(key);
  if (existing && existing.expires > Date.now()) return existing.labels;
  if (reviews.size >= 128) reviews.delete(reviews.keys().next().value!);
  const labels = buildFileContext({
    attachments,
    aiAllowed,
    // Local inspection only. Nothing goes to Bedrock until the admin approves.
    allowFileText: true,
    extract: (file) => extractStoredFileText(file, readRequestFile),
  }).then((files) => files.labels);
  reviews.set(key, { expires: Date.now() + 60_000, labels });
  return labels;
}
