/**
 * Hydrates a real Playbook run's step outputs (including Blob-spilled `ingest-documents`
 * pages and `deterministic-verify` findings) into a grounded `HarnessReviewPackageV1`
 * and serves paginated source document text + original uploaded files for the
 * right-hand Source Evidence Viewer.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { playbookRuns, playbookStepRuns } from '../db/schema';
import { resolveDataRoot } from '../utils/dataDir';
import { createPlaybookStepOutputStore } from './playbookStepOutputStore';
import {
  INGEST_DOCUMENTS_STEP_TYPE,
  isAgentStepType,
  isApprovalGateStepType,
  isDeterministicVerifyStepType,
  isIngestDocumentsStepType,
} from './playbookSteps/registry';
import type { PlaybookStepBlobRef } from '../../shared/types/playbook';
import { citationFile, groundCitation } from '../../shared/learningHarnessEvidence';
import type {
  HarnessCitation,
  HarnessDocumentSection,
  HarnessFieldOrigin,
  HarnessFindingItem,
  HarnessReviewField,
  HarnessReviewPackageV1,
  HarnessReviewView,
  HarnessSheetRow,
  HarnessSourceFileMeta,
  HarnessSourcePageEntry,
  HarnessSourcePagesResponse,
  HarnessWorkflowRecord,
} from '../../shared/types/learningHarness';

export class HarnessSourceFileNotFoundError extends Error {
  constructor(message = 'Source file not found for this run.') {
    super(message);
    this.name = 'HarnessSourceFileNotFoundError';
  }
}

async function hydrateStepOutput(step: {
  outputInline: Record<string, unknown> | null;
  outputBlobRef: PlaybookStepBlobRef | null;
}): Promise<Record<string, unknown> | null> {
  if (step.outputBlobRef) {
    try {
      const store = createPlaybookStepOutputStore();
      const envelope = await store.load(step.outputBlobRef);
      return envelope.output;
    } catch {
      return step.outputInline;
    }
  }
  return step.outputInline;
}

function isReviewPackageV1(value: unknown): value is HarnessReviewPackageV1 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return candidate.schemaVersion === 'review_package@1' && Array.isArray(candidate.views);
}

type Severity = HarnessFindingItem['severity'];
const severities: readonly Severity[] = ['critical', 'high', 'medium', 'low'];

function categoryPageEvidence(category?: Record<string, unknown>) {
  const rawPages = category?.samplePages ?? category?.matchedPages;
  const pages = Array.isArray(rawPages)
    ? rawPages.filter((p): p is number => Number.isInteger(p) && p > 0)
    : [];
  const count = typeof category?.matchedPageCount === 'number' ? category.matchedPageCount : pages.length;
  return { pages, count };
}

function ruleMatchSummary(category: Record<string, unknown>, pages: number): string {
  const hits = Number(category.totalHits ?? 0);
  return `${hits} rule ${hits === 1 ? 'match' : 'matches'} across ${pages} ${pages === 1 ? 'page' : 'pages'}`;
}

interface AgentExtractedFieldEntry {
  value?: string | number | boolean | null;
  origin?: HarnessFieldOrigin;
  confidence?: 'high' | 'medium' | 'low';
  pageNum?: number;
  fileName?: string;
  fileIndex?: number;
  sectionRef?: string;
  verbatimQuote?: string;
  reasoning?: string;
}

interface ParsedAgentExtraction {
  reviewPackage?: HarnessReviewPackageV1;
  extractedFields: Record<string, AgentExtractedFieldEntry>;
  summaryMarkdown?: string;
}

function tryParseJsonCandidate(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Try extracting the outermost JSON object if surrounded by markdown prose
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function normalizeAgentFieldEntry(raw: unknown): AgentExtractedFieldEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const citationObj =
    obj.citation && typeof obj.citation === 'object' && !Array.isArray(obj.citation)
      ? (obj.citation as Record<string, unknown>)
      : null;

  const rawValue = obj.value;
  const value =
    typeof rawValue === 'string' || typeof rawValue === 'number' || typeof rawValue === 'boolean' || rawValue === null
      ? rawValue
      : undefined;
  const rawOrigin = obj.origin;
  const origin: HarnessFieldOrigin | undefined =
    rawOrigin === 'found' || rawOrigin === 'missing_from_source'
      ? rawOrigin
      : undefined;
  const rawConf = obj.confidence;
  const confidence =
    rawConf === 'high' || rawConf === 'medium' || rawConf === 'low' ? rawConf : undefined;
  const rawPage = obj.pageNum ?? citationObj?.pageNum;
  const pageNum = typeof rawPage === 'number' && Number.isInteger(rawPage) && rawPage > 0
    ? rawPage
    : typeof rawPage === 'string' && /^\d+$/.test(rawPage.trim())
      ? Number(rawPage.trim())
      : undefined;
  const fileName =
    typeof obj.fileName === 'string' ? obj.fileName
      : typeof citationObj?.fileName === 'string' ? citationObj.fileName : undefined;
  const rawIndex = obj.fileIndex ?? citationObj?.fileIndex;
  const fileIndex = typeof rawIndex === 'number' && Number.isInteger(rawIndex) ? rawIndex : undefined;
  const sectionRef =
    typeof obj.sectionRef === 'string' ? obj.sectionRef
      : typeof citationObj?.sectionRef === 'string' ? citationObj.sectionRef : undefined;
  const verbatimQuote =
    typeof obj.verbatimQuote === 'string' ? obj.verbatimQuote
      : typeof citationObj?.verbatimQuote === 'string' ? citationObj.verbatimQuote : undefined;
  const reasoning = typeof obj.reasoning === 'string' ? obj.reasoning : undefined;

  return { value, origin, confidence, pageNum, fileName, fileIndex, sectionRef, verbatimQuote, reasoning };
}

/**
 * Extracts structured `review_package@1` or `extractedFields` JSON from a completed
 * `cursor-agent` step's output text (either fenced ```json blocks or raw JSON).
 */
