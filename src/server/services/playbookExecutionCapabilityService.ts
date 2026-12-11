import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  PLAYBOOK_CAPABILITIES,
  type PlaybookAgentRunPolicy,
  type PlaybookCapability,
} from '../../shared/types/playbookExecutionCapability';
import { PLAYBOOK_SKILL_TOOL_IDS } from '../../shared/constants/playbookSkillTools';
import type { SkillProvider } from '../../shared/types/projectSettings';
import type { PlaybookGraph } from '../../shared/types/playbook';
import {
  PlaybookMcpCapabilityError,
  resolvePlaybookMcpCapability,
} from './playbookMcpCapabilityService';
import { bundleHashV1, type SkillBundleCompanion } from './playbookSkillBundle';
import type { AgentTaskMode } from '../../shared/utils/playbookAgentTask';
import { agentTaskModeOfSkill } from './playbookAgentTaskMode';
import { playbookStepNeedsAzureCli } from './cursorExecutionSpecification';
import {
  loadStoredProjectSkill,
  projectSkillVersionIdFromPath,
} from './playbookProjectSkillService';

const RESOLVER_VERSION = 1;
const CAPABILITY_LINE = /^playbook-capabilities:\s*\[([^\]]*)\]\s*$/m;

export class PlaybookExecutionCapabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlaybookExecutionCapabilityError';
  }
}

/** Declared capabilities, or null when the Skill does not list any. A missing list does not block a run. */
export function parsePlaybookSkillCapabilities(skillContent: string): PlaybookCapability[] | null {
  const frontmatter = skillContent.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const line = frontmatter?.[1].match(CAPABILITY_LINE);
  if (!line) return null;
  const capabilities = line[1]
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const unknown = capabilities.find(
    (capability) => !(PLAYBOOK_CAPABILITIES as readonly string[]).includes(capability)
  );
  if (unknown) {
    throw new PlaybookExecutionCapabilityError(
      `The Skill declares unknown Playbook capability "${unknown}".`
    );
  }
  return [...new Set(capabilities)] as PlaybookCapability[];
}

/** Graphs saved before the skill moved still name the old path. */
const MOVED_SKILL_PATHS: Record<string, string> = {
  '.cursor/skills/maxview-incident-investigation/SKILL.md':
    'foundation-skills/foundation/maxview-incident-investigation/SKILL.md',
  'playbook-skills/maxview-incident-investigation/SKILL.md':
    'foundation-skills/foundation/maxview-incident-investigation/SKILL.md',
};

/**
 * An Agent task with no Skill still runs under a pinned Skill, so the policy hash and the worker's
 * hash check work unchanged. This path names built-in text, not a file.
 */
export const PLAYBOOK_DEFAULT_SKILL_PATH = 'apex/playbook-agent-task/SKILL.md';
const PLAYBOOK_DEFAULT_SKILL_CONTENT = [
  '---',
  'name: playbook-agent-task',
  'description: Carry out the task in the Playbook step prompt.',
  '---',
  '',
  '# Playbook agent task',
  '',
  'Do the task described in the prompt. Read the repository when it helps.',
  'End with a clear reply that answers the prompt. Later steps read that reply as this step\'s output.',
  '',
].join('\n');

/** The Skill a step runs: the one it names, or the built-in default. */
export function playbookSkillPath(skillPath: string | undefined | null): string {
  return skillPath?.trim() || PLAYBOOK_DEFAULT_SKILL_PATH;
}

function isDefaultSkill(skillPath: string): boolean {
  return skillPath.replace(/^[/\\]+/, '').replace(/\\/g, '/') === PLAYBOOK_DEFAULT_SKILL_PATH;
}

function playbookContentRoots(): string[] {
  return [
    path.resolve(process.cwd()),
    path.resolve(__dirname, '..', '..', '..'),
    path.resolve(__dirname, '..', '..'),
  ];
}

