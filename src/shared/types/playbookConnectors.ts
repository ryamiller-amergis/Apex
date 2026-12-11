/**
 * Integrations a Playbook connector can name.
 *
 * One connector shape on the graph, for every project. Adding an integration means adding an
 * entry here and a handler in `playbookConnectorHandlers.ts`. An operation with a handler calls
 * the system with the run's project and keeps the response in the step's `result` output. An
 * operation marked `recordsOnly` has no handler yet: a run records the choice and calls nothing.
 *
 * `access` is the effect of the operation. A `write` operation changes something outside Apex,
 * so the guard requires an approval gate upstream of it. Reads need no gate.
 */

export interface PlaybookConnectorField {
  key: string;
  label: string;
  hint?: string;
  multiline?: boolean;
  required?: boolean;
}

export type PlaybookConnectorAccess = 'read' | 'write';

export interface PlaybookConnectorOperation {
  id: string;
  label: string;
  description: string;
  access: PlaybookConnectorAccess;
  /** No handler yet. Flip `access` to its real effect when the handler is added. */
  recordsOnly?: boolean;
  fields: readonly PlaybookConnectorField[];
}

export interface PlaybookConnectorDefinition {
  id: string;
  label: string;
  description: string;
  operations: readonly PlaybookConnectorOperation[];
}

export const PLAYBOOK_CONNECTOR_IDS = ['teams', 'azure-devops', 'github', 'azure'] as const;

export type PlaybookConnectorId = (typeof PLAYBOOK_CONNECTOR_IDS)[number];

