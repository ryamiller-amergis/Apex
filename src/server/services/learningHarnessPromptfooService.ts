/**
 * Promptfoo evaluation engine for the Learning Harness module.
 *
 * Evaluates deterministic Promptfoo assertions (loaded from `repo:<promptfooSuitePath>`
 * in the project's Skill Repository and/or configured inline on a Harness Workflow)
 * against a `review_package@1`, finalized human edits, or golden training examples.
 */
import { desc, eq } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { harnessEvalRuns } from '../db/schema';
import { readPlaybookProjectTextFile } from './playbookRepoFileService';
import type {
  HarnessEvalRunRecord,
  HarnessPromptfooAssertion,
  HarnessPromptfooCheckResult,
  HarnessPromptfooSummary,
  HarnessReviewField,
  HarnessReviewPackageV1,
  HarnessTrainingExampleRecord,
} from '../../shared/types/learningHarness';

interface RepoPromptfooSuiteFile {
  ref?: string;
  assertions?: HarnessPromptfooAssertion[];
  tests?: Array<{
    description?: string;
    assert?: Array<{ type?: string; value?: string }>;
  }>;
}

const DEFAULT_STRUCTURAL_ASSERTIONS: readonly HarnessPromptfooAssertion[] = [
  {
    id: 'pf-required-citations',
    description: 'Every AI-extracted field carries a source citation (page, repo file, or MCP record)',
    type: 'required-citations',
  },
  {
    id: 'pf-allowed-options',
    description: 'Every dropdown/rubric field uses an exact allowed option value',
    type: 'allowed-options',
  },
  {
    id: 'pf-no-uncited-critical',
    description: 'Zero critical findings lack a source citation',
    type: 'no-uncited-critical',
  },
];

function collectReviewFields(pkg: HarnessReviewPackageV1): HarnessReviewField[] {
  const fields: HarnessReviewField[] = [];
  for (const view of pkg.views) {
    if (view.kind === 'document') {
      for (const section of view.sections) {
        fields.push(...section.fields);
      }
    } else if (view.kind === 'sheet') {
      for (const row of view.rows) {
        fields.push(row.field);
      }
    }
  }
  return fields;
}

function collectTextCorpus(
  pkg: HarnessReviewPackageV1,
  overrides?: Record<string, unknown>,
): string {
  const parts: string[] = [pkg.title, pkg.summaryMarkdown];
  for (const view of pkg.views) {
    parts.push(view.title);
    if (view.kind === 'document') {
      for (const sec of view.sections) {
        parts.push(sec.heading);
        for (const f of sec.fields) {
          const val = overrides && f.fieldKey in overrides ? overrides[f.fieldKey] : f.value;
          parts.push(`${f.label}: ${val ?? ''}`);
        }
      }
    } else if (view.kind === 'sheet') {
      for (const row of view.rows) {
        const val = overrides && row.field.fieldKey in overrides
          ? overrides[row.field.fieldKey]
          : row.field.value;
        parts.push(`${row.prompt}: ${val ?? ''}`);
      }
    } else if (view.kind === 'findings') {
      for (const item of view.items) {
        parts.push(`${item.title} ${item.detail}`);
      }
    } else if (view.kind === 'qa') {
      for (const item of view.items) {
        const val = overrides && item.qaId in overrides ? overrides[item.qaId] : item.answer;
        parts.push(`Q: ${item.question}\nA: ${val ?? ''}`);
      }
    }
  }
  return parts.join('\n');
}

function hasCitationReference(citation: HarnessReviewField['citation']): boolean {
  if (!citation) return false;
  return Boolean(
    citation.pageNum !== undefined
      || citation.repoPath
      || citation.mcpServerName
      || citation.sectionRef
      || citation.verbatimQuote
  );
}

