# Agent Skills in Apex

Apex includes the 26 engineering skills from [Addy Osmani's Agent Skills](https://github.com/addyosmani/agent-skills/tree/57d90c8b288b6d87787e6451f24af6e095ef4488). `skills/`, `references/`, `agents/`, and `LICENSE` come from that revision. See [the MIT license](LICENSE). Apex does not install upstream plugins, register slash commands, or enable hooks.

## Take a requirement through to a PR

1. In **Playbooks → Browse templates**, choose **Agent Skills: Requirement to PR → Use template**. You can install and edit the draft without enabling Cloud Development. Before publishing and running the full workflow, complete the project setup below.
2. Select **Run now** and describe the requirement in the run chat. For example: “Let release managers export the releases matching their active filters to CSV.” No GitHub issue or launch parameters are needed.
3. Review the proposed issue titles, bodies and acceptance criteria. A small requirement gets one issue; a larger one can have a tracking issue and up to five related issues. **Reject** ends the run without creating issues. **Approve** files the displayed issues and starts drafting the spec. An optional note guides the spec; it does not rewrite the issue bodies.
4. Read the output of **Define the change**, then decide at **Review the specification before planning**. Rejection stops delivery and leaves the filed issues open. Approval starts implementation planning and a separate QA review. The QA plan selects test coverage based on the change, including Playwright or real-database checks where needed.
5. The cloud agent implements the plan, runs the required checks, and reviews its diff. It commits the reviewed spec with the code. The PR links the spec and issues, and reports checks that passed, failed, or could not run.
6. After the PR opens, **Independently review the pull request** checks the recorded diff, spec, QA plan, and available GitHub check results. Read its findings in Apex. Review covers the recorded revision and can finish before CI completes. The playbook does not post a GitHub review, approve, merge, or deploy.

On an existing definition, use **Template update → Apply to draft** for version 4. This replaces the draft graph, so compare it with local customizations first. Publish the draft and start a new run to test the flow. Existing runs stay on their published version.

**Project setup:** Enable Playbooks and Cloud Development (`my-work-cloud-agent`). Select the default GitHub repository, skill branch, and Cloud agent merge branch in Project Settings. The target branch must contain the upstream `agent-skills/skills/` files. Apply the included `20261207120000_playbook-github-issue-receipts.sql` migration with the release. It lets Apex resume a partial issue set without creating duplicate issues. Use **Retry** on the failed step; starting a new run is a new request.

The Agent task picker lists the 26 upstream skills and the Apex [requirement intake skill](apex/requirement-issue-intake/SKILL.md). The template uses read-only Agent tasks for the spec, implementation plan, and QA plan. The delivery step writes the spec, code, and tests. Future runs look for related specs on the branch that the read-only Agent tasks use. Merge the delivery PR into that branch, or bring its commits there, to make its spec available to later runs.

## Configure Cursor delivery

1. Connect the Cursor GitHub App to the Cursor team. Grant the app access to the repositories the playbook will use.
2. Create a [Cursor service account](https://cursor.com/docs/account/enterprise/service-accounts) with **Run Cloud Agents** access to only those repositories. Cursor offers service accounts on the Enterprise plan.
3. Store separate keys in the dev and production Key Vaults. Set `CURSOR_GITHUB_PLAYBOOK_SERVICE_API_KEY` on each Apex App Service to a Key Vault reference for its key.
4. In dev, verify that the service key can start a checkout of the configured merge branch with PR creation off. Then use **Retry** on the failed delivery step. Apex reuses the saved issue, spec, and test plan.

Only newly queued GitHub issue delivery runs use this key. Older runs without the saved credential setting still use `CURSOR_USER_LEVEL_API_KEY`. Leave that setting in place for other cloud agent workflows, including Azure DevOps. For routine rotation, update the key for the same service account so Apex can still read its existing runs. The GitHub connector uses `GITHUB_TOKEN` or `GITHUB_PAT` to file issues and read the PR, repository contents, and check results.

## Updating the kit

Copy the four upstream paths above from a reviewed commit, keeping the skill-local references and scripts with each `SKILL.md`. Update the revision link here and run `npm run build:server` and the `playbookAgentSkillsTemplate` tests. Republish playbooks using changed Agent task skills: Apex checks their published content hashes. If the shipped graph changes, bump its template version in the graph and catalog; installing the update does not replace a published run.