export function parseAgentExtractionFromStepOutput(
  hydrated: Record<string, unknown> | null,
): ParsedAgentExtraction {
  const empty: ParsedAgentExtraction = { extractedFields: {} };
  if (!hydrated) return empty;

  if (isReviewPackageV1(hydrated.reviewPackage)) {
    return { reviewPackage: hydrated.reviewPackage, extractedFields: {} };
  }

  const candidateTexts: string[] = [];
  if (typeof hydrated.output === 'string' && hydrated.output.trim()) {
    candidateTexts.push(hydrated.output);
  }
  if (typeof hydrated.reportMd === 'string' && hydrated.reportMd.trim() && hydrated.reportMd !== hydrated.output) {
    candidateTexts.push(hydrated.reportMd);
  }

  const jsonCandidates: Record<string, unknown>[] = [];
  if (hydrated.extractedFields && typeof hydrated.extractedFields === 'object') {
    jsonCandidates.push(hydrated);
  }
  for (const text of candidateTexts) {
    const fencedMatches = [...text.matchAll(/```(?:json)?\s*\r?\n([\s\S]*?)```/gi)];
    for (const match of fencedMatches) {
      const parsed = tryParseJsonCandidate(match[1]);
      if (parsed) jsonCandidates.push(parsed);
    }
    const whole = tryParseJsonCandidate(text);
    if (whole) jsonCandidates.push(whole);
  }

  for (const parsed of jsonCandidates) {
    if (isReviewPackageV1(parsed)) {
      return { reviewPackage: parsed, extractedFields: {} };
    }
    if (isReviewPackageV1(parsed.reviewPackage)) {
      return { reviewPackage: parsed.reviewPackage, extractedFields: {} };
    }

    const extractedFields: Record<string, AgentExtractedFieldEntry> = {};
    const rawMap = parsed.extractedFields;
    if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
      for (const [key, val] of Object.entries(rawMap as Record<string, unknown>)) {
        const entry = normalizeAgentFieldEntry(val);
        if (entry) extractedFields[key] = entry;
      }
    } else if (Array.isArray(parsed.fields)) {
      for (const item of parsed.fields) {
        if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).fieldKey === 'string') {
          const entry = normalizeAgentFieldEntry(item);
          if (entry) extractedFields[(item as Record<string, unknown>).fieldKey as string] = entry;
        }
      }
    }

    if (Object.keys(extractedFields).length > 0) {
      return {
        extractedFields,
        summaryMarkdown: typeof parsed.summaryMarkdown === 'string'
          ? parsed.summaryMarkdown
          : typeof parsed.summary === 'string'
            ? parsed.summary
            : undefined,
      };
    }
  }

  return empty;
}