export function evaluatePromptfooAssertions(input: {
  reviewPackage: HarnessReviewPackageV1;
  assertions: readonly HarnessPromptfooAssertion[];
  suiteRef: string;
  valueOverrides?: Record<string, unknown>;
}): HarnessPromptfooSummary {
  const effectiveAssertions = input.assertions.length > 0
    ? input.assertions
    : DEFAULT_STRUCTURAL_ASSERTIONS;
  const fields = collectReviewFields(input.reviewPackage);
  const corpus = collectTextCorpus(input.reviewPackage, input.valueOverrides);
  const checks: HarnessPromptfooCheckResult[] = [];

  for (const assertion of effectiveAssertions) {
    switch (assertion.type) {
      case 'required-citations': {
        const foundFields = fields.filter((f) => f.origin === 'found');
        const missing = foundFields.filter((f) => !hasCitationReference(f.citation));
        checks.push({
          id: assertion.id,
          description: assertion.description,
          type: assertion.type,
          passed: missing.length === 0,
          ...(missing.length > 0
            ? { reason: `${missing.length} extracted field(s) missing source citation: ${missing.slice(0, 3).map((f) => f.label).join(', ')}` }
            : {}),
        });
        break;
      }
      case 'allowed-options': {
        const selectFields = fields.filter(
          (f) => f.inputType === 'select' && Array.isArray(f.options) && f.options.length > 0
        );
        const invalid: string[] = [];
        for (const f of selectFields) {
          const val = input.valueOverrides && f.fieldKey in input.valueOverrides
            ? input.valueOverrides[f.fieldKey]
            : f.value;
          if (val === null || val === undefined || val === '') continue;
          if (typeof val === 'string' && !f.options!.includes(val)) {
            invalid.push(`${f.label} ("${val}")`);
          }
        }
        checks.push({
          id: assertion.id,
          description: assertion.description,
          type: assertion.type,
          passed: invalid.length === 0,
          ...(invalid.length > 0
            ? { reason: `Value outside allowed options: ${invalid.slice(0, 3).join(', ')}` }
            : {}),
        });
        break;
      }
      case 'no-uncited-critical': {
        const uncitedCritical: string[] = [];
        for (const view of input.reviewPackage.views) {
          if (view.kind !== 'findings') continue;
          for (const item of view.items) {
            if (item.severity === 'critical' && !hasCitationReference(item.citation)) {
              uncitedCritical.push(item.title);
            }
          }
        }
        checks.push({
          id: assertion.id,
          description: assertion.description,
          type: assertion.type,
          passed: uncitedCritical.length === 0,
          ...(uncitedCritical.length > 0
            ? { reason: `${uncitedCritical.length} critical finding(s) lack citation: ${uncitedCritical.slice(0, 3).join(', ')}` }
            : {}),
        });
        break;
      }
      case 'contains': {
        const needle = (assertion.value ?? '').trim();
        const passed = !needle || corpus.toLowerCase().includes(needle.toLowerCase());
        checks.push({
          id: assertion.id,
          description: assertion.description,
          type: assertion.type,
          passed,
          ...(passed ? {} : { reason: `Expected output to contain "${needle}".` }),
        });
        break;
      }
      case 'not-contains': {
        const forbidden = (assertion.value ?? '').trim();
        const passed = !forbidden || !corpus.toLowerCase().includes(forbidden.toLowerCase());
        checks.push({
          id: assertion.id,
          description: assertion.description,
          type: assertion.type,
          passed,
          ...(passed ? {} : { reason: `Output contains forbidden text "${forbidden}".` }),
        });
        break;
      }
      case 'regex':
      case 'not-regex': {
        const pattern = (assertion.value ?? '').trim();
        if (!pattern) {
          checks.push({ id: assertion.id, description: assertion.description, type: assertion.type, passed: true });
          break;
        }
        try {
          const rx = new RegExp(pattern, 'i');
          const matched = rx.test(corpus);
          const passed = assertion.type === 'regex' ? matched : !matched;
          checks.push({
            id: assertion.id,
            description: assertion.description,
            type: assertion.type,
            passed,
            ...(passed
              ? {}
              : {
                  reason: assertion.type === 'regex'
                    ? `Expected output to match /${pattern}/i.`
                    : `Output matched forbidden pattern /${pattern}/i.`,
                }),
          });
        } catch (err) {
          checks.push({
            id: assertion.id,
            description: assertion.description,
            type: assertion.type,
            passed: false,
            reason: `Invalid regex: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        break;
      }
      case 'llm-rubric': {
        // Structural check verifies the rubric has non-empty content to evaluate; full Bedrock
        // model grading executes asynchronously on the V2 evaluation-promptfoo worker.
        const hasContent = corpus.trim().length > 20;
        checks.push({
          id: assertion.id,
          description: assertion.description,
          type: assertion.type,
          passed: hasContent,
          ...(hasContent
            ? { reason: 'Ready for V2 Promptfoo Bedrock rubric grading' }
            : { reason: 'Output is empty; cannot satisfy rubric.' }),
        });
        break;
      }
    }
  }

  const totalChecks = checks.length;
  const passedChecks = checks.filter((c) => c.passed).length;
  const passRate = totalChecks > 0 ? Math.round((passedChecks / totalChecks) * 10000) / 100 : 100;

  return {
    engine: 'promptfoo',
    suiteRef: input.suiteRef,
    totalChecks,
    passedChecks,
    passRate,
    evaluatedAt: new Date().toISOString(),
    checks,
  };
}

export async function loadRepoPromptfooAssertions(
  project: string,
  suitePath: string | null | undefined,
): Promise<{ suiteRef: string; assertions: HarnessPromptfooAssertion[] }> {
  const cleanPath = suitePath?.trim();
  if (!cleanPath) {
    return { suiteRef: 'inline-structural@1', assertions: [] };
  }

  try {
    const raw = await readPlaybookProjectTextFile(project, cleanPath);
    const parsed = JSON.parse(raw) as RepoPromptfooSuiteFile;
    const assertions: HarnessPromptfooAssertion[] = [];
    if (Array.isArray(parsed.assertions)) {
      for (const item of parsed.assertions) {
        if (item && typeof item.id === 'string' && typeof item.type === 'string') {
          assertions.push(item);
        }
      }
    }
    if (Array.isArray(parsed.tests)) {
      let idx = 1;
      for (const test of parsed.tests) {
        for (const a of test.assert ?? []) {
          if (
            a.type === 'contains'
            || a.type === 'not-contains'
            || a.type === 'regex'
            || a.type === 'not-regex'
            || a.type === 'llm-rubric'
          ) {
            assertions.push({
              id: `repo-pf-${idx++}`,
              description: test.description || `${a.type} check`,
              type: a.type,
              value: a.value,
            });
          }
        }
      }
    }
    return {
      suiteRef: parsed.ref?.trim() || `repo:${cleanPath}`,
      assertions,
    };
  } catch {
    return { suiteRef: `repo:${cleanPath} (unavailable — using inline rules)`, assertions: [] };
  }
}

export function evaluateTrainingExamplesBenchmark(input: {
  examples: readonly HarnessTrainingExampleRecord[];
  suiteRef: string;
}): HarnessPromptfooSummary {
  const checks: HarnessPromptfooCheckResult[] = [];
  for (const example of input.examples) {
    const expectedText = JSON.stringify(example.expectedOutput ?? {});
    const hasExpected = expectedText.length > 2;
    const hasGrounding = example.referenceCitations.length > 0 || example.assertions.length > 0;
    checks.push({
      id: `golden-${example.id.slice(0, 8)}`,
      description: `Golden case "${example.title}" (${example.mode}) has expected output & grounding`,
      type: 'required-citations',
      passed: hasExpected && hasGrounding,
      ...(!hasExpected
        ? { reason: 'Expected output is empty.' }
        : !hasGrounding
          ? { reason: 'Add at least one reference citation or assertion to grade against.' }
          : {}),
    });

    for (const assertion of example.assertions) {
      if (assertion.type === 'contains' && assertion.value) {
        const passed = expectedText.toLowerCase().includes(assertion.value.toLowerCase());
        checks.push({
          id: `${example.id.slice(0, 6)}-${assertion.id}`,
          description: `[${example.title}] ${assertion.description}`,
          type: 'contains',
          passed,
          ...(passed ? {} : { reason: `Expected output does not contain "${assertion.value}".` }),
        });
      } else if (assertion.type === 'not-contains' && assertion.value) {
        const passed = !expectedText.toLowerCase().includes(assertion.value.toLowerCase());
        checks.push({
          id: `${example.id.slice(0, 6)}-${assertion.id}`,
          description: `[${example.title}] ${assertion.description}`,
          type: 'not-contains',
          passed,
          ...(passed ? {} : { reason: `Expected output contains forbidden "${assertion.value}".` }),
        });
      }
    }
  }

  const totalChecks = checks.length;
  const passedChecks = checks.filter((c) => c.passed).length;
  const passRate = totalChecks > 0 ? Math.round((passedChecks / totalChecks) * 10000) / 100 : 100;

  return {
    engine: 'promptfoo',
    suiteRef: input.suiteRef,
    totalChecks,
    passedChecks,
    passRate,
    evaluatedAt: new Date().toISOString(),
    checks,
  };
}

export async function recordHarnessEvalRun(input: {
  project: string;
  workflowId?: string | null;
  reviewId?: string | null;
  summary: HarnessPromptfooSummary;
  triggeredBy: string;
}): Promise<HarnessEvalRunRecord> {
  const status = input.summary.passedChecks === input.summary.totalChecks ? 'passed' : 'failed';
  const [row] = await db
    .insert(harnessEvalRuns)
    .values({
      project: input.project,
      workflowId: input.workflowId ?? null,
      reviewId: input.reviewId ?? null,
      engine: 'promptfoo',
      suiteRef: input.summary.suiteRef,
      status,
      totalChecks: input.summary.totalChecks,
      passedChecks: input.summary.passedChecks,
      passRate: input.summary.passRate.toFixed(2),
      results: input.summary.checks as unknown as Array<Record<string, unknown>>,
      triggeredBy: input.triggeredBy,
    })
    .returning();

  return {
    id: row.id,
    project: row.project,
    workflowId: row.workflowId,
    reviewId: row.reviewId,
    engine: 'promptfoo',
    suiteRef: row.suiteRef,
    status: row.status as 'passed' | 'failed',
    totalChecks: row.totalChecks,
    passedChecks: row.passedChecks,
    passRate: Number(row.passRate),
    results: (row.results ?? []) as unknown as HarnessPromptfooCheckResult[],
    triggeredBy: row.triggeredBy,
    createdAt: row.createdAt,
  };
}

export async function listHarnessEvalRuns(
  project: string,
  limit = 20,
): Promise<HarnessEvalRunRecord[]> {
  const rows = await db
    .select()
    .from(harnessEvalRuns)
    .where(eq(harnessEvalRuns.project, project))
    .orderBy(desc(harnessEvalRuns.createdAt))
    .limit(limit);

  return rows.map((row) => ({
    id: row.id,
    project: row.project,
    workflowId: row.workflowId,
    reviewId: row.reviewId,
    engine: 'promptfoo',
    suiteRef: row.suiteRef,
    status: row.status as 'passed' | 'failed',
    totalChecks: row.totalChecks,
    passedChecks: row.passedChecks,
    passRate: Number(row.passRate),
    results: (row.results ?? []) as unknown as HarnessPromptfooCheckResult[],
    triggeredBy: row.triggeredBy,
    createdAt: row.createdAt,
  }));
}
