jest.mock('../db/drizzle', () => ({ db: {} }));

import { getShippedPlaybookTemplate } from '../services/playbookTemplateCatalogService';
import { assertGraphWithinGuards, collectGraphIssues, findUngatedLeavesApexSteps } from '../services/playbookGuardService';
import { resolvePlaybookBindings } from '../services/playbookBindingResolver';
import { loadPlaybookSkillContent, resolvePlaybookGraphAgentPolicies } from '../services/playbookExecutionCapabilityService';
import { assertAgentTasksFitTheirSkills } from '../services/playbookAgentTaskMode';
import { GITHUB_ISSUES_KIND, parseGitHubIssueProposal } from '../services/githubIssueProposal';
import { parsePlaybookSkillFrontmatter } from '../services/playbookSkillFrontmatter';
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
    spec: { output: 'spec/SPEC-export-releases.md\n\nAcceptance criteria' },
    plan: { output: 'Implementation plan' },
    qa: { output: 'QA plan: verify persistence after reload' },
    approve: { decision: 'approved', note: 'Keep existing URLs' },
    'spec-review': { decision: 'approved', note: 'Preserve the current filters' },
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
    expect(template.templateVersion).toBe(4);
    expect(template.runInputSchema).toBeUndefined();
    expect(JSON.stringify(graph)).not.toContain('${input.');
    expect(collectGraphIssues(graph)).toEqual([]);
    expect(() => assertGraphWithinGuards(graph)).not.toThrow();
    expect(graph.edges.map(({ from, to }) => `${from}:${to}`)).toEqual([
      'intake:approve', 'approve:decision', 'decision:issues', 'decision:declined',
      'issues:spec', 'spec:spec-review', 'spec-review:spec-decision',
      'spec-decision:plan', 'spec-decision:spec-declined', 'plan:qa', 'qa:deliver',
      'deliver:pr-created', 'pr-created:pr-evidence', 'pr-created:no-pr',
      'pr-evidence:pr-review', 'pr-review:report',
    ]);
    expect(bind('decision')).toMatchObject({
      condition: { sourceStepId: 'approve', field: 'decision', operator: 'eq', value: 'approved' },
      whenTrue: 'file', whenFalse: 'stop',
    });
    expect(bind('spec-decision')).toMatchObject({
      condition: { sourceStepId: 'spec-review', field: 'decision', operator: 'eq', value: 'approved' },
      whenTrue: 'plan',
      whenFalse: 'stop',
    });
    expect(findUngatedLeavesApexSteps({
      ...graph, edges: [...graph.edges, { from: 'intake', to: 'issues' }, { from: 'intake', to: 'deliver' }],
    })).toEqual(['issues', 'deliver']);
  });

  it('files the reviewed proposal and uses the identifiers returned by GitHub', () => {
    expect(bind('intake')).toMatchObject({ handoffToGate: 'approve' });
    expect(bind('issues')).toEqual({ integration: 'github', operation: 'create-issue-set', parameters: { proposal } });
    expect(bind('spec').prompt).toContain(proposal);
    expect(bind('spec').prompt).toContain(context.steps.issues.issueLinks);
    expect(bind('spec').prompt).toContain('delta spec: link the original');
    expect(bind('plan').prompt).toContain(context.steps.spec.output);
    const qa = bind('qa');
    expect(qa.mcpProfile).toBe('repository-read-only');
    for (const text of [context.steps.spec.output, context.steps.plan.output, 'real-database integration test', 'focused Playwright test']) {
      expect(qa.prompt).toContain(text);
    }
    const delivery = bind('deliver');
    expect(delivery).toMatchObject({ source: 'github-issue', issueNumber: 23, issueUrl: context.steps.issues.issueUrl });
    for (const text of [
      context.steps.spec.output, context.steps.plan.output, context.steps.qa.output,
      context.steps.approve.note, context.steps['spec-review'].note, context.steps.issues.issueLinks,
      'Commit the reviewed specification as Markdown', 'link the committed spec', 'PR merge checklist',
      'write and run the focused Playwright test', 'Review the diff',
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
      parameters: { pullRequestUrl: context.steps.deliver.pullRequestUrl },
    });
    const review = bind('pr-review');
    expect(review.skillPath).toBe('agent-skills/skills/code-review-and-quality/SKILL.md');
    expect(review.mcpProfile).toBe('repository-read-only');
    for (const text of [
      context.steps.deliver.pullRequestUrl, context.steps['pr-evidence'].result,
      'connector truncated: true', context.steps.spec.output, context.steps.qa.output,
      'Do not edit code, post to GitHub, approve, or merge.',
    ]) expect(review.prompt).toContain(text);
  });

  it('publishes with the packaged interactive intake and actual upstream skills', async () => {
    const policies = await resolvePlaybookGraphAgentPolicies({ graph, enforce: true, repository: 'acme/apex', provider: 'github' });
    expect(() => assertAgentTasksFitTheirSkills(graph, policies)).not.toThrow();
    expect(policies.find(({ nodeId }) => nodeId === 'intake')?.mode).toBe('interactive');
    const readSkills = graph.nodes.filter(({ stepType }) => stepType === 'cursor-agent');
    const cloudSkills = String(bind('deliver').prompt).match(/agent-skills\/skills\/[\w-]+\/SKILL\.md/g) ?? [];
    expect(cloudSkills).toEqual([
      'using-agent-skills', 'incremental-implementation', 'test-driven-development',
      'browser-testing-with-devtools', 'accessibility-engineering', 'documentation-and-adrs',
      'code-review-and-quality', 'git-workflow-and-versioning',
    ].map((skill) => `agent-skills/skills/${skill}/SKILL.md`));
    const paths = [...readSkills.map(({ config }) => String(config?.skillPath)), ...cloudSkills];
    const options = await listPlaybookSkillOptions();
    for (const path of paths) {
      expect(options).toContainEqual(expect.objectContaining({ path, runnable: true }));
      await expect(loadPlaybookSkillContent(path)).resolves.toContain(`name: ${path.split('/')[2]}`);
    }
  });

  it('accepts the example proposal in the packaged intake instructions', async () => {
    const skill = await loadPlaybookSkillContent(String(bind('intake').skillPath));
    const example = skill.match(/```json\n[\s\S]+?\n```\nREADY FOR APPROVAL/)![0];
    const { marked, text } = splitProposalMarker(example);
    expect(marked).toBe(true);
    const kind = parsePlaybookSkillFrontmatter(skill).outputKind;
    expect(kind).toBe(GITHUB_ISSUES_KIND);
    expect(checkInteractiveProposal({ text, kind })).toEqual({ ok: true });
    expect(parseGitHubIssueProposal(handoffProposalOutput(text, kind).output)).toHaveLength(1);
    expect(checkInteractiveProposal({ text: '```json\n{"title":"Missing body"}\n```', kind })).toMatchObject({ ok: false });
  });
});