export async function loadPlaybookSkillContent(skillPath: string): Promise<string> {
  const versionId = projectSkillVersionIdFromPath(skillPath);
  if (versionId) {
    const stored = await loadStoredProjectSkill(versionId);
    if (!stored) {
      throw new PlaybookExecutionCapabilityError(
        `The project skill "${skillPath}" could not be read to resolve its capability policy.`,
      );
    }
    return stored.content;
  }
  if (isDefaultSkill(skillPath)) return PLAYBOOK_DEFAULT_SKILL_CONTENT;
  const requested = skillPath.replace(/^[/\\]+/, '').replace(/\\/g, '/');
  const relativePath = MOVED_SKILL_PATHS[requested] ?? requested;
  const tried = new Set<string>();
  for (const root of playbookContentRoots()) {
    const absolutePath = path.resolve(root, relativePath);
    if (absolutePath !== root && !absolutePath.startsWith(`${root}${path.sep}`)) {
      throw new PlaybookExecutionCapabilityError('The Skill path leaves the Apex repository.');
    }
    if (tried.has(absolutePath)) continue;
    tried.add(absolutePath);
    try {
      return await fs.readFile(absolutePath, 'utf8');
    } catch {
      // This layout does not have the file. Try the next root.
    }
  }
  throw new PlaybookExecutionCapabilityError(
    `The Playbook Skill "${relativePath}" could not be read to resolve its capability policy.`
  );
}

const SKILL_COMPANION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.md$/;
const SKILL_COMPANION_MAX_BYTES = 200_000;

/** Markdown files that sit beside SKILL.md, such as a resource catalog. */
export async function loadPlaybookSkillCompanions(
  skillPath: string,
): Promise<Array<{ path: string; content: string }>> {
  const versionId = projectSkillVersionIdFromPath(skillPath);
  if (versionId) {
    const stored = await loadStoredProjectSkill(versionId);
    return (stored?.companions ?? []).map((companion) => ({
      path: companion.path,
      content: companion.content,
    }));
  }
  if (isDefaultSkill(skillPath)) return [];
  const requested = skillPath.replace(/^[/\\]+/, '').replace(/\\/g, '/');
  const relativePath = MOVED_SKILL_PATHS[requested] ?? requested;
  const directory = path.posix.dirname(relativePath);
  if (!directory || directory === '.' || directory.split('/').includes('..')) return [];

  for (const root of playbookContentRoots()) {
    const absoluteDir = path.resolve(root, directory);
    if (absoluteDir !== root && !absoluteDir.startsWith(`${root}${path.sep}`)) continue;
    let names: string[];
    try {
      names = await fs.readdir(absoluteDir);
    } catch {
      continue;
    }
    const companions: Array<{ path: string; content: string }> = [];
    for (const name of names.sort()) {
      if (name === 'SKILL.md' || !SKILL_COMPANION_NAME.test(name)) continue;
      const filePath = path.join(absoluteDir, name);
      const metadata = await fs.stat(filePath);
      if (!metadata.isFile() || metadata.size > SKILL_COMPANION_MAX_BYTES) continue;
      companions.push({ path: name, content: await fs.readFile(filePath, 'utf8') });
    }
    return companions;
  }
  return [];
}

export interface ResolvePlaybookAgentRunPolicyInput {
  nodeId: string;
  skillPath: string;
  skillContent: string;
  mcpProfile: string | undefined;
  readOnlyHandoff?: boolean;
  repository?: string;
  provider?: SkillProvider;
  groundedSha?: string;
  enforce: boolean;
  resolvedAt?: string;
  bundle?: { skillVersionId: string; companions: readonly SkillBundleCompanion[] };
}

