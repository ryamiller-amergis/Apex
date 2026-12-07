import { eq } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { projectCloudAgentDelivery } from '../db/schema';
import { resolveDevelopmentSettings } from '../../shared/utils/developmentKickoff';
import { parseReviewerList } from './implementationDelivery';
import { getSkillConfig } from './projectSettingsService';

export interface CloudAgentDelivery {
  /** Branch the work is cut from and the pull request merges into. Null uses the skill branch. */
  targetBranch: string | null;
  /** Azure DevOps team or group names added as required reviewers. */
  requiredReviewers: string[];
}

const EMPTY_DELIVERY: CloudAgentDelivery = {
  targetBranch: null,
  requiredReviewers: [],
};

function fromRow(row: {
  targetBranch: string | null;
  requiredReviewers: string[] | null;
} | undefined): CloudAgentDelivery {
  if (!row) return EMPTY_DELIVERY;
  return {
    targetBranch: row.targetBranch?.trim() || null,
    requiredReviewers: parseReviewerList(row.requiredReviewers),
  };
}

export async function getCloudAgentDelivery(
  settingsId: string | null | undefined,
): Promise<CloudAgentDelivery> {
  if (!settingsId) return EMPTY_DELIVERY;
  const rows = await db
    .select({
      targetBranch: projectCloudAgentDelivery.targetBranch,
      requiredReviewers: projectCloudAgentDelivery.requiredReviewers,
    })
    .from(projectCloudAgentDelivery)
    .where(eq(projectCloudAgentDelivery.settingsId, settingsId))
    .limit(1);
  return fromRow(rows[0]);
}

export const CLOUD_AGENT_SETUP_REASON =
  'Set the cloud agent merge branch and required reviewers in Project Settings first.';

/** Pin the exact default repository (including the owner for repo-only settings) at enqueue. */
export async function getGitHubIssueCloudTarget(project: string) {
  const config = await getSkillConfig(project);
  const slug = config?.skillRepo?.trim() ?? '';
  const parts = slug.includes('/') ? slug.split('/') : [process.env.GITHUB_ORG?.trim(), slug];
  if (config?.skillProvider !== 'github' || parts.length !== 2 ||
      !parts.every((part) => part && /^[\w.-]+$/.test(part) && part !== '.' && part !== '..')) {
    return { error: 'Set the project’s default GitHub repository (owner/repo) in Project Settings.' } as const;
  }
  const { targetBranch, requiredReviewers } = await getCloudAgentDelivery(config.id);
  if (!targetBranch) {
    return { error: 'Set the cloud agent merge branch for the default GitHub repository in Project Settings.' } as const;
  }
  // The setting names Azure DevOps groups, not GitHub identities. Our GitHub launch does not assign them.
  return { repository: parts.join('/'), targetBranch, requiredReviewers, development: resolveDevelopmentSettings(config) } as const;
}

/**
 * Why this project cannot use a Playbook Cloud agent step yet, or null when it can.
 * A Playbook PR needs a branch to merge into and people to review it.
 */
export async function cloudAgentPlaybookSetupGap(project: string, source?: 'github-issue' | 'palette'): Promise<string | null> {
  if (source === 'github-issue') {
    const target = await getGitHubIssueCloudTarget(project);
    return target.error ?? null;
  }
  const config = await getSkillConfig(project);
  const delivery = await getCloudAgentDelivery(config?.id);
  if (source === 'palette' && config?.skillProvider === 'github') {
    return delivery.targetBranch ? null : 'Set the cloud agent merge branch for the default GitHub repository in Project Settings.';
  }
  return delivery.targetBranch && delivery.requiredReviewers.length ? null : CLOUD_AGENT_SETUP_REASON;
}

export async function listCloudAgentDelivery(): Promise<Map<string, CloudAgentDelivery>> {
  try {
    const rows = await db
      .select({
        settingsId: projectCloudAgentDelivery.settingsId,
        targetBranch: projectCloudAgentDelivery.targetBranch,
        requiredReviewers: projectCloudAgentDelivery.requiredReviewers,
      })
      .from(projectCloudAgentDelivery);
    return new Map(rows.map((row) => [row.settingsId, fromRow(row)]));
  } catch (err) {
    console.warn(
      '[cloud-agent] pull request settings are unavailable',
      err instanceof Error ? err.message : String(err),
    );
    return new Map();
  }
}

export async function saveCloudAgentDelivery(
  settingsId: string,
  input: { targetBranch?: string | null; requiredReviewers?: unknown },
): Promise<CloudAgentDelivery> {
  const delivery: CloudAgentDelivery = {
    targetBranch: input.targetBranch?.trim() || null,
    requiredReviewers: parseReviewerList(input.requiredReviewers),
  };
  const now = new Date().toISOString();
  await db
    .insert(projectCloudAgentDelivery)
    .values({
      settingsId,
      targetBranch: delivery.targetBranch,
      requiredReviewers: delivery.requiredReviewers,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: projectCloudAgentDelivery.settingsId,
      set: {
        targetBranch: delivery.targetBranch,
        requiredReviewers: delivery.requiredReviewers,
        updatedAt: now,
      },
    });
  return delivery;
}