export const PLAYBOOK_CONNECTORS: readonly PlaybookConnectorDefinition[] = [
  {
    id: 'teams',
    label: 'Teams',
    description: 'A message for a Teams channel, taken from an earlier step.',
    operations: [
      {
        id: 'send-message',
        label: 'Send a message',
        description: 'Carry a title and a message to the next step.',
        access: 'read',
        recordsOnly: true,
        fields: [
          { key: 'title', label: 'Title' },
          { key: 'body', label: 'Message', hint: 'Insert the report from the previous step.', multiline: true },
        ],
      },
    ],
  },
  {
    id: 'azure-devops',
    label: 'Azure DevOps',
    description: 'Read and change repositories, pull requests, and work items in this project\u2019s Azure DevOps.',
    operations: [
      {
        id: 'list-repositories',
        label: 'List repositories',
        description: 'Every repository in this project.',
        access: 'read',
        fields: [],
      },
      {
        id: 'list-branches',
        label: 'List branches',
        description: 'Branches in a repository, optionally only those whose name starts with a prefix.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or id.' },
          { key: 'startsWith', label: 'Name starts with', hint: 'For example a branch prefix. Leave empty for every branch.' },
        ],
      },
      {
        id: 'list-tags',
        label: 'List tags',
        description: 'Tags in a repository, optionally only those whose name starts with a prefix.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or id.' },
          { key: 'startsWith', label: 'Name starts with', hint: 'Leave empty for every tag.' },
        ],
      },
      {
        id: 'list-pull-requests',
        label: 'List pull requests',
        description: 'Pull requests in a repository, filtered by status and branch.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or id.' },
          { key: 'status', label: 'Status', hint: 'active, completed, abandoned, or all. Default: completed.' },
          { key: 'targetBranch', label: 'Target branch', hint: 'Branch name without refs/heads/. Leave empty for any.' },
          { key: 'sourceBranch', label: 'Source branch', hint: 'Branch name without refs/heads/. Leave empty for any.' },
          { key: 'top', label: 'Most results', hint: 'Default 100, at most 500.' },
        ],
      },
      {
        id: 'get-pull-request',
        label: 'Get a pull request',
        description: 'One pull request with its description, reviewers, and linked work items.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or id.' },
          { key: 'pullRequestId', label: 'Pull request', required: true, hint: 'The pull request number.' },
        ],
      },
      {
        id: 'get-work-item',
        label: 'Get a work item',
        description: 'One work item with its fields and links.',
        access: 'read',
        fields: [
          { key: 'workItemId', label: 'Work item', required: true, hint: 'The work item number.' },
        ],
      },
      {
        id: 'query-work-items',
        label: 'Query work items',
        description: 'Run a WIQL query and return the matching work items.',
        access: 'read',
        fields: [
          { key: 'wiql', label: 'WIQL query', required: true, multiline: true, hint: 'For example: SELECT [System.Id] FROM WorkItems WHERE [System.State] = \'Active\'' },
          { key: 'fields', label: 'Fields', hint: 'Comma-separated field names. Leave empty for the default fields.' },
          { key: 'maxResults', label: 'Most results', hint: 'Default 200, at most 500.' },
        ],
      },
      {
        id: 'rest-get',
        label: 'Read anything (REST GET)',
        description: 'A GET request to any Azure DevOps REST path in this project.',
        access: 'read',
        fields: [
          {
            key: 'path',
            label: 'Path',
            required: true,
            hint: 'Relative to this project, for example _apis/git/repositories. The api-version is added when you leave it out.',
          },
        ],
      },
      {
        id: 'create-work-item',
        label: 'Create a work item',
        description: 'Create a work item in this project. The result holds its id and link.',
        access: 'write',
        fields: [
          { key: 'workItemType', label: 'Work item type', required: true, hint: 'For example Bug, Product Backlog Item, Task.' },
          { key: 'title', label: 'Title', required: true },
          { key: 'description', label: 'Description', multiline: true, hint: 'Markdown. Shown as the description (Repro Steps for a Bug).' },
        ],
      },
      {
        id: 'update-work-item',
        label: 'Update a work item',
        description: 'Set fields on an existing work item.',
        access: 'write',
        fields: [
          { key: 'workItemId', label: 'Work item', required: true, hint: 'The work item number.' },
          {
            key: 'fields',
            label: 'Fields',
            required: true,
            multiline: true,
            hint: 'A JSON object of field names and values, for example {"System.State": "Resolved"}.',
          },
        ],
      },
      {
        id: 'post-comment',
        label: 'Post a comment',
        description: 'Add a comment to a work item.',
        access: 'write',
        fields: [
          { key: 'workItemId', label: 'Work item', required: true, hint: 'The work item number.' },
          { key: 'text', label: 'Comment', required: true, multiline: true },
        ],
      },
      {
        id: 'create-pull-request',
        label: 'Create a pull request',
        description: 'Open a pull request in a repository. The result holds its link.',
        access: 'write',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name.' },
          { key: 'sourceBranch', label: 'Source branch', required: true, hint: 'Branch name without refs/heads/.' },
          { key: 'targetBranch', label: 'Target branch', required: true, hint: 'Branch name without refs/heads/.' },
          { key: 'title', label: 'Title', required: true },
          { key: 'description', label: 'Description', multiline: true },
          { key: 'workItemId', label: 'Linked work item', hint: 'Optional work item number.' },
          { key: 'draft', label: 'Draft', hint: 'true to open it as a draft. Default: false.' },
        ],
      },
      {
        id: 'rest-write',
        label: 'Change anything (REST POST, PATCH, PUT, DELETE)',
        description: 'A write request to any Azure DevOps REST path in this project.',
        access: 'write',
        fields: [
          { key: 'method', label: 'Method', required: true, hint: 'POST, PATCH, PUT, or DELETE.' },
          {
            key: 'path',
            label: 'Path',
            required: true,
            hint: 'Relative to this project, for example _apis/wit/workitems/12. The api-version is added when you leave it out.',
          },
          { key: 'body', label: 'Body', multiline: true, hint: 'JSON. Leave empty for none.' },
          {
            key: 'contentType',
            label: 'Content type',
            hint: 'application/json (default) or application/json-patch+json, which work item updates use.',
          },
        ],
      },
    ],
  },
  {
    id: 'github',
    label: 'GitHub',
    description: 'Read and change repositories, pull requests, issues, Actions workflows, and releases in GitHub.',
    operations: [
      {
        id: 'list-repositories',
        label: 'List repositories',
        description: 'Repositories in this project\u2019s GitHub organization.',
        access: 'read',
        fields: [
          { key: 'startsWith', label: 'Name starts with', hint: 'Optional repository name prefix.' },
          { key: 'top', label: 'Most results', hint: 'Default 100, at most 200.' },
        ],
      },
      {
        id: 'list-refs',
        label: 'List branches or tags',
        description: 'Branches or tags in a repository, optionally filtered by prefix.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'kind', label: 'Kind', hint: 'branches (default) or tags.' },
          { key: 'startsWith', label: 'Name starts with', hint: 'Optional branch or tag prefix.' },
        ],
      },
      {
        id: 'get-file',
        label: 'Read a file or folder',
        description: 'Read raw file text or list directory entries at a branch, tag, or commit.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'path', label: 'Path', required: true, hint: 'File or folder path, or / for the repository root.' },
          { key: 'ref', label: 'Branch, tag, or SHA', hint: 'Leave empty for the default branch.' },
        ],
      },
      {
        id: 'compare-refs',
        label: 'Compare two branches or tags',
        description: 'Commits and changed files between two branches, tags, or commits.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'base', label: 'Base ref', required: true, hint: 'For example main or v1.2.0.' },
          { key: 'head', label: 'Head ref', required: true, hint: 'For example release/1.3.0 or main.' },
        ],
      },
      {
        id: 'list-pull-requests',
        label: 'List pull requests',
        description: 'Pull requests in a repository, filtered by state and branch.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'state', label: 'State', hint: 'open (default), closed, merged, or all.' },
          { key: 'base', label: 'Base branch', hint: 'Target branch name. Leave empty for any.' },
          { key: 'head', label: 'Head branch', hint: 'Source branch name. Leave empty for any.' },
          { key: 'top', label: 'Most results', hint: 'Default 50, at most 200.' },
        ],
      },
      {
        id: 'get-pull-request',
        label: 'Get a pull request',
        description: 'One pull request with its description, reviews, labels, and check status.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'pullRequestNumber', label: 'Pull request', required: true, hint: 'The pull request number.' },
        ],
      },
      {
        id: 'get-pull-request-review-input',
        label: 'Get pull request review input',
        description: 'The description, diff, and available checks for a GitHub pull request revision. Verifies approved documents when provided.',
        access: 'read',
        fields: [
          { key: 'pullRequestUrl', label: 'Pull request URL', required: true, hint: 'https://github.com/owner/repo/pull/123' },
          { key: 'specification', label: 'Approved specification', hint: 'Bind the approved specification document package.' },
          { key: 'implementationPlan', label: 'Approved implementation plan', hint: 'Bind the approved implementation plan document package.' },
        ],
      },
      {
        id: 'list-issues',
        label: 'List or search issues',
        description: 'Issues in a repository or across the organization, filtered by state, labels, or search query.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', hint: 'Repository name or owner/repository. Leave empty to search the organization.' },
          { key: 'state', label: 'State', hint: 'open (default), closed, or all.' },
          { key: 'labels', label: 'Labels', hint: 'Comma-separated label names.' },
          { key: 'query', label: 'Search query', hint: 'Optional GitHub search terms.' },
          { key: 'top', label: 'Most results', hint: 'Default 50, at most 200.' },
        ],
      },
      {
        id: 'get-issue',
        label: 'Get an issue',
        description: 'One issue with its description, labels, assignees, and comments.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'issueNumber', label: 'Issue', required: true, hint: 'The issue number.' },
        ],
      },
      {
        id: 'list-workflow-runs',
        label: 'List Actions workflow runs',
        description: 'Recent GitHub Actions runs for a repository or a specific workflow.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'workflow', label: 'Workflow', hint: 'Workflow file name (such as pr-tests.yml) or id. Leave empty for all workflows.' },
          { key: 'branch', label: 'Branch', hint: 'Filter runs on a branch.' },
          { key: 'status', label: 'Status', hint: 'For example completed, in_progress, queued, failure, or success.' },
          { key: 'top', label: 'Most results', hint: 'Default 25, at most 100.' },
        ],
      },
      {
        id: 'list-releases',
        label: 'List releases',
        description: 'Published and draft releases for a repository.',
        access: 'read',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'top', label: 'Most results', hint: 'Default 20, at most 100.' },
        ],
      },
      {
        id: 'rest-get',
        label: 'Read anything (REST GET)',
        description: 'A GET request to any GitHub REST path in this project\u2019s organization.',
        access: 'read',
        fields: [
          {
            key: 'path',
            label: 'Path',
            required: true,
            hint: 'For example repos/owner/repo/commits or orgs/owner/teams.',
          },
        ],
      },
      {
        id: 'create-pull-request',
        label: 'Create a pull request',
        description: 'Open a pull request in a repository. The result holds its number and link.',
        access: 'write',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'head', label: 'Head branch', required: true, hint: 'Source branch name.' },
          { key: 'base', label: 'Base branch', required: true, hint: 'Target branch name, for example main.' },
          { key: 'title', label: 'Title', required: true },
          { key: 'body', label: 'Description', multiline: true, hint: 'Markdown.' },
          { key: 'draft', label: 'Draft', hint: 'true to open it as a draft. Default: false.' },
        ],
      },
      {
        id: 'update-pull-request',
        label: 'Update or merge a pull request',
        description: 'Change a pull request\u2019s title, description, or state, or merge it.',
        access: 'write',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'pullRequestNumber', label: 'Pull request', required: true, hint: 'The pull request number.' },
          { key: 'title', label: 'Title', hint: 'Leave empty to keep the current title.' },
          { key: 'body', label: 'Description', multiline: true, hint: 'Leave empty to keep the current description.' },
          { key: 'state', label: 'State', hint: 'open or closed.' },
          { key: 'mergeMethod', label: 'Merge method', hint: 'merge, squash, or rebase. Leave empty to update without merging.' },
        ],
      },
      {
        id: 'create-issue',
        label: 'Create an issue',
        description: 'Open an issue in a repository. The result holds its number and link.',
        access: 'write',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'title', label: 'Title', required: true },
          { key: 'body', label: 'Description', multiline: true, hint: 'Markdown.' },
          { key: 'labels', label: 'Labels', hint: 'Comma-separated label names.' },
          { key: 'assignees', label: 'Assignees', hint: 'Comma-separated GitHub usernames.' },
        ],
      },
      {
        id: 'create-issue-set',
        label: 'Publish an issue proposal',
        description: 'Create a primary issue and any related issues in the project’s default GitHub repository.',
        access: 'write',
        fields: [{
          key: 'proposal', label: 'Issue proposal', required: true, multiline: true,
          hint: 'JSON: {"title":"…","body":"…","children":[{"title":"…","body":"…"}]}. Omit children for a single issue; at most five.',
        }],
      },
      {
        id: 'update-issue',
        label: 'Update an issue',
        description: 'Change an issue\u2019s title, description, state, labels, or assignees.',
        access: 'write',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'issueNumber', label: 'Issue', required: true, hint: 'The issue number.' },
          { key: 'title', label: 'Title', hint: 'Leave empty to keep the current title.' },
          { key: 'body', label: 'Description', multiline: true, hint: 'Leave empty to keep the current description.' },
          { key: 'state', label: 'State', hint: 'open or closed.' },
          { key: 'labels', label: 'Labels', hint: 'Comma-separated labels to set on the issue.' },
          { key: 'assignees', label: 'Assignees', hint: 'Comma-separated GitHub usernames to set on the issue.' },
        ],
      },
      {
        id: 'post-comment',
        label: 'Post a comment',
        description: 'Add a comment to an issue or pull request.',
        access: 'write',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'number', label: 'Issue or pull request', required: true, hint: 'The issue or pull request number.' },
          { key: 'body', label: 'Comment', required: true, multiline: true, hint: 'Markdown.' },
        ],
      },
      {
        id: 'dispatch-workflow',
        label: 'Run an Actions workflow',
        description: 'Trigger a workflow_dispatch run on a branch or tag.',
        access: 'write',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'workflow', label: 'Workflow', required: true, hint: 'Workflow file name (such as deploy.yml) or id.' },
          { key: 'ref', label: 'Branch or tag', required: true, hint: 'For example main.' },
          { key: 'inputs', label: 'Inputs', multiline: true, hint: 'Optional JSON object of workflow inputs.' },
        ],
      },
      {
        id: 'create-release',
        label: 'Create a release',
        description: 'Create a draft or published GitHub release for a tag.',
        access: 'write',
        fields: [
          { key: 'repository', label: 'Repository', required: true, hint: 'Repository name or owner/repository.' },
          { key: 'tagName', label: 'Tag', required: true, hint: 'For example v1.4.0.' },
          { key: 'targetCommitish', label: 'Branch or commit', hint: 'Used if the tag does not exist yet.' },
          { key: 'name', label: 'Release title', hint: 'Defaults to the tag name when left empty.' },
          { key: 'body', label: 'Release notes', multiline: true, hint: 'Markdown.' },
          { key: 'draft', label: 'Draft', hint: 'true or false. Default: false.' },
          { key: 'prerelease', label: 'Prerelease', hint: 'true or false. Default: false.' },
          { key: 'generateReleaseNotes', label: 'Generate release notes', hint: 'true to have GitHub generate notes from merged pull requests.' },
        ],
      },
      {
        id: 'rest-write',
        label: 'Change anything (REST POST, PATCH, PUT, DELETE)',
        description: 'A write request to any GitHub repository REST path in this project\u2019s organization.',
        access: 'write',
        fields: [
          { key: 'method', label: 'Method', required: true, hint: 'POST, PATCH, PUT, or DELETE.' },
          { key: 'path', label: 'Path', required: true, hint: 'For example repos/owner/repo/git/refs.' },
          { key: 'body', label: 'Body', multiline: true, hint: 'JSON. Leave empty for none.' },
        ],
      },
    ],
  },
  {
    id: 'azure',
    label: 'Azure',
    description: 'A resource in Azure that a later step can read.',
    operations: [
      {
        id: 'read-resource',
        label: 'Read a resource',
        description: 'Carry the resource name.',
        access: 'read',
        recordsOnly: true,
        fields: [
          { key: 'resource', label: 'Resource', hint: 'A resource name or id from an earlier step.' },
        ],
      },
    ],
  },
];

