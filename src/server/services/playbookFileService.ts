/**
 * File staging for manual `ingest-documents` Playbook runs and authenticated download of
 * `export-template` deliverables (.docx / .xlsx).
 *
 * Files are stored under `resolveDataRoot()` so they work identically locally (`<cwd>/data/...`)
 * and on Azure App Service (`/home/data/ai-pilot/...`) without extra infrastructure setup.
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { playbookRuns, playbookStepRuns } from '../db/schema';
import { resolveDataRoot } from '../utils/dataDir';
import {
  createPlaybookStepOutputStore,
  PlaybookStepOutputVerificationError,
} from './playbookStepOutputStore';
import type { PlaybookStepOutputEnvelope } from '../../shared/types/playbook';

export const PLAYBOOK_INTAKE_MAX_FILES = 10;
export const PLAYBOOK_INTAKE_MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MB

export const PLAYBOOK_INTAKE_ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.xlsx',
  '.txt',
  '.md',
  '.csv',
  '.json',
]);

const MIME_BY_EXTENSION: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const EXPORT_MIME_BY_FORMAT: Record<'docx' | 'xlsx', string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export class PlaybookFileInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlaybookFileInputError';
  }
}

export class PlaybookExportArtifactNotFoundError extends Error {
  constructor(message = 'No exported file was found for this Playbook step.') {
    super(message);
    this.name = 'PlaybookExportArtifactNotFoundError';
  }
}

export class PlaybookExportArtifactIntegrityError extends Error {
  constructor(message = 'Exported file failed integrity verification.') {
    super(message);
    this.name = 'PlaybookExportArtifactIntegrityError';
  }
}

export interface StagedPlaybookIntakeFile {
  /** Absolute file path passed directly to `ingest-documents` (`${input.files}`). */
  path: string;
  /** Original sanitized file name shown in citations and run summaries. */
  label: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

export interface StagePlaybookIntakeResult {
  uploadBatchId: string;
  files: StagedPlaybookIntakeFile[];
}

export interface PlaybookExportArtifactDownload {
  fileName: string;
  format: 'docx' | 'xlsx';
  contentType: string;
  sizeBytes: number;
  sha256: string;
  buffer: Buffer;
}

function safeSegment(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '');
  return cleaned || fallback;
}

function sanitizeOriginalFileName(raw: string): string {
  const base = path.basename(raw.trim());
  const cleaned = base.replace(/[^A-Za-z0-9._ -]/g, '_').replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.startsWith('.')) {
    throw new PlaybookFileInputError(`Invalid file name "${raw}".`);
  }
  return cleaned;
}

export async function stagePlaybookIntakeFiles(input: {
  project: string;
  files: ReadonlyArray<{
    originalName: string;
    buffer: Buffer;
    mimeType?: string;
  }>;
  dataRoot?: string;
}): Promise<StagePlaybookIntakeResult> {
  if (!input.project.trim()) {
    throw new PlaybookFileInputError('Project is required.');
  }
  if (!Array.isArray(input.files) || input.files.length === 0) {
    throw new PlaybookFileInputError('Upload at least one file.');
  }
  if (input.files.length > PLAYBOOK_INTAKE_MAX_FILES) {
    throw new PlaybookFileInputError(
      `At most ${PLAYBOOK_INTAKE_MAX_FILES} files can be uploaded per run.`
    );
  }

  const uploadBatchId = randomUUID();
  const root = input.dataRoot ?? resolveDataRoot();
  const batchDir = path.join(
    root,
    'playbook-intake-files',
    safeSegment(input.project, 'project'),
    uploadBatchId,
  );
  await fs.mkdir(batchDir, { recursive: true });

  const staged: StagedPlaybookIntakeFile[] = [];
  for (let i = 0; i < input.files.length; i += 1) {
    const file = input.files[i];
    if (!Buffer.isBuffer(file.buffer) || file.buffer.byteLength === 0) {
      throw new PlaybookFileInputError(`"${file.originalName}" is empty.`);
    }
    if (file.buffer.byteLength > PLAYBOOK_INTAKE_MAX_FILE_BYTES) {
      throw new PlaybookFileInputError(
        `"${file.originalName}" exceeds the ${Math.round(PLAYBOOK_INTAKE_MAX_FILE_BYTES / (1024 * 1024))} MB limit.`
      );
    }

    const label = sanitizeOriginalFileName(file.originalName);
    const ext = path.extname(label).toLowerCase();
    if (!PLAYBOOK_INTAKE_ALLOWED_EXTENSIONS.has(ext)) {
      throw new PlaybookFileInputError(
        `Unsupported file type "${ext || 'unknown'}" for "${label}". ` +
          `Allowed types: ${[...PLAYBOOK_INTAKE_ALLOWED_EXTENSIONS].join(', ')}.`
      );
    }

    const diskName = `${String(i + 1).padStart(2, '0')}-${safeSegment(label, `file${ext}`)}`;
    const targetPath = path.join(batchDir, diskName);
    await fs.writeFile(targetPath, file.buffer);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');

    staged.push({
      path: targetPath,
      label,
      mimeType: MIME_BY_EXTENSION[ext] ?? file.mimeType ?? 'application/octet-stream',
      sizeBytes: file.buffer.byteLength,
      sha256,
    });
  }

  return { uploadBatchId, files: staged };
}

