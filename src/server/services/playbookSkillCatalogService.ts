/**
 * Skills an Agent task step can name, from the Apex foundation and the vendored engineering kit.
 * A capability list is optional and only adds extras such
 * as Azure CLI. An unknown capability name stays unavailable.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PlaybookSkillOption } from '../../shared/types/playbook';
import {
  parsePlaybookSkillCapabilities,
  PlaybookExecutionCapabilityError,
} from './playbookExecutionCapabilityService';
import { declaredSkillType } from './playbookSkillFrontmatter';

const FOUNDATION = 'foundation-skills/foundation';
const ENGINEERING_KIT = 'agent-skills/skills';
const KIT_ADAPTERS = 'agent-skills/apex';
/** Moved into a project library. Still on disk so already published Playbooks can read it. */
const HIDDEN_FROM_BASE = new Set(['maxview-incident-investigation']);
const CACHE_TTL_MS = 60 * 1000;

/** Where a deployed or local process may find a packaged skill directory. */
export async function resolvePlaybookSkillsDir(directory = FOUNDATION): Promise<string | null> {
  const candidates = [
    path.resolve(process.cwd(), directory),
    path.resolve(__dirname, '..', '..', '..', directory),
    path.resolve(__dirname, '..', '..', directory),
  ];
  for (const candidate of candidates) {
    try {
      if ((await fs.stat(candidate)).isDirectory()) return candidate;
    } catch {
      // This layout does not have the folder. Try the next one.
    }
  }
  return null;
}

let cache: { expiresAt: number; skills: PlaybookSkillOption[] } | null = null;

function frontmatterValue(frontmatter: string, key: string): string {
  const lines = frontmatter.split(/\r?\n/);
  const index = lines.findIndex((line) => line.startsWith(`${key}:`));
  if (index === -1) return '';
  const inline = lines[index].slice(key.length + 1).trim();
  if (inline && inline !== '>' && inline !== '|' && inline !== '>-' && inline !== '|-') {
    return inline.replace(/^['"]|['"]$/g, '');
  }
  const continuation: string[] = [];
  for (const line of lines.slice(index + 1)) {
    if (!/^\s+\S/.test(line)) break;
    continuation.push(line.trim());
  }
  return continuation.join(' ');
}

export function describePlaybookSkill(relativePath: string, content: string): PlaybookSkillOption {
  const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
  const folder = path.basename(path.dirname(relativePath));
  let capabilities: string[] | null = null;
  let unavailableReason: string | undefined;
  try {
    capabilities = parsePlaybookSkillCapabilities(content);
  } catch (error) {
    if (!(error instanceof PlaybookExecutionCapabilityError)) throw error;
    unavailableReason = error.message;
  }
  return {
    path: relativePath,
    name: frontmatterValue(frontmatter, 'name') || folder,
    description: frontmatterValue(frontmatter, 'description'),
    capabilities,
    runnable: unavailableReason === undefined,
    group: 'base',
    skillType: declaredSkillType(content),
    ...(unavailableReason ? { unavailableReason } : {}),
  };
}

async function skillsFrom(directory: string): Promise<PlaybookSkillOption[]> {
  const root = await resolvePlaybookSkillsDir(directory);
  if (!root) return [];
  let entries: string[] = [];
  try {
    entries = (await fs.readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !HIDDEN_FROM_BASE.has(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  const skills: PlaybookSkillOption[] = [];
  for (const folder of entries) {
    const relativePath = `${directory}/${folder}/SKILL.md`;
    try {
      const content = await fs.readFile(path.join(root, folder, 'SKILL.md'), 'utf8');
      skills.push(describePlaybookSkill(relativePath, content));
    } catch {
      // A folder without SKILL.md is not a Skill.
    }
  }
  return skills;
}

export async function listPlaybookSkillOptions(): Promise<PlaybookSkillOption[]> {
  if (cache && cache.expiresAt > Date.now()) return cache.skills;
  const skills = (await Promise.all([FOUNDATION, ENGINEERING_KIT, KIT_ADAPTERS].map(skillsFrom))).flat();
  skills.sort((a, b) => Number(b.runnable) - Number(a.runnable) || a.name.localeCompare(b.name));
  cache = { expiresAt: Date.now() + CACHE_TTL_MS, skills };
  return skills;
}