function extractIngestOutput(output: Record<string, unknown> | null): {
  files: HarnessSourceFileMeta[];
  pages: HarnessSourcePageEntry[];
  totalPages: number;
  scannedCandidateCount: number;
} {
  if (!output) {
    return { files: [], pages: [], totalPages: 0, scannedCandidateCount: 0 };
  }
  const rawFiles = Array.isArray(output.files) ? output.files : [];
  const rawPages = Array.isArray(output.pages) ? output.pages : [];
  const files: HarnessSourceFileMeta[] = rawFiles.map((entry, idx) => {
    const f = (entry ?? {}) as Record<string, unknown>;
    return {
      fileIndex: idx,
      fileName: typeof f.label === 'string' ? f.label : typeof f.file === 'string' ? f.file : `document-${idx + 1}`,
      mimeType: typeof f.mimeType === 'string' ? f.mimeType : 'application/octet-stream',
      totalPages: typeof f.pageCount === 'number' ? f.pageCount : 0,
      scannedCandidateCount: typeof f.scannedCandidateCount === 'number' ? f.scannedCandidateCount : 0,
      path: typeof f.path === 'string' ? f.path : undefined,
    };
  });
  const pages: HarnessSourcePageEntry[] = rawPages
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p.file === 'string'
      && Number.isInteger(p.pageNum) && p.pageNum > 0))
    .map((p) => ({
      file: p.file as string,
      pageNum: p.pageNum as number,
      charCount: typeof p.charCount === 'number' ? p.charCount : 0,
      scannedCandidate: Boolean(p.scannedCandidate),
      text: typeof p.text === 'string' ? p.text : '',
    }));

  return {
    files,
    pages,
    totalPages: typeof output.totalPages === 'number' ? output.totalPages : pages.length,
    scannedCandidateCount: typeof output.scannedCandidateCount === 'number' ? output.scannedCandidateCount : 0,
  };
}

/**
 * Builds a rich, document-grounded `HarnessReviewPackageV1` from a Playbook run's
 * actual outputs (`ingest-documents`, `deterministic-verify`, `cursor-agent`) and
 * optional workflow `reviewBlueprint`.
 */
