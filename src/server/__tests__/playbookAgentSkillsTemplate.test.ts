jest.mock('../db/drizzle', () => ({ db: {} }));

import { getShippedPlaybookTemplate } from '../services/playbookTemplateCatalogService';
import { assertGraphWithinGuards, collectGraphIssues, findUngatedLeavesApexSteps } from '../services/playbookGuardService';
import { resolvePlaybookBindings } from '../services/playbookBindingResolver';
import { loadPlaybookSkillContent, resolvePlaybookGraphAgentPolicies } from '../services/playbookExecutionCapabilityService';
import { assertAgentTasksFitTheirSkills } from '../services/playbookAgentTaskMode';
import { GITHUB_ISSUES_KIND, parseGitHubIssueProposal } from '../services/githubIssueProposal';
import { DELIVERY_DOCUMENTS_KIND } from '../services/playbookDeliveryDocuments';
import { checkInteractiveProposal, handoffProposalOutput } from '../services/playbookSteps/interactiveProposal';
import { splitProposalMarker } from '../services/playbookSteps/proposalMarker';
import { listPlaybookSkillOptions } from '../services/playbookSkillCatalogService';
import { parseStepInput } from '../services/playbookSteps/descriptorValidation';

const template = getShippedPlaybookTemplate('agent-skills-to-pr')!;
const { graph } = template;
const proposal = JSON.stringify({ title: 'Export releases', body: 'Export only matching releases.', children: [] });
const context = {
  input: {},
  steps: {
    intake: { output: proposal },
    issues: { issueNumber: 23, issueUrl: 'https://github.com/acme/apex/issues/23', issueLinks: 'Primary #23: Export releases — https://github.com/acme/apex/issues/23' },
    spec: { output: JSON.stringify({ files: [{ path: 'spec/SPEC-export-releases.md', markdown: '# Acceptance criteria' }] }) },
    plan: { output: JSON.stringify({ files: [{ path: 'tasks/release-plan.md', markdown: '# Implementation plan' }] }) },
    qa: { output: 'QA plan: verify persistence after reload' },
    approve: { decision: 'approved', note: 'Keep existing URLs' },
    deliver: { pullRequestUrl: 'https://github.com/acme/apex/pull/42' },
    'pr-evidence': { result: '{"headSha":"reviewed-commit","diff":"actual-diff"}', truncated: true },
  },
};

function bind(id: string, data = context) {
  const node = graph.nodes.find((entry) => entry.id === id)!;
  return parseStepInput(node.stepType, resolvePlaybookBindings(node.config!, data));
}

