/**
 * An Agent task is one step type (`cursor-agent`). The node can select a mode for an upstream
 * Skill without changing its source. With no override, the Skill's frontmatter decides:
 *
 * - `interactive` in the Skill's frontmatter: the step chats with an assignee and resumes only
 *   when that person approves a result, or hands it to a named approval gate.
 * - anything else, including no declaration and no Skill: the agent runs on its own and the step
 *   resumes when the run ends.
 *
 * The node config and Skill bytes are both pinned by the published Playbook.
 */
import type { PlaybookGraph } from '../../shared/types/playbook';
import {
  agentTaskModeForSkillType,
  type AgentTaskMode,
} from '../../shared/utils/playbookAgentTask';
import { PlaybookGraphNodeRuleError } from './playbookGuardService';
import { declaredSkillType, parsePlaybookSkillFrontmatter } from './playbookSkillFrontmatter';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const AUTONOMOUS_MAX_DEADLINE_MS = HOUR_MS;
const INTERACTIVE_MIN_DEADLINE_MS = HOUR_MS;
const INTERACTIVE_MAX_DEADLINE_MS = 14 * DAY_MS;

/** The mode a Skill's text selects. Unreadable frontmatter runs on its own, as no declaration does. */
export function agentTaskModeOfSkill(skillContent: string, configuredMode?: unknown): AgentTaskMode {
  if (configuredMode === 'interactive' || configuredMode === 'autonomous') return configuredMode;
  return agentTaskModeForSkillType(declaredSkillType(skillContent));
}

/** The outcome-bearing kind a Skill declares, or null. Used to check an interactive proposal. */
export function agentTaskOutputKind(skillContent: string): string | null {
  try {
    return parsePlaybookSkillFrontmatter(skillContent).outputKind;
  } catch {
    return null;
  }
}

/** Throws when a node's config does not fit the mode its Skill selects. */
export function assertAgentTaskConfigForMode(
  nodeId: string,
  config: Record<string, unknown> | undefined,
  mode: AgentTaskMode,
): void {
  const deadline = config?.deadlineMs;
  const handoff = config?.handoffToGate !== undefined;
  const initiatorReviews = config?.reviewByInitiator === true;
  if (handoff && mode !== 'interactive') {
    throw new PlaybookGraphNodeRuleError(nodeId, `Agent task "${nodeId}" needs an interactive Skill to hand off a proposal.`);
  }
  if (initiatorReviews && mode !== 'interactive') {
    throw new PlaybookGraphNodeRuleError(nodeId, `Agent task "${nodeId}" needs interactive mode for review by the run initiator.`);
  }
  if (mode === 'interactive') {
    const hasAssignee = [config?.assigneeUserId, config?.assigneeEmail]
      .some((value) => typeof value === 'string' && value.trim().length > 0);
    if ((handoff || initiatorReviews) && (config?.assigneeUserId !== undefined || config?.assigneeEmail !== undefined)) {
      throw new PlaybookGraphNodeRuleError(nodeId, `Agent task "${nodeId}" chats with the run initiator. Remove the static assignee.`);
    }
    if (!handoff && !initiatorReviews && !hasAssignee) {
      throw new PlaybookGraphNodeRuleError(
        nodeId,
        `Agent task "${nodeId}" uses an interactive Skill, so it needs an assignee to chat with the agent and approve its result.`,
      );
    }
    if (
      typeof deadline === 'number'
      && (deadline < INTERACTIVE_MIN_DEADLINE_MS || deadline > INTERACTIVE_MAX_DEADLINE_MS)
    ) {
      throw new PlaybookGraphNodeRuleError(
        nodeId,
        `Agent task "${nodeId}" uses an interactive Skill, so its deadline must be from 1 hour through 14 days.`,
      );
    }
    return;
  }
  if (typeof deadline === 'number' && deadline > AUTONOMOUS_MAX_DEADLINE_MS) {
    throw new PlaybookGraphNodeRuleError(
      nodeId,
      `Agent task "${nodeId}" runs on its own, so its deadline cannot exceed 60 minutes. ` +
        'Pick an interactive Skill for a longer wait, or shorten the deadline.',
    );
  }
}

export function assertAgentTaskHandoffTarget(graph: PlaybookGraph | undefined, nodeId: string, gateId: unknown): void {
  const edges = graph?.edges.filter(edge => edge.from === nodeId);
  if (edges?.length !== 1 || edges[0].condition !== undefined || edges[0].to !== gateId
    || !graph?.nodes.some(target => target.id === gateId && target.stepType === 'approval-gate')) {
    throw new PlaybookGraphNodeRuleError(nodeId, `Agent task "${nodeId}" must have one unconditional connection directly to its specified approval gate.`);
  }
}

/** Publish check: every Agent task's config fits the mode its pinned Skill selects. */
export function assertAgentTasksFitTheirSkills(
  graph: PlaybookGraph,
  modes: ReadonlyArray<{ nodeId: string; mode: AgentTaskMode }>,
): void {
  const modeByNode = new Map(modes.map(({ nodeId, mode }) => [nodeId, mode]));
  for (const node of graph.nodes) {
    const gateId = node.config?.handoffToGate;
    if (node.stepType !== 'cursor-agent') {
      if (gateId !== undefined) throw new PlaybookGraphNodeRuleError(node.id, 'Only an interactive Agent task can use handoffToGate.');
      continue;
    }
    assertAgentTaskConfigForMode(node.id, node.config, modeByNode.get(node.id) ?? 'autonomous');
    if (gateId !== undefined) assertAgentTaskHandoffTarget(graph, node.id, gateId);
  }
}