export async function buildReviewPackageFromPlaybookRun(input: {
  project: string;
  runId: string;
  definitionName: string;
  workflow: HarnessWorkflowRecord | null;
}): Promise<{ reviewPackage: HarnessReviewPackageV1; gateStepRunId: string | null }> {
  const steps = await db
    .select()
    .from(playbookStepRuns)
    .where(eq(playbookStepRuns.runId, input.runId))
    .orderBy(asc(playbookStepRuns.createdAt));

  const gateStep = steps.find(
    (s) => isApprovalGateStepType(s.stepType) && s.status === 'suspended'
  ) ?? steps.find((s) => isApprovalGateStepType(s.stepType)) ?? null;

  let ingestData = {
    files: [] as HarnessSourceFileMeta[],
    pages: [] as HarnessSourcePageEntry[],
    totalPages: 0,
    scannedCandidateCount: 0,
  };
  let verifyOutput: Record<string, unknown> | null = null;
  let explicitPackage: HarnessReviewPackageV1 | null = null;
  let agentExtractedFields: Record<string, AgentExtractedFieldEntry> = {};
  let agentSummaryMarkdown: string | undefined;

  for (const step of steps) {
    if (isIngestDocumentsStepType(step.stepType) && step.status === 'completed') {
      const hydrated = await hydrateStepOutput(step);
      ingestData = extractIngestOutput(hydrated);
    } else if (isDeterministicVerifyStepType(step.stepType) && step.status === 'completed') {
      verifyOutput = await hydrateStepOutput(step);
    } else if (isAgentStepType(step.stepType) && step.status === 'completed') {
      const hydrated = await hydrateStepOutput(step);
      const parsed = parseAgentExtractionFromStepOutput(hydrated);
      if (parsed.reviewPackage) {
        explicitPackage = parsed.reviewPackage;
      }
      if (Object.keys(parsed.extractedFields).length > 0) {
        agentExtractedFields = { ...agentExtractedFields, ...parsed.extractedFields };
      }
      if (parsed.summaryMarkdown) {
        agentSummaryMarkdown = parsed.summaryMarkdown;
      }
    }
  }

  function verifyViews(
    views: HarnessReviewView[], files: HarnessSourceFileMeta[], packageFiles?: HarnessSourceFileMeta[],
  ): HarnessReviewView[] {
    function verify<T extends { citation?: HarnessCitation }>(entry: T): T {
      if (!entry.citation) return entry;
      let citation = entry.citation;
      if (citation.sourceType === 'uploaded-document' && packageFiles?.length && citation.fileIndex != null) {
        // An explicit package can list uploads in a different order than ingestion.
        const declaredFile = citationFile(citation, packageFiles);
        if (!declaredFile) {
          // Both identifiers must refer to the same declared file before using the index.
          return { ...entry, citation: groundCitation({ ...citation, fileIndex: undefined }, [], []) };
        }
        citation = { ...citation, fileName: declaredFile.fileName, fileIndex: undefined };
      }
      return { ...entry, citation: groundCitation(citation, files, ingestData.pages) };
    }
    return views.map((view) => {
      switch (view.kind) {
        case 'findings': return { ...view, items: view.items.map(verify) };
        case 'qa': return { ...view, items: view.items.map(verify) };
        case 'sheet': return { ...view, rows: view.rows.map((r) => ({ ...r, field: verify(r.field) })) };
        case 'document': return { ...view, sections: view.sections.map((s) => ({ ...s, fields: s.fields.map(verify) })) };
        default: return view;
      }
    });
  }
  if (explicitPackage) {
    const files = ingestData.files.length ? ingestData.files : explicitPackage.sourceFiles ?? [];
    return {
      reviewPackage: {
        ...explicitPackage,
        sourceFiles: files,
        views: verifyViews(explicitPackage.views, files, explicitPackage.sourceFiles),
      },
      gateStepRunId: gateStep?.id ?? null,
    };
  }

  const views: HarnessReviewView[] = [];
  const blueprint = input.workflow?.reviewBlueprint ?? null;
  const skillPath = input.workflow?.skillPath ?? undefined;

  // 1. If the workflow defines a structured deliverable blueprint, render it first
  //    clearly separating missing-from-source fields vs AI-extracted / found fields.
  const buildBlueprintField = (
    bf: NonNullable<HarnessWorkflowRecord['reviewBlueprint']>['fields'][number],
    categoryCounts: Array<Record<string, unknown>>,
    uncitedPages: Array<Record<string, unknown>>,
  ): HarnessReviewField => {
    const agentEntry = agentExtractedFields[bf.fieldKey];
    if (agentEntry) {
      const hasValue = agentEntry.value !== undefined && agentEntry.value !== null && agentEntry.value !== '';
      // If this is a select field with allowed options, ensure AI value matches an allowed option (exact or trimmed)
      let resolvedValue: string | number | boolean | null = hasValue ? (agentEntry.value as string | number | boolean) : null;
      if (
        typeof resolvedValue === 'string'
        && bf.inputType === 'select'
        && Array.isArray(bf.options)
        && bf.options.length > 0
        && !bf.options.includes(resolvedValue)
      ) {
        const trimmedMatch = bf.options.find(
          (opt) => opt.trim().toLowerCase() === (resolvedValue as string).trim().toLowerCase()
        );
        if (trimmedMatch) resolvedValue = trimmedMatch;
      }

      const resolvedOrigin: HarnessReviewField['origin'] =
        agentEntry.origin
          ?? (resolvedValue !== null ? 'found' : 'missing_from_source');
      const pageNum = agentEntry.pageNum;
      const hasCitation = Boolean(pageNum || agentEntry.sectionRef || agentEntry.verbatimQuote);

      return {
        fieldKey: bf.fieldKey,
        label: bf.label,
        description: agentEntry.reasoning
          ? (bf.defaultMissingPrompt ? `${agentEntry.reasoning}` : agentEntry.reasoning)
          : bf.defaultMissingPrompt,
        origin: resolvedOrigin,
        value: resolvedValue,
        inputType: bf.inputType,
        options: bf.options,
        ...(resolvedOrigin !== 'missing_from_source'
          ? { confidence: agentEntry.confidence ?? (hasCitation ? 'high' : 'medium') }
          : {}),
        ...(hasCitation
          ? {
              citation: {
                sourceType: 'uploaded-document' as const,
                fileName: agentEntry.fileName,
                fileIndex: agentEntry.fileIndex,
                ...(pageNum ? { pageNum } : {}),
                sectionRef: agentEntry.sectionRef || bf.section,
                verbatimQuote: agentEntry.verbatimQuote,
              },
            }
          : {}),
        exportTarget: bf.exportTarget,
        skillPath,
      };
    }

    const matchedHit = uncitedPages.find((u) => {
      const cats = Array.isArray(u.categories) ? u.categories.map(String) : [];
      return cats.some((c) => c.trim() && (bf.fieldKey.toLowerCase().includes(c.replace(/_/g, ''))
        || bf.label.toLowerCase().includes(c.replace(/_/g, ' '))));
    });
    const matchedCat = categoryCounts.find((c) =>
      typeof c.id === 'string' && c.id.trim() && (
        bf.fieldKey.toLowerCase().includes(c.id.replace(/_/g, ''))
        || (typeof c.label === 'string' && c.label.trim() && bf.label.toLowerCase().includes(c.label.trim().toLowerCase().split(' ')[0]))
      )
    );
    const foundInDoc = Boolean(matchedHit || (matchedCat && Number(matchedCat.totalHits ?? 0) > 0));
    const { pages, count } = categoryPageEvidence(matchedCat);
    const pageNum = typeof matchedHit?.pageNum === 'number'
      ? matchedHit.pageNum
      : pages[0];
    const matchedFile = typeof matchedHit?.file === 'string'
      ? matchedHit.file
      : undefined;
    const snippet = typeof matchedHit?.snippet === 'string'
      ? matchedHit.snippet
      : undefined;

    return {
      fieldKey: bf.fieldKey,
      label: bf.label,
      description: bf.defaultMissingPrompt,
      origin: foundInDoc ? 'found' : 'missing_from_source',
      value: foundInDoc && bf.options && bf.options.length > 0
        ? bf.options[0]
        : foundInDoc && matchedCat
          ? ruleMatchSummary(matchedCat, count)
          : null,
      inputType: bf.inputType,
      options: bf.options,
      ...(foundInDoc ? { confidence: matchedHit ? 'high' : 'medium' } : {}),
      ...(foundInDoc && pageNum
        ? {
            citation: {
              sourceType: 'uploaded-document',
              fileName: matchedFile,
              pageNum,
              sectionRef: typeof matchedCat?.label === 'string' ? matchedCat.label : bf.section,
              verbatimQuote: snippet,
            },
          }
        : {}),
      exportTarget: bf.exportTarget,
      skillPath,
    };
  };

  if (blueprint && blueprint.fields.length > 0) {
    const categoryCounts = Array.isArray(verifyOutput?.categoryCounts)
      ? (verifyOutput.categoryCounts as Array<Record<string, unknown>>)
      : [];
    const uncitedPages = Array.isArray(verifyOutput?.uncitedHighRiskPages)
      ? (verifyOutput.uncitedHighRiskPages as Array<Record<string, unknown>>)
      : [];

    if (blueprint.defaultViewKind === 'sheet') {
      const rows: HarnessSheetRow[] = blueprint.fields.map((bf, idx) => ({
        rowId: `row-${idx + 1}`,
        category: bf.section || 'General',
        prompt: bf.label,
        field: buildBlueprintField(bf, categoryCounts, uncitedPages),
      }));

      views.push({
        viewId: 'deliverable-sheet',
        kind: 'sheet',
        title: blueprint.deliverableTitle || `${input.definitionName} — Review Sheet`,
        subtitle: blueprint.templatePath
          ? `Backed by repo template: ${blueprint.templatePath}`
          : 'Structured deliverable grid — edits flow directly into exported files.',
        templatePath: blueprint.templatePath,
        rows,
      });
    } else {
      const sectionMap = new Map<string, HarnessDocumentSection>();
      for (const bf of blueprint.fields) {
        const key = bf.section || 'General';
        const sec = sectionMap.get(key) ?? {
          sectionId: key.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
          heading: key,
          fields: [],
        };
        sec.fields.push(buildBlueprintField(bf, categoryCounts, uncitedPages));
        sectionMap.set(key, sec);
      }
      views.push({
        viewId: 'deliverable-doc',
        kind: 'document',
        title: blueprint.deliverableTitle || `${input.definitionName} — Deliverable Form`,
        subtitle: 'Complete missing inputs and confirm extracted fields before exporting.',
        sections: [...sectionMap.values()],
      });
    }
  }

  // 2. Document Summary view grounded directly in ingested source files
  if (ingestData.files.length > 0) {
    const firstPage = ingestData.pages[0];
    const firstScannedPage = ingestData.pages.find((p) => p.scannedCandidate);
    const summaryFields: HarnessReviewField[] = [
      {
        fieldKey: 'source_documents_count',
        label: 'Source Documents Scanned',
        origin: 'found',
        value: `${ingestData.files.map((f) => `${f.fileName} (${f.totalPages}p)`).join(', ')}`,
        inputType: 'text',
        confidence: 'high',
        citation: firstPage
          ? {
              sourceType: 'uploaded-document',
              fileName: firstPage.file,
              pageNum: firstPage.pageNum,
              sectionRef: 'Ingested document',
            }
          : undefined,
        skillPath,
      },
      {
        fieldKey: 'ocr_risk_pages',
        label: 'Low-Text / OCR-Risk Pages',
        origin: 'found',
        value: ingestData.scannedCandidateCount > 0
          ? `${ingestData.scannedCandidateCount} page(s) have fewer than 100 extracted characters`
          : 'No low-text pages reported',
        inputType: 'text',
        confidence: 'high',
        citation: firstScannedPage
          ? {
              sourceType: 'uploaded-document',
              fileName: firstScannedPage.file,
              pageNum: firstScannedPage.pageNum,
              sectionRef: `Low-text candidate (Page ${firstScannedPage.pageNum})`,
            }
          : undefined,
        skillPath,
      },
    ];
    views.push({
      viewId: 'source-overview',
      kind: 'document',
      title: 'Document Summary',
      subtitle: `${ingestData.totalPages} total pages indexed from uploaded source files.`,
      sections: [
        {
          sectionId: 'ingested-overview',
          heading: 'Ingested Package Overview',
          fields: summaryFields,
        },
      ],
    });
  }

  // 3. Findings / Risk Audit view grounded in real deterministic-verify hits + verbatim excerpts!
  if (verifyOutput) {
    const findings: HarnessFindingItem[] = [];
    const uncited = Array.isArray(verifyOutput.uncitedHighRiskPages)
      ? (verifyOutput.uncitedHighRiskPages as Array<Record<string, unknown>>)
      : [];
    const categoryCounts = Array.isArray(verifyOutput.categoryCounts)
      ? (verifyOutput.categoryCounts as Array<Record<string, unknown>>)
      : [];
    const categoryIdsBySeverity = severities.map((severity) => ({
      severity,
      ids: new Set(categoryCounts.filter((cat) => cat.severity === severity).map((cat) => cat.id)),
    }));

    for (let idx = 0; idx < uncited.length && idx < 40; idx += 1) {
      const hit = uncited[idx];
      const fileName = typeof hit.file === 'string' ? hit.file : undefined;
      const pageNum = typeof hit.pageNum === 'number' ? hit.pageNum : undefined;
      const cats = Array.isArray(hit.categories) && hit.categories.length ? hit.categories.map(String) : ['Uncategorized'];
      const snippet = typeof hit.snippet === 'string' ? hit.snippet : '';
      findings.push({
        findingId: `verify-page-${idx + 1}`,
        category: cats.join(', '),
        title: `${cats.map((c) => c.replace(/_/g, ' ')).join(' / ')}${pageNum ? ` — Page ${pageNum}` : ''}`,
        detail: `A rule matched ${pageNum ? `page ${pageNum}` : 'a source page'}${fileName ? ` of ${fileName}` : ''}, but no extraction cited it.`,
        severity: categoryIdsBySeverity.find(({ ids }) => cats.some((id) => ids.has(id)))?.severity ?? 'high',
        status: 'warning',
        origin: 'found',
        confidence: 'high',
        citation: {
          sourceType: 'uploaded-document',
          fileName,
          pageNum,
          sectionRef: cats.join(', '),
          verbatimQuote: snippet,
        },
        skillPath,
      });
    }

    if (findings.length === 0 && categoryCounts.length > 0) {
      for (const cat of categoryCounts) {
        const { pages: matchedPages, count } = categoryPageEvidence(cat);
        if (matchedPages.length === 0) continue;
        const firstPageNum = matchedPages[0];
        findings.push({
          findingId: `cat-${String(cat.id ?? 'rule')}`,
          category: String(cat.label ?? cat.id ?? 'Check'),
          title: `${String(cat.label ?? cat.id)} (${ruleMatchSummary(cat, count)})`,
          detail: `Matched pages: ${matchedPages.slice(0, 12).join(', ')}${count > 12 ? '…' : ''}`,
          severity: (cat.severity === 'critical' || cat.severity === 'high' || cat.severity === 'medium' || cat.severity === 'low')
            ? cat.severity
            : 'medium',
          status: 'info',
          origin: 'found',
          confidence: 'high',
          citation: {
            sourceType: 'uploaded-document',
            pageNum: firstPageNum,
            sectionRef: String(cat.label ?? cat.id),
          },
          skillPath,
        });
      }
    }

    if (findings.length > 0) {
      views.push({
        viewId: 'deterministic-findings',
        kind: 'findings',
        title: blueprint?.findingsTitle || `Source Findings (${findings.length})`,
        subtitle: 'Select a finding to inspect its source page.',
        items: findings,
      });
    }
  }

  const summaryLines = [
    `**Workflow:** ${input.workflow?.name ?? input.definitionName}`,
    ingestData.totalPages > 0
      ? `**Source coverage:** ${ingestData.files.length} file(s), ${ingestData.totalPages} pages indexed (${ingestData.scannedCandidateCount} OCR-risk).`
      : '**Source coverage:** Direct review session.',
    verifyOutput
      ? `**Rule checks:** ${String(verifyOutput.uncitedHighRiskCount ?? 0)} uncited page(s) flagged for review.`
      : null,
    agentSummaryMarkdown ? `**AI Extraction Summary:** ${agentSummaryMarkdown}` : null,
  ].filter(Boolean);

  return {
    reviewPackage: {
      schemaVersion: 'review_package@1',
      title: `${input.workflow?.name ?? input.definitionName} — Review`,
      ...(blueprint?.summaryTitle ? { summaryTitle: blueprint.summaryTitle } : {}),
      summaryMarkdown: summaryLines.join('\n\n'),
      sourceFiles: ingestData.files,
      views: verifyViews(views, ingestData.files),
    },
    gateStepRunId: gateStep?.id ?? null,
  };
}