export function resolvePlaybookAgentRunPolicy(
  input: ResolvePlaybookAgentRunPolicyInput
): PlaybookAgentRunPolicy {
  // Runtime compatibility for immutable pre-profile versions. New publication already requires an
  // explicit profile in assertCursorAgentsUseReadOnlyMcp.
  const executionProfile = input.mcpProfile ?? 'repository-read-only';
  const profile = resolvePlaybookMcpCapability(executionProfile);
  if (profile.mode !== 'read') {
    throw new PlaybookMcpCapabilityError(input.nodeId, executionProfile, profile.mode);
  }
  const declared = parsePlaybookSkillCapabilities(input.skillContent);
  const requested: PlaybookCapability[] = ['repository-read', 'network-read'];
  // A Skill gets a tool only when the tool catalog lists it and the Skill names it (azure-cli runs
  // Azure CLI in the worker shell). A capability outside the catalog, such as external-write, is
  // never granted from a Skill. The shell stays closed for a Skill with no capability list.
  for (const tool of PLAYBOOK_SKILL_TOOL_IDS) {
    if (declared?.includes(tool)) requested.push(tool);
  }

  const provider =
    input.provider === 'ado'
      ? 'azure-devops'
      : input.provider === 'github'
        ? 'github'
        : undefined;

  const policy: PlaybookAgentRunPolicy = {
    schemaVersion: 1,
    resolverVersion: RESOLVER_VERSION,
    executionProfile,
    capabilities: requested,
    skill: {
      path: input.skillPath.replace(/^[/\\]+/, ''),
      sha256: createHash('sha256').update(input.skillContent).digest('hex'),
    },
    ...(input.repository && provider
      ? {
          repository: {
            provider,
            repository: input.repository,
            ...(input.groundedSha ? { groundedSha: input.groundedSha } : {}),
          },
        }
      : {}),
    // The repository is exposed through native read tools. No live MCP endpoint is resolved by a
    // worker for this profile.
    mcpServers: [],
    localAgent: {
      cwdMode: 'scratch',
      allowBuiltinWrites: false,
      customTools: input.repository ? 'native-read-only' : 'none',
    },
    enforcement: input.enforce ? 'enforce' : 'observe',
    resolvedAt: input.resolvedAt ?? new Date().toISOString(),
    ...(input.bundle
      ? {
          bundleSha256: bundleHashV1({
            skillVersionId: input.bundle.skillVersionId,
            skillContent: input.skillContent,
            companions: input.bundle.companions,
          }),
        }
      : {}),
  };
  if (input.readOnlyHandoff && (
    policy.capabilities.some(cap => cap !== 'repository-read' && cap !== 'network-read')
    || playbookStepNeedsAzureCli({ skillPath: input.skillPath, playbookAgentPolicy: policy })
  )) {
    throw new PlaybookExecutionCapabilityError(`Agent task "${input.nodeId}" hands off to an approval gate and may only use read-only tools.`);
  }
  return policy;
}

export async function resolvePlaybookGraphAgentPolicies(input: {
  graph: PlaybookGraph;
  repository?: string;
  provider?: SkillProvider;
  enforce: boolean;
}): Promise<Array<{ nodeId: string; policy: PlaybookAgentRunPolicy; mode: AgentTaskMode }>> {
  const policies: Array<{ nodeId: string; policy: PlaybookAgentRunPolicy; mode: AgentTaskMode }> = [];
  for (const node of input.graph.nodes) {
    // Cloud-agent steps count toward the agent cap, but they do not load a repository Skill.
    if (node.stepType !== 'cursor-agent') continue;
    const skillPath = playbookSkillPath(
      typeof node.config?.skillPath === 'string' ? node.config.skillPath : undefined,
    );
    const versionId = projectSkillVersionIdFromPath(skillPath);
    const stored = versionId ? await loadStoredProjectSkill(versionId) : null;
    const skillContent = stored?.content ?? await loadPlaybookSkillContent(skillPath);
    policies.push({
      nodeId: node.id,
      mode: agentTaskModeOfSkill(skillContent, node.config?.agentMode),
      policy: resolvePlaybookAgentRunPolicy({
        nodeId: node.id,
        skillPath,
        skillContent,
        mcpProfile:
          typeof node.config?.mcpProfile === 'string' ? node.config.mcpProfile : undefined,
        readOnlyHandoff: node.config?.handoffToGate !== undefined || node.config?.reviewByInitiator === true,
        repository: input.repository,
        provider: input.provider,
        enforce: input.enforce,
        ...(stored && versionId
          ? { bundle: { skillVersionId: versionId, companions: stored.companions } }
          : {}),
      }),
    });
  }
  return policies;
}
