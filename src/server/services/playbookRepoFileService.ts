/**
 * Resolves static Playbook step input files (such as `deterministic-verify` JSON rule packs
 * and `export-template` `.xlsx` templates) cleanly across local dev and Azure App Service:
 *
 * - Absolute paths are read directly from disk (staged run files, unit tests).
 * - Repo-relative paths (e.g. `checks/high-risk-patterns.json`, `templates/scorecard.xlsx`)
 *   are fetched from the project's configured Skill Repository (`project_skill_settings`)
 *   via `skillCatalogFacade.getSkillFileBuffer` — supporting both ADO (including cross-project
 *   `AdoProject/repoName`) and GitHub providers with zero local checkout dependency.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { getSkillConfig } from './projectSettingsService';
import { getSkillFileBuffer } from './skillCatalogFacade';

export class PlaybookRepoFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlaybookRepoFileError';
  }
}

function normalizeRelativeRepoPath(filePath: string): string {
  const trimmed = filePath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!trimmed) {
    throw new PlaybookRepoFileError('File path must not be empty.');
  }
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.some((seg) => seg === '..' || seg === '.')) {
    throw new PlaybookRepoFileError(
      `Relative repository path "${filePath}" must not contain "." or ".." segments.`
    );
  }
  return segments.join('/');
}

/**
 * Returns raw file bytes for either an absolute filesystem path or a path relative
 * to the project's configured Skill Repository.
 */
export async function readPlaybookProjectFile(
  project: string,
  filePath: string,
): Promise<Buffer> {
  const trimmed = filePath.trim();
  if (!trimmed) {
    throw new PlaybookRepoFileError('File path must not be empty.');
  }

  if (path.isAbsolute(trimmed)) {
    try {
      return await fs.readFile(trimmed);
    } catch (error) {
      throw new PlaybookRepoFileError(
        `Could not read file "${filePath}": ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  const normalizedRepoPath = normalizeRelativeRepoPath(trimmed);
  const skillConfig = await getSkillConfig(project);
  const skillRepo = skillConfig?.skillRepo?.trim();
  if (!skillRepo) {
    throw new PlaybookRepoFileError(
      `Project "${project}" has no Skill Repository configured to resolve relative path "${filePath}".`
    );
  }

  const provider = skillConfig?.skillProvider ?? 'ado';
  const branch = skillConfig?.skillBranch?.trim() || 'main';
  const repoPathForProvider = provider === 'ado' ? `/${normalizedRepoPath}` : normalizedRepoPath;

  try {
    return await getSkillFileBuffer(project, skillRepo, repoPathForProvider, branch, provider);
  } catch (error) {
    throw new PlaybookRepoFileError(
      `Could not load "${normalizedRepoPath}" from ${provider}:${skillRepo}@${branch}: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

export async function readPlaybookProjectTextFile(
  project: string,
  filePath: string,
): Promise<string> {
  const buffer = await readPlaybookProjectFile(project, filePath);
  return buffer.toString('utf8');
}