export async function loadRunSourcePages(input: {
  project: string;
  runId: string;
  file?: string;
  page?: number;
  search?: string;
  limit?: number;
}): Promise<HarnessSourcePagesResponse> {
  const [run] = await db
    .select({ id: playbookRuns.id })
    .from(playbookRuns)
    .where(and(eq(playbookRuns.id, input.runId), eq(playbookRuns.project, input.project)))
    .limit(1);
  if (!run) {
    throw new HarnessSourceFileNotFoundError(`Run ${input.runId} was not found in project ${input.project}.`);
  }

  const steps = await db
    .select()
    .from(playbookStepRuns)
    .where(and(eq(playbookStepRuns.runId, input.runId), eq(playbookStepRuns.stepType, INGEST_DOCUMENTS_STEP_TYPE)))
    .limit(1);

  if (!steps[0]) {
    return { runId: input.runId, files: [], totalPages: 0, pages: [] };
  }

  const hydrated = await hydrateStepOutput(steps[0]);
  const ingest = extractIngestOutput(hydrated);
  let filtered = ingest.pages;

  if (input.file) {
    filtered = filtered.filter((p) => p.file === input.file);
  }
  if (typeof input.page === 'number' && Number.isInteger(input.page) && input.page > 0) {
    filtered = filtered.filter((p) => p.pageNum === input.page);
  } else if (input.search && input.search.trim()) {
    const q = input.search.trim().toLowerCase();
    filtered = filtered.filter((p) => p.text.toLowerCase().includes(q));
  }

  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  return {
    runId: input.runId,
    files: ingest.files.map(({ path: _hidden, ...rest }) => rest),
    totalPages: ingest.totalPages,
    pages: filtered.slice(0, limit),
  };
}

