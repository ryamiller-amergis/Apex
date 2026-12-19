/**
 * Request a Product (V1) — private file storage (INT-03).
 *
 * Files live under resolveDataRoot()/product-requests/{requestId}/. That root is the same
 * durable path the work-item attachments use. Downloads must pass the request access check
 * in the route layer before readRequestFile is called.
 */
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { resolveDataRoot } from '../../utils/dataDir';
import { checkFileSet, contentTypeFor, sanitizeFileName, type AttachmentKind, type RejectedFile } from './fileRules';

const ROOT_SEGMENT = 'product-requests';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface StoredRequestFile {
  fileName: string;
  storagePath: string;
  byteSize: number;
  contentType: string;
  kind: AttachmentKind;
}

/** Resolves a storage path under the product-requests folder. Rejects anything outside it. */
function resolveStoredPath(storagePath: string): string {
  const root = path.resolve(resolveDataRoot(), ROOT_SEGMENT);
  const absolute = path.resolve(resolveDataRoot(), storagePath);
  if (!absolute.startsWith(`${root}${path.sep}`)) throw new Error('invalid-storage-path');
  return absolute;
}

/**
 * Checks the batch and writes only the accepted files. Rejected files are never written.
 * `stored` counts files already kept for this request.
 */
export function storeAcceptedFiles(input: {
  requestId: string;
  files: ReadonlyArray<{ fileName: string; bytes: Buffer }>;
  stored: { count: number; bytes: number };
}): { stored: StoredRequestFile[]; rejected: RejectedFile[] } {
  if (!UUID.test(input.requestId)) throw new Error('invalid-request-id');

  const checked = checkFileSet(input.files, input.stored);
  const stored = checked.accepted.map((file): StoredRequestFile => {
    const safeName = sanitizeFileName(file.fileName);
    const storagePath = `${ROOT_SEGMENT}/${input.requestId}/${randomUUID()}-${safeName}`;
    const absolute = resolveStoredPath(storagePath);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, file.bytes, { flag: 'wx' });
    return {
      fileName: safeName,
      storagePath,
      byteSize: file.bytes.length,
      contentType: contentTypeFor(file.fileName),
      kind: file.kind,
    };
  });

  return { stored, rejected: checked.rejected };
}

/** Reads a stored file. Callers must run the request access check first. */
export function readRequestFile(storagePath: string): Buffer {
  return fs.readFileSync(resolveStoredPath(storagePath));
}

/** Deletes a stored file. A missing file is not an error. */
export function removeRequestFile(storagePath: string): void {
  fs.rmSync(resolveStoredPath(storagePath), { force: true });
}
