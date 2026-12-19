/**
 * Request a Product (V1) — attachment rules and private storage (plan Task 4, INT-03).
 * Limits: 10 files, 10 MiB per file, 50 MiB total. Types checked by extension and content.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  checkFile,
  checkFileSet,
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  sanitizeFileName,
} from '../services/productRequest/fileRules';
import { readRequestFile, storeAcceptedFiles } from '../services/productRequest/fileStorage';

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(100)]);
const TEXT = Buffer.from('Expense approvals take three days.\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50)]);
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(50)]);
const REQUEST_ID = '6f1d2c3e-4b5a-4987-8a6b-1c2d3e4f5a6b';

describe('checkFile (INT-03 types and per-file size)', () => {
  it('accepts a PDF for text extraction', () => {
    expect(checkFile({ fileName: 'scope.pdf', bytes: PDF })).toEqual({ ok: true, kind: 'extract' });
  });

  it('accepts a DOCX (zip container) for text extraction', () => {
    expect(checkFile({ fileName: 'brief.docx', bytes: ZIP })).toEqual({ ok: true, kind: 'extract' });
  });

  it('accepts a PNG for human review only', () => {
    expect(checkFile({ fileName: 'mockup.png', bytes: PNG })).toEqual({ ok: true, kind: 'review-only' });
  });

  it('rejects an unsupported extension', () => {
    expect(checkFile({ fileName: 'tool.exe', bytes: TEXT })).toEqual({ ok: false, reason: 'unsupported-type' });
  });

  it('rejects an empty file', () => {
    expect(checkFile({ fileName: 'empty.txt', bytes: Buffer.alloc(0) })).toEqual({ ok: false, reason: 'empty' });
  });

  it('accepts a file of exactly the per-file limit and rejects one byte more', () => {
    const atLimit = Buffer.concat([PDF, Buffer.alloc(MAX_FILE_BYTES - PDF.length)]);
    expect(atLimit.length).toBe(MAX_FILE_BYTES);
    expect(checkFile({ fileName: 'big.pdf', bytes: atLimit }).ok).toBe(true);

    const overLimit = Buffer.concat([atLimit, Buffer.alloc(1)]);
    expect(checkFile({ fileName: 'big.pdf', bytes: overLimit })).toEqual({ ok: false, reason: 'too-large' });
  });

  it('rejects a file whose content does not match its extension', () => {
    expect(checkFile({ fileName: 'fake.pdf', bytes: TEXT })).toEqual({ ok: false, reason: 'content-mismatch' });
    expect(checkFile({ fileName: 'notes.txt', bytes: PNG })).toEqual({ ok: false, reason: 'content-mismatch' });
  });
});

describe('checkFileSet (INT-03 mixed batches and limits)', () => {
  it('keeps the valid files when another file in the batch is invalid', () => {
    const result = checkFileSet(
      [
        { fileName: 'scope.pdf', bytes: PDF },
        { fileName: 'tool.exe', bytes: TEXT },
        { fileName: 'notes.txt', bytes: TEXT },
      ],
      { count: 0, bytes: 0 },
    );
    expect(result.accepted.map((f) => f.fileName)).toEqual(['scope.pdf', 'notes.txt']);
    expect(result.rejected).toEqual([{ fileName: 'tool.exe', reason: 'unsupported-type' }]);
  });

  it(`rejects files beyond ${MAX_FILES} per request`, () => {
    const files = Array.from({ length: MAX_FILES + 1 }, (_, i) => ({ fileName: `n${i}.txt`, bytes: TEXT }));
    const result = checkFileSet(files, { count: 0, bytes: 0 });
    expect(result.accepted).toHaveLength(MAX_FILES);
    expect(result.rejected).toEqual([{ fileName: `n${MAX_FILES}.txt`, reason: 'too-many-files' }]);
  });

  it('counts files already stored with the request', () => {
    const result = checkFileSet([{ fileName: 'late.txt', bytes: TEXT }], { count: MAX_FILES, bytes: 0 });
    expect(result.accepted).toEqual([]);
    expect(result.rejected).toEqual([{ fileName: 'late.txt', reason: 'too-many-files' }]);
  });

  it('rejects a file that would push the request over the total limit', () => {
    const atFileLimit = Buffer.concat([PDF, Buffer.alloc(MAX_FILE_BYTES - PDF.length)]);
    const fullTotal = Array.from({ length: MAX_TOTAL_BYTES / MAX_FILE_BYTES }, (_, i) => ({
      fileName: `full-${i}.pdf`,
      bytes: atFileLimit,
    }));
    const result = checkFileSet([...fullTotal, { fileName: 'extra.pdf', bytes: PDF }], { count: 0, bytes: 0 });
    expect(result.accepted).toHaveLength(MAX_TOTAL_BYTES / MAX_FILE_BYTES);
    expect(result.rejected).toEqual([{ fileName: 'extra.pdf', reason: 'total-too-large' }]);
  });
});

describe('sanitizeFileName', () => {
  it('drops directory segments', () => {
    expect(sanitizeFileName('../../etc/passwd.pdf')).toBe('passwd.pdf');
    expect(sanitizeFileName('C:\\Users\\x\\plan.docx')).toBe('plan.docx');
  });

  it('replaces unsafe characters and keeps the extension', () => {
    expect(sanitizeFileName('Budget #2 (final)?.xlsx')).toMatch(/\.xlsx$/);
    expect(sanitizeFileName('Budget #2 (final)?.xlsx')).not.toMatch(/[#()?]/);
  });

  it('falls back to a safe name when nothing usable remains', () => {
    expect(sanitizeFileName('***')).toBe('file');
  });
});

describe('storeAcceptedFiles and readRequestFile (INT-03 private storage)', () => {
  let dataRoot: string;
  let previousDataDir: string | undefined;

  beforeAll(() => {
    previousDataDir = process.env.AI_PILOT_DATA_DIR;
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'product-intake-files-'));
    process.env.AI_PILOT_DATA_DIR = dataRoot;
  });

  afterAll(() => {
    if (previousDataDir === undefined) delete process.env.AI_PILOT_DATA_DIR;
    else process.env.AI_PILOT_DATA_DIR = previousDataDir;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  it('writes accepted files under the product-requests folder and reads them back', () => {
    const result = storeAcceptedFiles({
      requestId: REQUEST_ID,
      files: [{ fileName: 'scope.pdf', bytes: PDF }],
      stored: { count: 0, bytes: 0 },
    });
    expect(result.rejected).toEqual([]);
    expect(result.stored).toHaveLength(1);
    const [stored] = result.stored;
    expect(stored.storagePath.startsWith(`product-requests/${REQUEST_ID}/`)).toBe(true);
    expect(stored.contentType).toBe('application/pdf');
    expect(stored.byteSize).toBe(PDF.length);
    expect(readRequestFile(stored.storagePath).equals(PDF)).toBe(true);
  });

  it('writes nothing to disk for a rejected file', () => {
    const before = fs.existsSync(path.join(dataRoot, 'product-requests', REQUEST_ID))
      ? fs.readdirSync(path.join(dataRoot, 'product-requests', REQUEST_ID)).length
      : 0;
    const result = storeAcceptedFiles({
      requestId: REQUEST_ID,
      files: [{ fileName: 'tool.exe', bytes: TEXT }],
      stored: { count: 0, bytes: 0 },
    });
    expect(result.stored).toEqual([]);
    const after = fs.existsSync(path.join(dataRoot, 'product-requests', REQUEST_ID))
      ? fs.readdirSync(path.join(dataRoot, 'product-requests', REQUEST_ID)).length
      : 0;
    expect(after).toBe(before);
  });

  it('refuses to read a path outside the product-requests folder', () => {
    expect(() => readRequestFile('../../secrets.txt')).toThrow('invalid-storage-path');
    expect(() => readRequestFile('board-attachments/x/y.pdf')).toThrow('invalid-storage-path');
  });

  it('refuses a request id that is not a UUID', () => {
    expect(() =>
      storeAcceptedFiles({ requestId: '../evil', files: [{ fileName: 'a.txt', bytes: TEXT }], stored: { count: 0, bytes: 0 } }),
    ).toThrow('invalid-request-id');
  });
});