export async function resolveRunSourceFile(input: {
  project: string;
  runId: string;
  fileIndex: number;
}): Promise<{ fileName: string; mimeType: string; bytes: Buffer }> {
  const [run] = await db
    .select({ id: playbookRuns.id, runInput: playbookRuns.runInput })
    .from(playbookRuns)
    .where(and(eq(playbookRuns.id, input.runId), eq(playbookRuns.project, input.project)))
    .limit(1);
  if (!run) {
    throw new HarnessSourceFileNotFoundError();
  }

  const runInput = (run.runInput ?? {}) as Record<string, unknown>;
  const files = Array.isArray(runInput.files) ? (runInput.files as Array<Record<string, unknown>>) : [];
  const target = files[input.fileIndex];
  if (!target || typeof target.path !== 'string') {
    throw new HarnessSourceFileNotFoundError(`Source file index ${input.fileIndex} is not available for this run.`);
  }

  const resolvedPath = path.resolve(target.path);
  const intakeRoot = path.resolve(resolveDataRoot(), 'playbook-intake-files');
  const isUnderIntake =
    resolvedPath.toLowerCase().startsWith(intakeRoot.toLowerCase() + path.sep)
    || resolvedPath.toLowerCase() === intakeRoot.toLowerCase();
  if (!isUnderIntake) {
    throw new HarnessSourceFileNotFoundError('Source file is outside staged intake storage.');
  }

  const bytes = await fs.readFile(resolvedPath);
  return {
    fileName: typeof target.label === 'string' ? target.label : path.basename(resolvedPath),
    mimeType: typeof target.mimeType === 'string' ? target.mimeType : 'application/octet-stream',
    bytes,
  };
}
