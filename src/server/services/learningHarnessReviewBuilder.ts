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
import type { PlaybookStepBlobRef } from '../../shared/types/playbook';
import type {
  HarnessDocumentSection,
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
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
    .map((p) => ({
      file: typeof p.file === 'string' ? p.file : 'document',
      pageNum: typeof p.pageNum === 'number' ? p.pageNum : 1,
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
    (s) => s.stepType === 'approval-gate' && s.status === 'suspended'
  ) ?? steps.find((s) => s.stepType === 'approval-gate') ?? null;

  let ingestData = {
    files: [] as HarnessSourceFileMeta[],
    pages: [] as HarnessSourcePageEntry[],
    totalPages: 0,
    scannedCandidateCount: 0,
  };
  let verifyOutput: Record<string, unknown> | null = null;
  let explicitPackage: HarnessReviewPackageV1 | null = null;

  for (const step of steps) {
    if (step.stepType === 'ingest-documents' && step.status === 'completed') {
      const hydrated = await hydrateStepOutput(step);
      ingestData = extractIngestOutput(hydrated);
    } else if (step.stepType === 'deterministic-verify' && step.status === 'completed') {
      verifyOutput = await hydrateStepOutput(step);
    } else if (step.stepType === 'cursor-agent' && step.status === 'completed') {
      const hydrated = await hydrateStepOutput(step);
      if (hydrated && isReviewPackageV1(hydrated.reviewPackage)) {
        explicitPackage = hydrated.reviewPackage;
      }
    }
  }

  if (explicitPackage) {
    return {
      reviewPackage: {
        ...explicitPackage,
        sourceFiles: explicitPackage.sourceFiles.length > 0 ? explicitPackage.sourceFiles : ingestData.files,
      },
      gateStepRunId: gateStep?.id ?? null,
    };
  }

  const fileIndexByName = new Map<string, number>();
  ingestData.files.forEach((f, idx) => fileIndexByName.set(f.fileName, idx));

  const views: HarnessReviewView[] = [];
  const blueprint = input.workflow?.reviewBlueprint ?? null;
  const skillPath = input.workflow?.skillPath ?? undefined;

  // 1. If the workflow defines a structured Deliverable / Scorecard Blueprint, render it first
  //    clearly separating missing-from-source fields vs found fields.
  if (blueprint && blueprint.fields.length > 0) {
    const categoryCounts = Array.isArray(verifyOutput?.categoryCounts)
      ? (verifyOutput.categoryCounts as Array<Record<string, unknown>>)
      : [];
    const uncitedPages = Array.isArray(verifyOutput?.uncitedHighRiskPages)
      ? (verifyOutput.uncitedHighRiskPages as Array<Record<string, unknown>>)
      : [];

    if (blueprint.defaultViewKind === 'sheet') {
      const rows: HarnessSheetRow[] = blueprint.fields.map((bf, idx) => {
        const matchedHit = uncitedPages.find((u) => {
          const cats = Array.isArray(u.categories) ? u.categories.map(String) : [];
          return cats.some((c) => bf.fieldKey.toLowerCase().includes(c.replace(/_/g, ''))
            || bf.label.toLowerCase().includes(c.replace(/_/g, ' ')));
        });
        const matchedCat = categoryCounts.find((c) =>
          typeof c.id === 'string' && (
            bf.fieldKey.toLowerCase().includes(c.id.replace(/_/g, ''))
            || bf.label.toLowerCase().includes(String(c.label ?? '').toLowerCase().split(' ')[0])
          )
        );
        const foundInDoc = Boolean(matchedHit || (matchedCat && Number(matchedCat.totalHits ?? 0) > 0));
        const pageNum = typeof matchedHit?.pageNum === 'number'
          ? matchedHit.pageNum
          : Array.isArray(matchedCat?.matchedPages) && typeof matchedCat.matchedPages[0] === 'number'
            ? (matchedCat.matchedPages[0] as number)
            : undefined;
        const matchedFile = typeof matchedHit?.file === 'string'
          ? matchedHit.file
          : ingestData.files[0]?.fileName;
        const snippet = typeof matchedHit?.snippet === 'string'
          ? matchedHit.snippet
          : pageNum
            ? ingestData.pages.find((p) => p.pageNum === pageNum)?.text.slice(0, 220)
            : undefined;

        const field: HarnessReviewField = {
          fieldKey: bf.fieldKey,
          label: bf.label,
          description: bf.defaultMissingPrompt,
          origin: foundInDoc ? 'found' : 'missing_from_source',
          value: foundInDoc && bf.options && bf.options.length > 0
            ? bf.options[0]
            : foundInDoc && matchedCat
              ? `${matchedCat.totalHits} clause hit(s) detected across ${(matchedCat.matchedPages as unknown[] | undefined)?.length ?? 0} page(s)`
              : null,
          inputType: bf.inputType,
          options: bf.options,
          ...(foundInDoc ? { confidence: matchedHit ? 'high' : 'medium' } : {}),
          ...(foundInDoc && pageNum
            ? {
                citation: {
                  sourceType: 'uploaded-document',
                  fileIndex: matchedFile ? (fileIndexByName.get(matchedFile) ?? 0) : 0,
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
        return {
          rowId: `row-${idx + 1}`,
          category: bf.section || 'General',
          prompt: bf.label,
          field,
        };
      });

      views.push({
        viewId: 'deliverable-sheet',
        kind: 'sheet',
        title: blueprint.deliverableTitle || `${input.definitionName} — Scorecard`,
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
        sec.fields.push({
          fieldKey: bf.fieldKey,
          label: bf.label,
          description: bf.defaultMissingPrompt,
          origin: 'missing_from_source',
          value: null,
          inputType: bf.inputType,
          options: bf.options,
          exportTarget: bf.exportTarget,
          skillPath,
        });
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
              fileIndex: 0,
              fileName: firstPage.file,
              pageNum: firstPage.pageNum,
              sectionRef: 'Document cover / page 1',
              verbatimQuote: firstPage.text.replace(/\s+/g, ' ').trim().slice(0, 220),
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
          : 'None — 100% machine-readable text',
        inputType: 'text',
        confidence: 'high',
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

    for (let idx = 0; idx < uncited.length && idx < 40; idx += 1) {
      const hit = uncited[idx];
      const fileName = typeof hit.file === 'string' ? hit.file : ingestData.files[0]?.fileName ?? 'document';
      const pageNum = typeof hit.pageNum === 'number' ? hit.pageNum : 1;
      const cats = Array.isArray(hit.categories) ? hit.categories.map(String) : ['high_risk'];
      const snippet = typeof hit.snippet === 'string' ? hit.snippet : '';
      findings.push({
        findingId: `verify-page-${idx + 1}`,
        category: cats.join(', '),
        title: `${cats.map((c) => c.replace(/_/g, ' ')).join(' / ')} — Page ${pageNum}`,
        detail: snippet || `Matched high-risk rule(s) on page ${pageNum} of ${fileName}.`,
        severity: cats.some((c) => c.includes('disqualif') || c.includes('liquidated') || c.includes('clawback'))
          ? 'critical'
          : 'high',
        status: 'warning',
        origin: 'found',
        confidence: 'high',
        citation: {
          sourceType: 'uploaded-document',
          fileIndex: fileIndexByName.get(fileName) ?? 0,
          fileName,
          pageNum,
          sectionRef: `Page ${pageNum} · ${cats.join(', ')}`,
          verbatimQuote: snippet,
        },
        skillPath,
      });
    }

    if (findings.length === 0 && categoryCounts.length > 0) {
      for (const cat of categoryCounts) {
        const matchedPages = Array.isArray(cat.matchedPages) ? (cat.matchedPages as number[]) : [];
        if (matchedPages.length === 0) continue;
        const firstPageNum = matchedPages[0];
        const pageObj = ingestData.pages.find((p) => p.pageNum === firstPageNum);
        findings.push({
          findingId: `cat-${String(cat.id ?? 'rule')}`,
          category: String(cat.label ?? cat.id ?? 'Check'),
          title: `${String(cat.label ?? cat.id)} (${String(cat.totalHits ?? 0)} hits across ${matchedPages.length} pages)`,
          detail: `Matched pages: ${matchedPages.slice(0, 12).join(', ')}${matchedPages.length > 12 ? '…' : ''}`,
          severity: (cat.severity === 'critical' || cat.severity === 'high' || cat.severity === 'medium' || cat.severity === 'low')
            ? cat.severity
            : 'medium',
          status: 'info',
          origin: 'found',
          confidence: 'high',
          citation: {
            sourceType: 'uploaded-document',
            fileIndex: 0,
            fileName: pageObj?.file ?? ingestData.files[0]?.fileName,
            pageNum: firstPageNum,
            sectionRef: String(cat.label ?? cat.id),
            verbatimQuote: pageObj?.text.replace(/\s+/g, ' ').trim().slice(0, 220),
          },
          skillPath,
        });
      }
    }

    if (findings.length > 0) {
      views.push({
        viewId: 'deterministic-findings',
        kind: 'findings',
        title: `Source Clause Audit (${findings.length})`,
        subtitle: 'Every clause matched by your department rule pack — click any row to inspect the exact source page.',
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
      ? `**Deterministic rule sweep:** ${String(verifyOutput.uncitedHighRiskCount ?? 0)} high-risk page(s) flagged for review.`
      : null,
  ].filter(Boolean);

  return {
    reviewPackage: {
      schemaVersion: 'review_package@1',
      title: `${input.workflow?.name ?? input.definitionName} — Review`,
      summaryMarkdown: summaryLines.join('\n\n'),
      sourceFiles: ingestData.files,
      views,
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
    .where(and(eq(playbookStepRuns.runId, input.runId), eq(playbookStepRuns.stepType, 'ingest-documents')))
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
