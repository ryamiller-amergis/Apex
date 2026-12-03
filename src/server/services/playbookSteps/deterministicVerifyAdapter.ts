/**
 * The `deterministic-verify` step type.
 *
 * Pure-code second-pass coverage verifier over ingested document pages. Scans 100% of pages with
 * declarative regex categories, compares high-risk matched pages against extracted item citations,
 * flags uncited pages for a targeted rescue branch, and builds an auditable Coverage Audit table.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DeterministicVerifyCategoryCount,
  DeterministicVerifyPatternRule,
  DeterministicVerifyStepConfig,
  DeterministicVerifyUncitedPage,
} from '../../../shared/types/playbook';
import { parseStepInput, parseStepOutput } from './descriptorValidation';
import type { PlaybookStepExecutionContext, PlaybookStepOutcome } from './stepRuns';

const STEP_TYPE = 'deterministic-verify';
const DEFAULT_OCR_MIN_CHARS = 100;

export const DEFAULT_VERIFY_PATTERNS: readonly DeterministicVerifyPatternRule[] = [
  {
    id: 'mandatory',
    label: 'Mandatory Clauses',
    severity: 'medium',
    requireCitation: false,
    pattern: '\\b(shall|must|mandatory|required to|is required)\\b',
    flags: 'gi',
  },
  {
    id: 'disqualifier',
    label: 'Disqualifiers & Pass/Fail MMRs',
    severity: 'critical',
    requireCitation: true,
    pattern: '\\b(disqualif\\w*|non-responsive|reject(?:ed|ion)?|pass\\/fail|minimum mandatory|grounds for rejection|will not be considered|do not separate)\\b',
    flags: 'gi',
  },
  {
    id: 'liquidated_damages',
    label: 'Liquidated Damages & Penalties',
    severity: 'critical',
    requireCitation: true,
    pattern: '\\b(liquidated damages|penalt(?:y|ies)|withhold(?:ing)? payment|chargeback|infraction|cure period)\\b',
    flags: 'gi',
  },
  {
    id: 'insurance',
    label: 'Insurance & Endorsements',
    severity: 'high',
    requireCitation: true,
    pattern: '\\b(commercial general liability|additional insured|waiver of subrogation|alternate employer|workers.? compensation|a\\.m\\. best|professional liability|cyber liability)\\b',
    flags: 'gi',
  },
  {
    id: 'pricing_margin_clawback',
    label: 'Pricing, Indirect Caps & Clawbacks',
    severity: 'critical',
    requireCitation: true,
    pattern: '\\b(indirect cost|cost[- ]reimbursement|actual allowable|clawback|fixed (?:maximum )?rate|not to exceed|100%|employer[- ]paid|no overtime|per diem)\\b',
    flags: 'gi',
  },
  {
    id: 'payment_invoicing',
    label: 'Payment, Invoicing & Waiver Traps',
    severity: 'high',
    requireCitation: true,
    pattern: '\\b(net\\s*(?:15|30|45|60)|invoic\\w+|payment waived|waived if|60[- ]day|working capital|eft|direct deposit)\\b',
    flags: 'gi',
  },
  {
    id: 'wage_labor',
    label: 'Wage Laws & Overtime Mandates',
    severity: 'high',
    requireCitation: true,
    pattern: '\\b(sb\\s*525|prevailing wage|minimum wage|covered facility|living wage|double[- ]time|daily overtime|paid sick)\\b',
    flags: 'gi',
  },
  {
    id: 'forms_exhibits',
    label: 'Required Forms, Exhibits & Attachments',
    severity: 'medium',
    requireCitation: false,
    pattern: '\\b(exhibit\\s+[0-9a-z]+|attachment\\s+[0-9a-z]+|appendix\\s+[a-z]|required form|affidavit|certificate of good standing|debarment)\\b',
    flags: 'gi',
  },
];

export class PlaybookDeterministicVerifyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlaybookDeterministicVerifyError';
  }
}

function parseCitedPages(items: DeterministicVerifyStepConfig['extractedItems']): Set<number> {
  const cited = new Set<number>();
  if (!items) return cited;
  for (const item of items) {
    if (typeof item.page === 'number' && Number.isInteger(item.page) && item.page > 0) {
      cited.add(item.page);
    } else if (typeof item.page === 'string') {
      const rangeRegex = /(\d+)\s*[–-]\s*(\d+)/g;
      let rangeMatch: RegExpExecArray | null;
      while ((rangeMatch = rangeRegex.exec(item.page)) !== null) {
        const start = Number.parseInt(rangeMatch[1], 10);
        const end = Number.parseInt(rangeMatch[2], 10);
        if (start > 0 && end >= start && end - start <= 100) {
          for (let p = start; p <= end; p += 1) cited.add(p);
        }
      }
      const numRegex = /\b(\d+)\b/g;
      let numMatch: RegExpExecArray | null;
      while ((numMatch = numRegex.exec(item.page)) !== null) {
        const p = Number.parseInt(numMatch[1], 10);
        if (p > 0) cited.add(p);
      }
    }
    if (Array.isArray(item.pages)) {
      for (const p of item.pages) {
        if (typeof p === 'number' && Number.isInteger(p) && p > 0) cited.add(p);
      }
    }
  }
  return cited;
}

function excerptAround(text: string, index: number, radius = 90): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + radius);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

async function resolvePatterns(
  config: DeterministicVerifyStepConfig,
): Promise<readonly DeterministicVerifyPatternRule[]> {
  if (config.patterns && config.patterns.length > 0) return config.patterns;
  if (config.patternsFilePath) {
    const resolved = path.resolve(config.patternsFilePath);
    let raw: string;
    try {
      raw = await fs.readFile(resolved, 'utf8');
    } catch (error) {
      throw new PlaybookDeterministicVerifyError(
        `Could not read patterns file "${config.patternsFilePath}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    const parsed = JSON.parse(raw) as { categories?: DeterministicVerifyPatternRule[] };
    if (!Array.isArray(parsed.categories) || parsed.categories.length === 0) {
      throw new PlaybookDeterministicVerifyError(
        `Patterns file "${config.patternsFilePath}" has no categories array.`
      );
    }
    return parsed.categories;
  }
  return DEFAULT_VERIFY_PATTERNS;
}

export async function executeDeterministicVerifyStep(
  context: PlaybookStepExecutionContext,
): Promise<PlaybookStepOutcome> {
  const config = parseStepInput<DeterministicVerifyStepConfig>(STEP_TYPE, context.config);
  const ocrMinChars = config.ocrMinCharsPerPage ?? DEFAULT_OCR_MIN_CHARS;
  const patterns = await resolvePatterns(config);
  const citedPages = parseCitedPages(config.extractedItems);

  const scannedCandidatePages = config.pages
    .filter((page) => {
      const charCount = page.charCount ?? page.text.trim().length;
      return page.scannedCandidate ?? charCount < ocrMinChars;
    })
    .map((page) => ({
      file: page.file,
      pageNum: page.pageNum,
      charCount: page.charCount ?? page.text.trim().length,
    }));

  const categoryCounts: DeterministicVerifyCategoryCount[] = [];
  const uncitedByPageKey = new Map<
    string,
    { file: string; pageNum: number; categories: Set<string>; snippet: string }
  >();

  for (const rule of patterns) {
    let flags = rule.flags ?? 'gi';
    if (!flags.includes('g')) flags += 'g';
    let regex: RegExp;
    try {
      regex = new RegExp(rule.pattern, flags);
    } catch (error) {
      throw new PlaybookDeterministicVerifyError(
        `Invalid regex pattern for category "${rule.id}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }

    let totalHits = 0;
    const matchedPages: number[] = [];

    for (const page of config.pages) {
      regex.lastIndex = 0;
      let pageHits = 0;
      let firstMatchIndex = -1;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(page.text)) !== null) {
        if (firstMatchIndex === -1) firstMatchIndex = match.index;
        pageHits += 1;
        if (match[0].length === 0) regex.lastIndex += 1;
      }
      if (pageHits > 0) {
        totalHits += pageHits;
        matchedPages.push(page.pageNum);

        if (rule.requireCitation && !citedPages.has(page.pageNum)) {
          const key = `${page.file}::${page.pageNum}`;
          const existing = uncitedByPageKey.get(key);
          if (existing) {
            existing.categories.add(rule.id);
          } else {
            uncitedByPageKey.set(key, {
              file: page.file,
              pageNum: page.pageNum,
              categories: new Set([rule.id]),
              snippet: excerptAround(page.text, firstMatchIndex),
            });
          }
        }
      }
    }

    categoryCounts.push({
      id: rule.id,
      label: rule.label,
      severity: rule.severity,
      totalHits,
      matchedPageCount: matchedPages.length,
      samplePages: matchedPages.slice(0, 15),
    });
  }

  const uncitedHighRiskPages: DeterministicVerifyUncitedPage[] = [...uncitedByPageKey.values()]
    .map((entry) => ({
      file: entry.file,
      pageNum: entry.pageNum,
      categories: [...entry.categories].sort(),
      snippet: entry.snippet,
    }))
    .sort((a, b) => a.file.localeCompare(b.file) || a.pageNum - b.pageNum);

  const auditRows: Array<Array<string | number>> = [
    [
      'Total pages scanned',
      `${config.pages.length} of ${config.pages.length} (100%)`,
      `p.1–p.${config.pages.length}`,
      'Every page passed through deterministic Pass 2 sweep.',
    ],
    [
      'Scanned / OCR-risk pages',
      `${scannedCandidatePages.length} pages (<${ocrMinChars} chars)`,
      scannedCandidatePages.map((p) => `p.${p.pageNum}`).slice(0, 10).join(', ') || 'None',
      scannedCandidatePages.length === 0
        ? 'All pages contain native searchable text.'
        : 'Review flagged pages for image-only scans or section divider spacers.',
    ],
    [
      'Uncited high-risk pages',
      `${uncitedHighRiskPages.length} pages`,
      uncitedHighRiskPages.map((p) => `p.${p.pageNum}`).slice(0, 15).join(', ') || 'None',
      uncitedHighRiskPages.length === 0
        ? 'All critical/high-risk pattern pages are cited in extracted items.'
        : 'Route flagged pages through targeted rescue pass before human approval gate.',
    ],
    ...categoryCounts.map((cat) => [
      `${cat.label} (${cat.severity})`,
      `${cat.totalHits} hits across ${cat.matchedPageCount} pages`,
      cat.samplePages.map((p) => `p.${p}`).join(', ') || 'None',
      `Deterministic regex sweep for category "${cat.id}".`,
    ]),
  ];

  return {
    kind: 'completed',
    output: parseStepOutput(STEP_TYPE, {
      totalPages: config.pages.length,
      citedPagesCount: citedPages.size,
      scannedCandidateCount: scannedCandidatePages.length,
      scannedCandidatePages,
      needsRescuePass: uncitedHighRiskPages.length > 0,
      uncitedHighRiskCount: uncitedHighRiskPages.length,
      uncitedHighRiskPages,
      categoryCounts,
      auditRows,
      completedAt: new Date().toISOString(),
    }),
  };
}
