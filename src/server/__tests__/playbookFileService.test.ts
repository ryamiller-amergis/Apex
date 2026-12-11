import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const mockLimit = jest.fn();
jest.mock('../db/drizzle', () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: () => ({
            limit: mockLimit,
          }),
        }),
      }),
    }),
  },
}));

import {
  PLAYBOOK_INTAKE_MAX_FILES,
  PlaybookExportArtifactIntegrityError,
  PlaybookExportArtifactNotFoundError,
  PlaybookFileInputError,
  resolvePlaybookStepExportArtifact,
  stagePlaybookIntakeFiles,
} from '../services/playbookFileService';

describe('playbookFileService', () => {
  let tmpDir: string;

  beforeEach(async () => {
    mockLimit.mockReset();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'apex-playbook-files-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  describe('stagePlaybookIntakeFiles', () => {
    it('stages allowed solicitation files and returns ingest-ready paths and digests', async () => {
      const pdfBytes = Buffer.from('%PDF-1.4 sample solicitation');
      const xlsxBytes = Buffer.from('PK\x03\x04 sample spreadsheet');

      const result = await stagePlaybookIntakeFiles({
        project: 'Proposals',
        dataRoot: tmpDir,
        files: [
          { originalName: '../../DPH_RFP_2026_005.pdf', buffer: pdfBytes, mimeType: 'application/pdf' },
          { originalName: 'Pricing Table.xlsx', buffer: xlsxBytes },
        ],
      });

      expect(result.uploadBatchId).toBeTruthy();
      expect(result.files).toHaveLength(2);
      expect(result.files[0].label).toBe('DPH_RFP_2026_005.pdf');
      expect(result.files[0].mimeType).toBe('application/pdf');
      expect(result.files[0].sizeBytes).toBe(pdfBytes.byteLength);
      expect(result.files[0].sha256).toBe(createHash('sha256').update(pdfBytes).digest('hex'));
      // Ensures path traversal is neutralized inside tmpDir
      expect(path.resolve(result.files[0].path).startsWith(path.resolve(tmpDir))).toBe(true);
      expect(await fs.readFile(result.files[0].path)).toEqual(pdfBytes);

      expect(result.files[1].label).toBe('Pricing Table.xlsx');
      expect(result.files[1].mimeType).toBe(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      expect(await fs.readFile(result.files[1].path)).toEqual(xlsxBytes);
    });

    it('rejects unsupported file extensions, empty lists, and oversized batches', async () => {
      await expect(
        stagePlaybookIntakeFiles({ project: 'Proposals', dataRoot: tmpDir, files: [] }),
      ).rejects.toThrow(PlaybookFileInputError);

      await expect(
        stagePlaybookIntakeFiles({
          project: 'Proposals',
          dataRoot: tmpDir,
          files: [{ originalName: 'payload.exe', buffer: Buffer.from('MZ') }],
        }),
      ).rejects.toThrow(/Unsupported file type/);

      await expect(
        stagePlaybookIntakeFiles({
          project: 'Proposals',
          dataRoot: tmpDir,
          files: [{ originalName: 'empty.pdf', buffer: Buffer.alloc(0) }],
        }),
      ).rejects.toThrow(/is empty/);

      const tooMany = Array.from({ length: PLAYBOOK_INTAKE_MAX_FILES + 1 }, (_, i) => ({
        originalName: `doc-${i}.txt`,
        buffer: Buffer.from('hello'),
      }));
      await expect(
        stagePlaybookIntakeFiles({ project: 'Proposals', dataRoot: tmpDir, files: tooMany }),
      ).rejects.toThrow(PlaybookFileInputError);
    });
  });

  describe('resolvePlaybookStepExportArtifact', () => {
    it('loads and verifies an exported XLSX deliverable with matching SHA-256', async () => {
      const content = Buffer.from('PK\x03\x04verified-xlsx-bytes');
      const sha256 = createHash('sha256').update(content).digest('hex');
      const filePath = path.join(tmpDir, 'DPH_Bid_Scorecard.xlsx');
      await fs.writeFile(filePath, content);

      mockLimit.mockResolvedValue([
        {
          stepId: 'export_scorecard',
          stepType: 'export-template',
          status: 'completed',
          outputInline: {
            fileName: 'DPH_Bid_Scorecard.xlsx',
            format: 'xlsx',
            outputPath: filePath,
            sizeBytes: content.byteLength,
            sha256,
          },
          outputBlobRef: null,
        },
      ]);

      const artifact = await resolvePlaybookStepExportArtifact({
        project: 'Proposals',
        runId: 'run-1',
        stepRunId: 'step-run-1',
      });

      expect(artifact.fileName).toBe('DPH_Bid_Scorecard.xlsx');
      expect(artifact.format).toBe('xlsx');
      expect(artifact.contentType).toBe(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      expect(artifact.buffer).toEqual(content);
    });

    it('rejects modified files with PlaybookExportArtifactIntegrityError', async () => {
      const filePath = path.join(tmpDir, 'Qual_Sheet.docx');
      await fs.writeFile(filePath, Buffer.from('tampered-bytes'));

      mockLimit.mockResolvedValue([
        {
          stepId: 'export_qual',
          stepType: 'export-template',
          status: 'completed',
          outputInline: {
            fileName: 'Qual_Sheet.docx',
            format: 'docx',
            outputPath: filePath,
            sizeBytes: 14,
            sha256: '0'.repeat(64),
          },
          outputBlobRef: null,
        },
      ]);

      await expect(
        resolvePlaybookStepExportArtifact({
          project: 'Proposals',
          runId: 'run-1',
          stepRunId: 'step-run-2',
        }),
      ).rejects.toThrow(PlaybookExportArtifactIntegrityError);
    });

    it('throws PlaybookExportArtifactNotFoundError for missing or non-export steps', async () => {
      mockLimit.mockResolvedValue([]);
      await expect(
        resolvePlaybookStepExportArtifact({
          project: 'Proposals',
          runId: 'run-1',
          stepRunId: 'missing',
        }),
      ).rejects.toThrow(PlaybookExportArtifactNotFoundError);

      mockLimit.mockResolvedValue([
        {
          stepId: 'notify',
          stepType: 'notify',
          status: 'completed',
          outputInline: {},
          outputBlobRef: null,
        },
      ]);
      await expect(
        resolvePlaybookStepExportArtifact({
          project: 'Proposals',
          runId: 'run-1',
          stepRunId: 'notify-run',
        }),
      ).rejects.toThrow(PlaybookExportArtifactNotFoundError);
    });
  });
});
