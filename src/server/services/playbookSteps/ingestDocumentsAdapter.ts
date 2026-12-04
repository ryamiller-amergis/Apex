/**
 * The `ingest-documents` step type.
 *
 * Parses one or more solicitation or department source files (PDF, DOCX, XLSX, TXT/MD/JSON) into
 * page-indexed text chunks, flags low-text OCR candidates, and groups pages into overlapping
 * windows ready for a downstream `foreach` extraction step.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import * as mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import type {
  IngestedDocumentFileSummary,
  IngestedDocumentPage,
  IngestedDocumentWindow,
  IngestDocumentsStepConfig,
} from '../../../shared/types/playbook';
import { parseStepInput, parseStepOutput } from './descriptorValidation';
import type { PlaybookStepExecutionContext, PlaybookStepOutcome } from './stepRuns';

const STEP_TYPE = 'ingest-documents';
const DEFAULT_OCR_MIN_CHARS = 100;
const DEFAULT_WINDOW_SIZE_PAGES = 25;
const DEFAULT_WINDOW_OVERLAP_PAGES = 2;

export class PlaybookDocumentIngestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlaybookDocumentIngestError';
  }
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)));
}

function detectFormat(filePath: string, mimeType?: string): 'pdf' | 'docx' | 'xlsx' | 'text' {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.pdf' || mimeType === 'application/pdf') return 'pdf';
  if (
    ext === '.docx'
    || mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return 'docx';
  }
  if (
    ext === '.xlsx'
    || mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    return 'xlsx';
  }
  if (ext === '.txt' || ext === '.md' || ext === '.json' || ext === '.csv') return 'text';
  throw new PlaybookDocumentIngestError(
    `Unsupported document format "${ext || mimeType || 'unknown'}" for "${filePath}". ` +
      'Supported formats: .pdf, .docx, .xlsx, .txt, .md, .json, .csv.'
  );
}

async function parsePdfPages(
  bytes: Buffer,
  fileLabel: string,
  ocrMinChars: number,
): Promise<IngestedDocumentPage[]> {
  const parser = new PDFParse({ data: bytes });
  try {
    const result = await parser.getText();
    const rawPages = Array.isArray(result.pages) && result.pages.length > 0
      ? result.pages
      : [{ num: 1, text: result.text ?? '' }];
    return rawPages.map((page, index) => {
      const text = typeof page.text === 'string' ? page.text : '';
      const charCount = text.trim().length;
      return {
        file: fileLabel,
        pageNum: typeof page.num === 'number' && page.num > 0 ? page.num : index + 1,
        charCount,
        scannedCandidate: charCount < ocrMinChars,
        text,
      };
    });
  } finally {
    await parser.destroy();
  }
}

async function parseDocxPages(
  bytes: Buffer,
  fileLabel: string,
  ocrMinChars: number,
): Promise<IngestedDocumentPage[]> {
  const extracted = await mammoth.extractRawText({ buffer: bytes });
  const text = (extracted.value ?? '').trim();
  const charCount = text.length;
  return [
    {
      file: fileLabel,
      pageNum: 1,
      charCount,
      scannedCandidate: charCount < ocrMinChars,
      text,
    },
  ];
}

function parseSharedStrings(xml: string): string[] {
  const values: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let match: RegExpExecArray | null;
  while ((match = siRegex.exec(xml)) !== null) {
    const textParts: string[] = [];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(match[1])) !== null) {
      textParts.push(decodeXmlEntities(tMatch[1]));
    }
    values.push(textParts.join(''));
  }
  return values;
}

function parseWorksheetText(sheetXml: string, sharedStrings: readonly string[]): string {
  const lines: string[] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const cellValues: string[] = [];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2];
      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch?.[1] ?? '';

      let cellText = '';
      if (cellType === 'inlineStr') {
        const tParts: string[] = [];
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRegex.exec(inner)) !== null) {
          tParts.push(decodeXmlEntities(tMatch[1]));
        }
        cellText = tParts.join('');
      } else {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
        const raw = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's') {
          const idx = Number.parseInt(raw, 10);
          cellText = Number.isInteger(idx) && idx >= 0 ? (sharedStrings[idx] ?? '') : '';
        } else {
          cellText = raw;
        }
      }
      if (cellText.trim()) cellValues.push(cellText.trim());
    }
    if (cellValues.length > 0) lines.push(cellValues.join(' | '));
  }
  return lines.join('\n');
}

async function parseXlsxPages(
  bytes: Buffer,
  fileLabel: string,
  ocrMinChars: number,
): Promise<IngestedDocumentPage[]> {
  const zip = await JSZip.loadAsync(bytes);
  const sharedStringsXml = await zip.file('xl/sharedStrings.xml')?.async('string');
  const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : [];

  const workbookXml = (await zip.file('xl/workbook.xml')?.async('string')) ?? '';
  const relsXml = (await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) ?? '';

  const relTargets = new Map<string, string>();
  const relRegex = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"[^>]*\/?>/g;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRegex.exec(relsXml)) !== null) {
    relTargets.set(relMatch[1], relMatch[2].replace(/^\/+/, ''));
  }

  const sheets: Array<{ name: string; target: string }> = [];
  const sheetRegex = /<sheet\b([^>]*)\/?>/g;
  let sheetMatch: RegExpExecArray | null;
  while ((sheetMatch = sheetRegex.exec(workbookXml)) !== null) {
    const attrs = sheetMatch[1];
    const name = decodeXmlEntities(/\bname="([^"]+)"/.exec(attrs)?.[1] ?? `Sheet ${sheets.length + 1}`);
    const rId = /\br:id="([^"]+)"/.exec(attrs)?.[1] ?? '';
    const target = relTargets.get(rId);
    if (target) {
      sheets.push({
        name,
        target: target.startsWith('xl/') ? target : `xl/${target}`,
      });
    }
  }

  if (sheets.length === 0) {
    const fallbackNames = Object.keys(zip.files)
      .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
      .sort();
    fallbackNames.forEach((target, idx) => {
      sheets.push({ name: `Sheet ${idx + 1}`, target });
    });
  }

  const pages: IngestedDocumentPage[] = [];
  for (let i = 0; i < sheets.length; i += 1) {
    const sheet = sheets[i];
    const xml = (await zip.file(sheet.target)?.async('string')) ?? '';
    const body = parseWorksheetText(xml, sharedStrings);
    const text = `[Sheet: ${sheet.name}]\n${body}`.trim();
    const charCount = text.length;
    pages.push({
      file: fileLabel,
      pageNum: i + 1,
      charCount,
      scannedCandidate: charCount < ocrMinChars,
      text,
    });
  }
  return pages;
}

export function buildPageWindows(
  pages: readonly IngestedDocumentPage[],
  windowSize: number,
  overlap: number,
): IngestedDocumentWindow[] {
  const step = Math.max(1, windowSize - Math.min(overlap, windowSize - 1));
  const byFile = new Map<string, IngestedDocumentPage[]>();
  for (const page of pages) {
    const list = byFile.get(page.file) ?? [];
    list.push(page);
    byFile.set(page.file, list);
  }

  const windows: IngestedDocumentWindow[] = [];
  let windowIndex = 0;
  for (const [file, filePages] of byFile.entries()) {
    const sorted = [...filePages].sort((a, b) => a.pageNum - b.pageNum);
    for (let start = 0; start < sorted.length; start += step) {
      const slice = sorted.slice(start, start + windowSize);
      if (slice.length === 0) break;
      windows.push({
        windowIndex,
        file,
        startPage: slice[0].pageNum,
        endPage: slice[slice.length - 1].pageNum,
        pageCount: slice.length,
        text: slice.map((p) => `--- [File: ${p.file} | Page ${p.pageNum}] ---\n${p.text}`).join('\n\n'),
      });
      windowIndex += 1;
      if (start + windowSize >= sorted.length) break;
    }
  }
  return windows;
}

export async function executeIngestDocumentsStep(
  context: PlaybookStepExecutionContext,
): Promise<PlaybookStepOutcome> {
  const config = parseStepInput<IngestDocumentsStepConfig>(STEP_TYPE, context.config);
  const ocrMinChars = config.ocrMinCharsPerPage ?? DEFAULT_OCR_MIN_CHARS;
  const windowSize = config.windowSizePages ?? DEFAULT_WINDOW_SIZE_PAGES;
  const windowOverlap = config.windowOverlapPages ?? DEFAULT_WINDOW_OVERLAP_PAGES;

  const fileSummaries: IngestedDocumentFileSummary[] = [];
  const allPages: IngestedDocumentPage[] = [];

  for (const entry of config.files) {
    const resolvedPath = path.resolve(entry.path);
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(resolvedPath);
    } catch (error) {
      throw new PlaybookDocumentIngestError(
        `Could not read document "${entry.path}": ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (bytes.byteLength === 0) {
      throw new PlaybookDocumentIngestError(`Document "${entry.path}" is empty.`);
    }

    const format = detectFormat(resolvedPath, entry.mimeType);
    const label = entry.label?.trim() || path.basename(resolvedPath);
    const sha256 = createHash('sha256').update(bytes).digest('hex');

    let pages: IngestedDocumentPage[];
    if (format === 'pdf') {
      pages = await parsePdfPages(bytes, label, ocrMinChars);
    } else if (format === 'docx') {
      pages = await parseDocxPages(bytes, label, ocrMinChars);
    } else if (format === 'xlsx') {
      pages = await parseXlsxPages(bytes, label, ocrMinChars);
    } else {
      const text = bytes.toString('utf8');
      const charCount = text.trim().length;
      pages = [
        {
          file: label,
          pageNum: 1,
          charCount,
          scannedCandidate: charCount < ocrMinChars,
          text,
        },
      ];
    }

    const totalChars = pages.reduce((sum, p) => sum + p.charCount, 0);
    fileSummaries.push({
      file: label,
      format,
      pageCount: pages.length,
      totalChars,
      sha256,
    });
    allPages.push(...pages);
  }

  const scannedCandidatePages = allPages
    .filter((p) => p.scannedCandidate)
    .map((p) => ({ file: p.file, pageNum: p.pageNum, charCount: p.charCount }));
  const windows = buildPageWindows(allPages, windowSize, windowOverlap);

  return {
    kind: 'completed',
    output: parseStepOutput(STEP_TYPE, {
      totalFiles: fileSummaries.length,
      totalPages: allPages.length,
      scannedCandidateCount: scannedCandidatePages.length,
      scannedCandidatePages,
      files: fileSummaries,
      pages: allPages,
      windows,
      completedAt: new Date().toISOString(),
    }),
  };
}