export function playbookConnector(id: string | undefined): PlaybookConnectorDefinition | undefined {
  return PLAYBOOK_CONNECTORS.find((connector) => connector.id === id);
}

export function playbookConnectorOperation(
  integration: string | undefined,
  operation: string | undefined,
): PlaybookConnectorOperation | undefined {
  return playbookConnector(integration)?.operations.find((item) => item.id === operation);
}

/**
 * Whether a connector step's configured operation writes outside Apex. An unknown integration
 * or operation does not count: the step fails on its own when it runs.
 */
export function connectorConfigWrites(
  config: Record<string, unknown> | undefined,
  catalog: readonly PlaybookConnectorDefinition[] = PLAYBOOK_CONNECTORS,
): boolean {
  const integration = typeof config?.integration === 'string' ? config.integration : undefined;
  const operation = typeof config?.operation === 'string' ? config.operation : undefined;
  const found = catalog
    .find((connector) => connector.id === integration)
    ?.operations.find((item) => item.id === operation);
  return found?.access === 'write';
}

export function defaultPlaybookConnectorConfig(): Record<string, unknown> {
  const connector = PLAYBOOK_CONNECTORS[0];
  return {
    integration: connector.id,
    operation: connector.operations[0].id,
    parameters: {},
  };
}

/** The line drawn on the connector shape. */
export function connectorSummary(config: Record<string, unknown> | undefined): string {
  const integration = playbookConnector(typeof config?.integration === 'string' ? config.integration : undefined);
  const operation = playbookConnectorOperation(
    typeof config?.integration === 'string' ? config.integration : undefined,
    typeof config?.operation === 'string' ? config.operation : undefined,
  );
  if (!integration) return '';
  return operation ? `${integration.label} · ${operation.label}` : integration.label;
}