describe('Agent Skills: Requirement to PR', () => {
  it('needs no launch form and gates external writes on approval, not just a completed review', () => {
    expect(template.templateVersion).toBe(5);
    expect(template.runInputSchema).toBeUndefined();
    expect(JSON.stringify(graph)).not.toContain('${input.');
    expect(collectGraphIssues(graph)).toEqual([]);
    expect(() => assertGraphWithinGuards(graph)).not.toThrow();
    expect(graph.edges.map(({ from, to }) => `${from}:${to}`)).toEqual([
      'intake:approve', 'approve:decision', 'decision:issues', 'decision:declined',
      'issues:spec', 'spec:plan', 'plan:qa', 'qa:deliver',
      'deliver:pr-created', 'pr-created:pr-evidence', 'pr-created:no-pr',
      'pr-evidence:pr-review', 'pr-review:report',
    ]);
    expect(bind('decision')).toMatchObject({
      condition: { sourceStepId: 'approve', field: 'decision', operator: 'eq', value: 'approved' },
      whenTrue: 'file', whenFalse: 'stop',
    });
    for (const id of ['spec', 'plan']) {
      expect(bind(id)).toMatchObject({
        agentMode: 'interactive', reviewByInitiator: true, proposalKind: DELIVERY_DOCUMENTS_KIND,
      });
    }
    expect(findUngatedLeavesApexSteps({
      ...graph, edges: [...graph.edges, { from: 'intake', to: 'issues' }, { from: 'intake', to: 'deliver' }],
    })).toEqual(['issues', 'deliver']);
  });

  it('files the reviewed proposal and uses the identifiers returned by GitHub', () => {
    expect(bind('intake')).toMatchObject({ handoffToGate: 'approve', proposalKind: GITHUB_ISSUES_KIND });
    expect(bind('issues')).toEqual({ integration: 'github', operation: 'create-issue-set', parameters: { proposal } });
    expect(bind('spec').prompt).toContain(proposal);
    expect(bind('spec').prompt).toContain(context.steps.issues.issueLinks);
    expect(bind('spec').prompt).toContain('delta spec: link the original');
    expect(bind('plan').prompt).toContain(context.steps.spec.output);
    const qa = bind('qa');
    expect(qa).toMatchObject({ agentMode: 'autonomous', mcpProfile: 'repository-read-only' });
    for (const text of [context.steps.spec.output, context.steps.plan.output, 'real-database tests', 'focused Playwright test']) {
      expect(qa.prompt).toContain(text);
    }
    const delivery = bind('deliver');
    expect(delivery).toMatchObject({
      source: 'github-issue', issueNumber: 23, issueUrl: context.steps.issues.issueUrl,
      specification: context.steps.spec.output, implementationPlan: context.steps.plan.output,
    });
    for (const text of [
      context.steps.qa.output, context.steps.issues.issueLinks, 'Link the filed issues and approved documents',
      'Run required automated checks', 'Do not substitute claims or manual QA', 'review the diff',
    ]) {
      expect(delivery.prompt).toContain(text);
    }
    expect(bind('report').body).toContain(context.steps.deliver.pullRequestUrl);
  });

  it('passes revision-specific evidence to a separate read-only PR review', () => {
    expect(bind('pr-created')).toMatchObject({
      condition: { sourceStepId: 'deliver', field: 'pullRequestUrl', operator: 'exists' },
      whenTrue: 'review', whenFalse: 'no-pr',
    });
    expect(bind('pr-evidence')).toEqual({
      integration: 'github', operation: 'get-pull-request-review-input',
      parameters: {
        pullRequestUrl: context.steps.deliver.pullRequestUrl,
        specification: context.steps.spec.output, implementationPlan: context.steps.plan.output,
      },
    });
    const review = bind('pr-review');
    expect(review.skillPath).toBe('agent-skills/skills/code-review-and-quality/SKILL.md');
    expect(review).toMatchObject({ agentMode: 'autonomous', mcpProfile: 'repository-read-only' });
    for (const text of [
      context.steps.deliver.pullRequestUrl, context.steps['pr-evidence'].result,
      'connector truncated: true', context.steps.spec.output, context.steps.qa.output,
      'Do not edit code, post to GitHub, approve, or merge.',
    ]) expect(review.prompt).toContain(text);
  });

  it('publishes with upstream skills and no Skill picker during intake', async () => {
    const policies = await resolvePlaybookGraphAgentPolicies({ graph, enforce: true, repository: 'acme/apex', provider: 'github' });
    expect(() => assertAgentTasksFitTheirSkills(graph, policies)).not.toThrow();
    expect(Object.fromEntries(policies.map(({ nodeId, mode }) => [nodeId, mode]))).toEqual({
      intake: 'interactive', spec: 'interactive', plan: 'interactive', qa: 'autonomous', 'pr-review': 'autonomous',
    });
    const intake = bind('intake');
    expect(intake.skillPath).toBe('agent-skills/skills/using-agent-skills/SKILL.md');
    expect(intake.prompt).toContain('never ask me to choose a skill');
    expect(intake.prompt).toContain('if the request is concrete, do not force an interview');
    const readSkills = graph.nodes.filter(({ stepType }) => stepType === 'cursor-agent');
    const routingSkills = String(intake.prompt).match(/agent-skills\/skills\/[\w-]+\/SKILL\.md/g);
    expect(routingSkills).toEqual(['interview-me', 'idea-refine'].map((skill) => `agent-skills/skills/${skill}/SKILL.md`));
    const paths = [...readSkills.map(({ config }) => String(config?.skillPath)), ...routingSkills!];
    const options = await listPlaybookSkillOptions();
    for (const path of paths) {
      expect(options).toContainEqual(expect.objectContaining({ path, runnable: true, skillType: null }));
      await expect(loadPlaybookSkillContent(path)).resolves.toContain(`name: ${path.split('/')[2]}`);
    }
    // Earlier drafts using these upstream skills without an agentMode override remain autonomous
    // and publishable without a static assignee.
    const legacyDraft = {
      nodes: [
        { id: 'spec', stepType: 'cursor-agent', config: { skillPath: 'agent-skills/skills/spec-driven-development/SKILL.md', mcpProfile: 'repository-read-only', prompt: 'Draft spec.' } },
        { id: 'plan', stepType: 'cursor-agent', config: { skillPath: 'agent-skills/skills/planning-and-task-breakdown/SKILL.md', mcpProfile: 'repository-read-only', prompt: 'Draft plan.' } },
        { id: 'qa', stepType: 'cursor-agent', config: { skillPath: 'agent-skills/skills/test-driven-development/SKILL.md', mcpProfile: 'repository-read-only', prompt: 'Draft QA.' } },
        { id: 'pr-review', stepType: 'cursor-agent', config: { skillPath: 'agent-skills/skills/code-review-and-quality/SKILL.md', mcpProfile: 'repository-read-only', prompt: 'Review PR.' } },
      ],
      edges: [],
    };
    const legacyPolicies = await resolvePlaybookGraphAgentPolicies({ graph: legacyDraft, enforce: true, repository: 'acme/apex', provider: 'github' });
    expect(legacyPolicies.map(({ mode }) => mode)).toEqual(['autonomous', 'autonomous', 'autonomous', 'autonomous']);
    expect(() => assertAgentTasksFitTheirSkills(legacyDraft, legacyPolicies)).not.toThrow();
  });

  it('validates issue drafts and preserves the exact documents used for review and delivery', () => {
    const { marked, text } = splitProposalMarker(`\`\`\`json\n${proposal}\n\`\`\`\nREADY FOR APPROVAL`);
    expect(marked).toBe(true);
    const kind = String(bind('intake').proposalKind);
    expect(checkInteractiveProposal({ text, kind })).toEqual({ ok: true });
    expect(parseGitHubIssueProposal(handoffProposalOutput(text, kind).output)).toHaveLength(1);
    expect(checkInteractiveProposal({ text: '```json\n{"title":"Missing body"}\n```', kind })).toMatchObject({ ok: false });
    const spec = `Review this spec.\n\`\`\`json\n${context.steps.spec.output}\n\`\`\``;
    expect(checkInteractiveProposal({ text: spec, kind: DELIVERY_DOCUMENTS_KIND })).toEqual({ ok: true });
    expect(handoffProposalOutput(spec, DELIVERY_DOCUMENTS_KIND)).toEqual({
      output: context.steps.spec.output,
      reportMd: '**File: `spec/SPEC-export-releases.md`**\n\n# Acceptance criteria',
    });
    expect(checkInteractiveProposal({
      text: '```json\n{"files":[{"path":"../SPEC.md","markdown":"# Spec"}]}\n```', kind: DELIVERY_DOCUMENTS_KIND,
    })).toMatchObject({ ok: false });
  });
});