export async function resolvePlaybookStepExportArtifact(input: {
  project: string;
  runId: string;
  stepRunId: string;
}): Promise<PlaybookExportArtifactDownload> {
  const [row] = await db
    .select({
      stepId: playbookStepRuns.stepId,
      stepType: playbookStepRuns.stepType,
      status: playbookStepRuns.status,
      outputInline: playbookStepRuns.outputInline,
      outputBlobRef: playbookStepRuns.outputBlobRef,
    })
    .from(playbookStepRuns)
    .innerJoin(playbookRuns, eq(playbookStepRuns.runId, playbookRuns.id))
    .where(
      and(
        eq(playbookRuns.id, input.runId),
        eq(playbookRuns.project, input.project),
        eq(playbookStepRuns.id, input.stepRunId),
      )
    )
    .limit(1);

  if (!row || row.stepType !== 'export-template' || row.status !== 'completed') {
    throw new PlaybookExportArtifactNotFoundError();
  }

  let output = (row.outputInline ?? {}) as Record<string, unknown>;
  if (row.outputBlobRef) {
    let envelope: PlaybookStepOutputEnvelope;
    try {
      envelope = await createPlaybookStepOutputStore().load(row.outputBlobRef);
    } catch (error) {
      if (error instanceof PlaybookStepOutputVerificationError) {
        throw new PlaybookExportArtifactIntegrityError();
      }
      throw error;
    }
    if (
      envelope.project !== input.project
      || envelope.runId !== input.runId
      || envelope.stepRunId !== input.stepRunId
      || envelope.stepId !== row.stepId
    ) {
      throw new PlaybookExportArtifactIntegrityError();
    }
    output = envelope.output;
  }

  const outputPath = typeof output.outputPath === 'string' ? output.outputPath : '';
  const fileName = typeof output.fileName === 'string' ? path.basename(output.fileName) : '';
  const format = output.format === 'docx' || output.format === 'xlsx' ? output.format : null;
  const expectedSha256 = typeof output.sha256 === 'string' ? output.sha256 : '';

  if (!outputPath || !fileName || !format || !expectedSha256) {
    throw new PlaybookExportArtifactNotFoundError();
  }

  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(outputPath);
  } catch {
    throw new PlaybookExportArtifactNotFoundError(
      `Exported file "${fileName}" is no longer available on disk.`
    );
  }
  if (!stat.isFile()) {
    throw new PlaybookExportArtifactNotFoundError();
  }

  const buffer = await fs.readFile(outputPath);
  const actualSha256 = createHash('sha256').update(buffer).digest('hex');
  if (actualSha256 !== expectedSha256) {
    throw new PlaybookExportArtifactIntegrityError(
      `Exported file "${fileName}" failed SHA-256 verification.`
    );
  }

  return {
    fileName,
    format,
    contentType: EXPORT_MIME_BY_FORMAT[format],
    sizeBytes: buffer.byteLength,
    sha256: actualSha256,
    buffer,
  };
}
