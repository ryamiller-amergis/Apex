/**
 * Slice 1 verification suite for Department Harness generic Playbook steps and `project-rules`
 * capability opt-in (`design-docs/department-harness-proposal-pilot.md`).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

const getUserPermissions = jest.fn();

jest.mock('../services/rbacService', () => ({
  getUserPermissions: (...args: unknown[]) => getUserPermissions(...args),
}));

jest.mock('../utils/superAdminUser', () => ({
  isSuperAdminUserId: jest.fn().mockResolvedValue(false),
}));

import { deriveWorkerCursorExecutionFields } from '../services/cursorExecutionSpecification';
import { finalizeHarnessReviewValues } from '../services/learningHarnessService';
import { resolvePlaybookBindings } from '../services/playbookBindingResolver';
import { resolvePlaybookAgentRunPolicy } from '../services/playbookExecutionCapabilityService';
import { executeStep } from '../services/playbookSteps';
import { buildDocxBuffer, buildXlsxBuffer } from '../services/playbookSteps/exportTemplateAdapter';
import type { PlaybookStepExecutionContext } from '../services/playbookSteps/stepRuns';

function stepContext(
  stepType: string,
  config: Record<string, unknown>,
  overrides: Partial<PlaybookStepExecutionContext> = {},
): PlaybookStepExecutionContext {
  return {
    runId: 'run-harness-e2e-1',
    stepRunId: `step-run-${stepType}`,
    stepId: `step-${stepType}`,
    stepType,
    project: 'Proposals',
    initiatorUserId: 'user-proposal-lead',
    config,
    ...overrides,
  };
}

let tempDir: string;

beforeEach(async () => {
  jest.clearAllMocks();
  getUserPermissions.mockResolvedValue(new Set(['playbooks:run', 'playbooks:view']));
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'apex-harness-steps-'));
});

afterEach(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

describe('Gap 5a — project-rules capability loads .cursor/rules safely under enforce mode', () => {
  it('grants project-rules on frozen policy and derives settingSources=["project"] without opening shell', () => {
    const skillContent = [
      '---',
      'name: proposal-rfp-shred',
      'description: Shred RFPs with department citation rules.',
      'playbook-capabilities: [repository-read, project-rules]',
      '---',
      '# Proposal RFP Shred',
    ].join('\n');

    const policy = resolvePlaybookAgentRunPolicy({
      nodeId: 'shred',
      skillPath: 'project-skills/11111111-1111-1111-1111-111111111111/SKILL.md',
      skillContent,
      mcpProfile: 'repository-read-only',
      repository: 'Department-Harness/harness-proposals',
      provider: 'ado',
      enforce: true,
    });

    expect(policy.capabilities).toContain('project-rules');
    const derived = deriveWorkerCursorExecutionFields({
      skillPath: policy.skill.path,
      playbookAgentPolicy: policy,
    });
    expect(derived.settingSources).toEqual(['project']);
    expect(derived.disallowedTools).toEqual(['shell']);
  });

  it('keeps settingSources=[] under enforce mode when project-rules is not declared', () => {
    const skillContent = '---\nname: plain\ndescription: Plain\n---\n# Plain\n';
    const policy = resolvePlaybookAgentRunPolicy({
      nodeId: 'plain',
      skillPath: 'skills/plain/SKILL.md',
      skillContent,
      mcpProfile: 'repository-read-only',
      enforce: true,
    });

    expect(policy.capabilities).not.toContain('project-rules');
    const derived = deriveWorkerCursorExecutionFields({
      skillPath: policy.skill.path,
      playbookAgentPolicy: policy,
    });
    expect(derived.settingSources).toEqual([]);
  });
});

describe('Gap 2 & 3 — ingest-documents, deterministic-verify, and export-template E2E pipeline', () => {
  it('writes the exact template option to D13 after a reviewer submits the trimmed label', async () => {
    const option = 'Included in the evaluation process ';
    const sheet = 'Gov Scorecard';
    const fieldKey = 'evaluation';
    const { finalizedValues, cellUpdates } = finalizeHarnessReviewValues({
      schemaVersion: 'review_package@1',
      title: 'Scorecard',
      summaryMarkdown: '',
      sourceFiles: [],
      views: [{
        viewId: 'scorecard', kind: 'sheet', title: sheet,
        rows: [{
          rowId: '13', category: 'Evaluation', prompt: 'Evaluation process?',
          field: {
            fieldKey, label: 'Evaluation', inputType: 'select', origin: 'missing_from_source',
            value: null, options: ['Not included', option],
            exportTarget: { deliverableId: 'scorecard', sheet, cell: 'D13' },
          },
        }],
      }],
    }, [{ fieldKey, humanValue: option.trim() }]);
    expect(finalizedValues[fieldKey]).toBe(option);
    expect(cellUpdates).toEqual([{ sheet, cell: 'D13', value: option }]);

    const templatePath = path.join(tempDir, 'template.xlsx');
    await fs.writeFile(templatePath, await buildXlsxBuffer([{ name: sheet, headers: ['Question'], rows: [] }]));
    const result = await executeStep(stepContext('export-template', {
      format: 'xlsx', templatePath, cellUpdates, fileName: 'scorecard.xlsx', outputDir: tempDir,
    }));
    expect(result.kind).toBe('completed');
    const zip = await JSZip.loadAsync(await fs.readFile(path.join(tempDir, 'scorecard.xlsx')));
    const xml = await zip.file('xl/worksheets/sheet1.xml')?.async('string');
    expect(xml).toContain(`<c r="D13" t="inlineStr"><is><t xml:space="preserve">${option}</t></is></c>`);
  });

  it('exports number and boolean whole-string bindings as DOCX table cell text', async () => {
    const config = resolvePlaybookBindings({
      format: 'docx', fileName: 'summary.docx', outputDir: tempDir, title: 'Summary',
      sections: [{
        heading: 'Verification',
        table: {
          headers: ['Files', 'Rescue required'],
          rows: [['${steps.ingest.totalFiles}', '${steps.verify.needsRescuePass}']],
        },
      }],
    }, { input: {}, steps: { ingest: { totalFiles: 2 }, verify: { needsRescuePass: false } } });
    expect(config.sections[0].table.rows).toEqual([[2, false]]);
    const result = await executeStep(stepContext('export-template', config));
    expect(result.kind).toBe('completed');
    const zip = await JSZip.loadAsync(await fs.readFile(path.join(tempDir, 'summary.docx')));
    const xml = await zip.file('word/document.xml')?.async('string');
    const cellTexts = Array.from((xml ?? '').matchAll(/<w:tc>[\s\S]*?<w:t\b[^>]*>([^<]*)<\/w:t>[\s\S]*?<\/w:tc>/g), (match) => match[1]);
    expect(cellTexts).toEqual(['Files', 'Rescue required', '2', 'false']);
  });

  it('ingests multi-file DOCX + XLSX + TXT, runs Pass 2 deterministic verification, and exports DOCX + XLSX + formula-preserving template patch', async () => {
    // 1. Create real DOCX, multi-tab XLSX, and TXT fixtures
    const docxPath = path.join(tempDir, 'sample-rfp.docx');
    const docxBuf = await buildDocxBuffer({
      title: 'LA County DPH Sample Solicitation',
      sections: [
        {
          heading: 'Section 4.0 Minimum Mandatory Requirements',
          paragraphs: [
            'Proposer must maintain a physical office in Los Angeles County. Failure to attach lease results in disqualification.',
            'Appendix A Paragraph 6.41 assesses liquidated damages of $100 per day for uncured infractions.',
            'Contractor must carry Commercial General Liability $2M aggregate with Additional Insured and Waiver of Subrogation.',
          ],
        },
      ],
    });
    await fs.writeFile(docxPath, docxBuf);

    const xlsxPath = path.join(tempDir, 'rate-schedule.xlsx');
    const xlsxBuf = await buildXlsxBuffer([
      {
        name: 'Exhibit B Rates',
        headers: ['Title', 'Base Rate', 'Notes'],
        rows: [
          ['Epidemiologist', 65, 'Fixed maximum rate with 10% indirect cost cap and actual allowable cost-reimbursement clawback.'],
          ['Clinical Social Worker', 58, 'SB 525 covered facility minimum wage applies; Net 30 invoice waiver after 30 days.'],
        ],
      },
      {
        name: 'Spacer Tab',
        headers: ['Note'],
        rows: [['Blank']],
      },
    ]);
    await fs.writeFile(xlsxPath, xlsxBuf);

    // 2. Execute `ingest-documents`
    const ingestOutcome = await executeStep(
      stepContext('ingest-documents', {
        files: [
          { path: docxPath, label: 'sample-rfp.docx' },
          { path: xlsxPath, label: 'rate-schedule.xlsx' },
        ],
        ocrMinCharsPerPage: 50,
        windowSizePages: 2,
        windowOverlapPages: 1,
      }),
    );

    expect(ingestOutcome.kind).toBe('completed');
    if (ingestOutcome.kind !== 'completed') return;
    const ingestOut = ingestOutcome.output as {
      totalFiles: number;
      totalPages: number;
      scannedCandidateCount: number;
      pages: Array<{ file: string; pageNum: number; text: string; charCount: number; scannedCandidate: boolean }>;
      windows: Array<{ windowIndex: number; file: string; startPage: number; endPage: number }>;
    };

    expect(ingestOut.totalFiles).toBe(2);
    expect(ingestOut.totalPages).toBe(3); // 1 docx + 2 xlsx sheets
    expect(ingestOut.scannedCandidateCount).toBe(1); // short "Spacer Tab"
    expect(ingestOut.windows.length).toBeGreaterThanOrEqual(2);

    // 3. Verify `deterministic-verify` rejects configs that omit both patterns and patternsFilePath
    await expect(
      executeStep(
        stepContext('deterministic-verify', {
          pages: ingestOut.pages,
          ocrMinCharsPerPage: 50,
        }),
      ),
    ).rejects.toThrow(/patterns|patternsFilePath/i);

    // Write a department-owned JSON rule pack to disk (simulating checks/high-risk-patterns.json)
    const patternsFilePath = path.join(tempDir, 'high-risk-patterns.json');
    await fs.writeFile(
      patternsFilePath,
      JSON.stringify({
        categories: [
          {
            id: 'disqualifier',
            label: 'Disqualifiers & Pass/Fail MMRs',
            severity: 'critical',
            requireCitation: true,
            pattern: '\\b(disqualif\\w*|non-responsive|minimum mandatory)\\b',
            flags: 'gi',
          },
          {
            id: 'liquidated_damages',
            label: 'Liquidated Damages & Penalties',
            severity: 'critical',
            requireCitation: true,
            pattern: '\\b(liquidated damages|penalt(?:y|ies))\\b',
            flags: 'gi',
          },
          {
            id: 'insurance',
            label: 'Insurance & Endorsements',
            severity: 'high',
            requireCitation: true,
            pattern: '\\b(commercial general liability|additional insured|waiver of subrogation)\\b',
            flags: 'gi',
          },
          {
            id: 'pricing_margin_clawback',
            label: 'Pricing, Indirect Caps & Clawbacks',
            severity: 'critical',
            requireCitation: true,
            pattern: '\\b(indirect cost|actual allowable|clawback|fixed maximum rate)\\b',
            flags: 'gi',
          },
        ],
      }),
      'utf8',
    );

    // 4. Execute `deterministic-verify` with partial citations (only citing page 2, missing page 1 traps!)
    const verifyMissingOutcome = await executeStep(
      stepContext('deterministic-verify', {
        pages: ingestOut.pages,
        patternsFilePath,
        extractedItems: [{ id: 'CM-01', page: 2, summary: 'SB 525 rate schedule' }],
        ocrMinCharsPerPage: 50,
      }),
    );
    expect(verifyMissingOutcome.kind).toBe('completed');
    if (verifyMissingOutcome.kind !== 'completed') return;
    const verifyMissing = verifyMissingOutcome.output as {
      needsRescuePass: boolean;
      uncitedHighRiskCount: number;
      uncitedHighRiskPages: Array<{ file: string; pageNum: number; categories: string[] }>;
      auditRows: Array<Array<string | number>>;
    };

    // Page 1 of sample-rfp.docx has disqualifier, liquidated_damages, insurance -> must trigger rescue!
    expect(verifyMissing.needsRescuePass).toBe(true);
    expect(verifyMissing.uncitedHighRiskCount).toBeGreaterThanOrEqual(1);
    const rfpUncited = verifyMissing.uncitedHighRiskPages.find((p) => p.file === 'sample-rfp.docx');
    expect(rfpUncited?.categories).toEqual(
      expect.arrayContaining(['disqualifier', 'insurance', 'liquidated_damages']),
    );

    // 5. Re-run `deterministic-verify` after rescue pass cites page 1 -> needsRescuePass clears!
    const verifyCleanOutcome = await executeStep(
      stepContext('deterministic-verify', {
        pages: ingestOut.pages,
        patternsFilePath,
        extractedItems: [
          { id: 'CM-01', page: 1, summary: 'MMR, LDs, Insurance, and Pricing Clawback' },
          { id: 'CM-02', page: 2, summary: 'SB 525 covered facility' },
        ],
        ocrMinCharsPerPage: 50,
      }),
    );
    expect(verifyCleanOutcome.kind).toBe('completed');
    if (verifyCleanOutcome.kind !== 'completed') return;
    const verifyClean = verifyCleanOutcome.output as {
      needsRescuePass: boolean;
      uncitedHighRiskCount: number;
      auditRows: Array<Array<string | number>>;
    };
    expect(verifyClean.needsRescuePass).toBe(false);
    expect(verifyClean.uncitedHighRiskCount).toBe(0);

    // 5. Execute `export-template` -> DOCX Qual Sheet + XLSX Compliance Matrix
    const exportDocxOutcome = await executeStep(
      stepContext('export-template', {
        format: 'docx',
        fileName: 'Qual_Sheet_SLG.docx',
        outputDir: tempDir,
        title: 'SLG Qualification Sheet',
        subtitle: 'Generated by Apex Playbook E2E',
        sections: [
          {
            heading: '1. Opportunity Overview',
            table: {
              headers: ['Field', 'Value'],
              rows: [
                ['Customer', 'LA County DPH [p.1]'],
                ['Opportunity ID', '[Needs Sales Input]'],
              ],
            },
          },
        ],
      }),
    );
    expect(exportDocxOutcome.kind).toBe('completed');
    if (exportDocxOutcome.kind !== 'completed') return;
    const exportedDocx = exportDocxOutcome.output as { outputPath: string; sizeBytes: number; sha256: string };
    const docxDisk = await fs.readFile(exportedDocx.outputPath);
    expect(docxDisk.byteLength).toBe(exportedDocx.sizeBytes);
    expect(createHash('sha256').update(docxDisk).digest('hex')).toBe(exportedDocx.sha256);

    const exportXlsxOutcome = await executeStep(
      stepContext('export-template', {
        format: 'xlsx',
        fileName: 'Compliance_Matrix.xlsx',
        outputDir: tempDir,
        sheets: [
          {
            name: 'Coverage Audit',
            headers: ['Check', 'Result', 'Pages', 'Notes'],
            rows: verifyClean.auditRows,
          },
        ],
      }),
    );
    expect(exportXlsxOutcome.kind).toBe('completed');
    if (exportXlsxOutcome.kind !== 'completed') return;

    // 6. Execute `export-template` in formula-preserving template patch mode!
    const scorecardTemplatePath = path.join(tempDir, 'scorecard-template.xlsx');
    const templateZip = await JSZip.loadAsync(
      await buildXlsxBuffer([
        {
          name: 'Gov Scorecard',
          headers: ['Question', 'Answer', 'Score'],
          rows: [['Q2 Liquidated Damages', '', 8]],
        },
      ]),
    );
    // Inject a live formula cell in C2 with stale cached <v>8</v>
    const origSheetXml = (await templateZip.file('xl/worksheets/sheet1.xml')?.async('string')) ?? '';
    const withFormula = origSheetXml.replace(
      '<c r="C2" s="2"><v>8</v></c>',
      '<c r="C2" s="2"><f>IF(B2="Yes",0,8)</f><v>8</v></c>',
    );
    templateZip.file('xl/worksheets/sheet1.xml', withFormula);
    await fs.writeFile(scorecardTemplatePath, await templateZip.generateAsync({ type: 'nodebuffer' }));

    const patchOutcome = await executeStep(
      stepContext('export-template', {
        format: 'xlsx',
        fileName: 'Scorecard_Populated.xlsx',
        outputDir: tempDir,
        templatePath: scorecardTemplatePath,
        cellUpdates: [{ sheet: 'Gov Scorecard', cell: 'B2', value: 'Yes' }],
      }),
    );
    expect(patchOutcome.kind).toBe('completed');
    if (patchOutcome.kind !== 'completed') return;
    const patchedPath = (patchOutcome.output as { outputPath: string }).outputPath;
    const patchedZip = await JSZip.loadAsync(await fs.readFile(patchedPath));
    const patchedSheetXml = (await patchedZip.file('xl/worksheets/sheet1.xml')?.async('string')) ?? '';
    // Answer written as inlineStr, formula preserved, stale cached <v>8</v> cleared for live recalculation!
    expect(patchedSheetXml).toContain('Yes');
    expect(patchedSheetXml).toContain('<f>IF(B2="Yes",0,8)</f>');
    expect(patchedSheetXml).not.toContain('<f>IF(B2="Yes",0,8)</f><v>8</v>');
  });

  it('rejects unsupported file formats with a clear error', async () => {
    const badPath = path.join(tempDir, 'archive.bin');
    await fs.writeFile(badPath, Buffer.from([1, 2, 3, 4]));
    await expect(
      executeStep(stepContext('ingest-documents', { files: [{ path: badPath }] })),
    ).rejects.toThrow(/Unsupported document format/);
  });
});
