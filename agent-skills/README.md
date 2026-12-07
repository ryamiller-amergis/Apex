# Agent Skills in Apex

Apex includes the 26 engineering skills from [Addy Osmani's Agent Skills](https://github.com/addyosmani/agent-skills/tree/57d90c8b288b6d87787e6451f24af6e095ef4488). `skills/`, `references/`, `agents/`, and `LICENSE` come from that revision. See [the MIT license](LICENSE). Apex does not install upstream plugins, register slash commands, or enable hooks.

## Take a requirement through to a PR

1. In **Playbooks → Browse templates**, choose **Agent Skills: Requirement to PR → Use template**. You can install and edit the draft without enabling Cloud Development. Before publishing and running the full workflow, complete the project setup below.
2. Select **Run now** and describe the requirement in the run chat. For example: “Let release managers export the releases matching their active filters to CSV.” No GitHub issue or launch parameters are needed.
3. Review the proposed issue titles, bodies and acceptance criteria. A small requirement gets one issue; a larger one can have a tracking issue and up to five related issues. **Reject** ends the run without creating issues. **Approve** files the displayed issues and authorizes one PR for the change. An optional note guides the spec and implementation; it does not rewrite the issue bodies.
4. Apex writes the spec and test plan against the new issues. The cloud agent implements the change, runs checks and reviews the diff in one checkout. The final notification lists the issues and the PR. The playbook does not merge or deploy.

**Project setup:** Enable Playbooks and Cloud Development (`my-work-cloud-agent`). Select the default GitHub repository, skill branch, and Cloud agent merge branch in Project Settings. The target branch must contain the upstream `agent-skills/skills/` files. The server needs GitHub issue read/write access, and Cursor needs to push a branch and open a PR. Apply the included `20261207120000_playbook-github-issue-receipts.sql` migration with the release. It lets Apex resume a partial issue set without blindly creating the same issue twice. Use **Retry** on the existing step if issue publication fails; starting a new run is a new request.

The Agent task picker lists the 26 upstream skills and the Apex [requirement intake skill](apex/requirement-issue-intake/SKILL.md). The intake chat only drafts; a GitHub connector files the issues after approval. The template uses read-only Agent tasks for the spec and plan and a cloud-agent step for branch changes and tests.

## Updating the kit

Copy the four upstream paths above from a reviewed commit, keeping the skill-local references and scripts with each `SKILL.md`. Update the revision link here and run `npm run build:server` and the `playbookAgentSkillsTemplate` tests. Republish playbooks using changed Agent task skills: Apex checks their published content hashes. If the shipped graph changes, bump its template version in the graph and catalog; installing the update does not replace a published run.
