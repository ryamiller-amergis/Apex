/**
 * Request a Product (V1) — attachment rules (INT-03).
 * Pure functions. Storage lives in fileStorage.ts.
 * Type is checked by extension and by the file's leading bytes, so a renamed file is rejected.
 */
import path from 'path';

export const MAX_FILES = 10;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

export type AttachmentKind = 'extract' | 'review-only';

export type RejectionReason =
  | 'unsupported-type'
  | 'empty'
  | 'too-large'
  | 'content-mismatch'
  | 'too-many-files'
  | 'total-too-large';

export type FileCheck = { ok: true; kind: AttachmentKind } | { ok: false; reason: RejectionReason };

interface TypeRule {
  kind: AttachmentKind;
  contentType: string;
  matches: (bytes: Buffer) => boolean;
}

const startsWith = (bytes: Buffer, signature: number[]): boolean =>
  bytes.length >= signature.length && signature.every((value, i) => bytes[i] === value);

const isZip = (bytes: Buffer): boolean => startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
const isPng = (bytes: Buffer): boolean => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isJpeg = (bytes: Buffer): boolean => startsWith(bytes, [0xff, 0xd8, 0xff]);
const isPdf = (bytes: Buffer): boolean => bytes.subarray(0, 5).toString('latin1') === '%PDF-';
/** Text formats: no NUL byte in the first 8 KiB. */
const isText = (bytes: Buffer): boolean => !bytes.subarray(0, 8192).includes(0);

const RULES: Record<string, TypeRule> = {
  pdf: { kind: 'extract', contentType: 'application/pdf', matches: isPdf },
  docx: {
    kind: 'extract',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    matches: isZip,
  },
  txt: { kind: 'extract', contentType: 'text/plain; charset=utf-8', matches: isText },
  md: { kind: 'extract', contentType: 'text/markdown; charset=utf-8', matches: isText },
  csv: { kind: 'extract', contentType: 'text/csv; charset=utf-8', matches: isText },
  png: { kind: 'review-only', contentType: 'image/png', matches: isPng },
  jpg: { kind: 'review-only', contentType: 'image/jpeg', matches: isJpeg },
  jpeg: { kind: 'review-only', contentType: 'image/jpeg', matches: isJpeg },
  xlsx: {
    kind: 'extract',
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    matches: isZip,
  },
  pptx: {
    kind: 'review-only',
    contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    matches: isZip,
  },
};

function ruleFor(fileName: string): TypeRule | undefined {
  const extension = path.extname(fileName).slice(1).toLowerCase();
  return Object.prototype.hasOwnProperty.call(RULES, extension) ? RULES[extension] : undefined;
}

export function contentTypeFor(fileName: string): string {
  return ruleFor(fileName)?.contentType ?? 'application/octet-stream';
}

/** Stored files passed `checkFile`, so a missing rule means the file is unsupported. */
export function attachmentKindFor(fileName: string): AttachmentKind | null {
  return ruleFor(fileName)?.kind ?? null;
}

export function checkFile(file: { fileName: string; bytes: Buffer }): FileCheck {
  const rule = ruleFor(file.fileName);
  if (!rule) return { ok: false, reason: 'unsupported-type' };
  if (file.bytes.length === 0) return { ok: false, reason: 'empty' };
  if (file.bytes.length > MAX_FILE_BYTES) return { ok: false, reason: 'too-large' };
  if (!rule.matches(file.bytes)) return { ok: false, reason: 'content-mismatch' };
  return { ok: true, kind: rule.kind };
}

export interface AcceptedFile {
  fileName: string;
  bytes: Buffer;
  kind: AttachmentKind;
}

export interface RejectedFile {
  fileName: string;
  reason: RejectionReason;
}

/**
 * Checks a batch in order. Each file is accepted or rejected alone, so one bad file
 * does not remove the valid ones. `stored` counts files already kept for the request.
 */
export function checkFileSet(
  files: ReadonlyArray<{ fileName: string; bytes: Buffer }>,
  stored: { count: number; bytes: number },
): { accepted: AcceptedFile[]; rejected: RejectedFile[] } {
  const accepted: AcceptedFile[] = [];
  const rejected: RejectedFile[] = [];
  let count = stored.count;
  let total = stored.bytes;

  for (const file of files) {
    if (count >= MAX_FILES) {
      rejected.push({ fileName: file.fileName, reason: 'too-many-files' });
      continue;
    }
    const check = checkFile(file);
    if (!check.ok) {
      rejected.push({ fileName: file.fileName, reason: check.reason });
      continue;
    }
    if (total + file.bytes.length > MAX_TOTAL_BYTES) {
      rejected.push({ fileName: file.fileName, reason: 'total-too-large' });
      continue;
    }
    accepted.push({ fileName: file.fileName, bytes: file.bytes, kind: check.kind });
    count += 1;
    total += file.bytes.length;
  }

  return { accepted, rejected };
}

const MAX_NAME_LENGTH = 120;

/**
 * Keeps a safe base name: no directories, no control or symbol characters, bounded length.
 * The extension is kept. An empty result becomes "file".
 */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .replace(/[^A-Za-z0-9._ -]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  if (!cleaned) return 'file';
  if (cleaned.length <= MAX_NAME_LENGTH) return cleaned;
  const extension = path.extname(cleaned).slice(0, 10);
  return `${cleaned.slice(0, MAX_NAME_LENGTH - extension.length)}${extension}`;
}
