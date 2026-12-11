import { fireEvent, render, screen } from '@testing-library/react';
import type { PlaybookStepTypePaletteItem } from '../../../shared/types/playbook';
import { PlaybookStepInspector } from '../PlaybookStepInspector';

jest.mock('../../hooks/useProjectSkillConfig', () => ({
  useAvailableModels: () => ({ data: [], isPending: false }),
}));

const palette: PlaybookStepTypePaletteItem[] = [
  {
    stepType: 'notify',
    schemaVersion: 1,
    label: 'Notify',
    sideEffect: 'leaves-apex',
    requiredPermissions: [],
    canSuspend: false,
    addable: true,
    inputJsonSchema: { type: 'object', properties: { body: { type: 'string' } } },
    outputJsonSchema: {
      type: 'object',
      properties: { notificationId: { type: 'string' } },
    },
  },
  {
    stepType: 'approval-gate',
    schemaVersion: 1,
    label: 'Approval',
    sideEffect: 'writes-apex',
    requiredPermissions: [],
    canSuspend: true,
    addable: true,
    inputJsonSchema: { type: 'object', properties: { body: { type: 'string' } } },
    outputJsonSchema: { type: 'object', properties: {} },
  },
];

function renderGate(config: Record<string, unknown>, onChange = jest.fn()) {
  render(
    <PlaybookStepInspector
      project="Apex"
      node={{ id: 'gate', stepType: 'approval-gate', config }}
      paletteItem={palette[1]}
      otherNodeIds={['notify', 'later']}
      priorNodeIds={['notify']}
      nextNodeIds={['later']}
      allNodes={[
        { id: 'notify', stepType: 'notify' },
        { id: 'gate', stepType: 'approval-gate' },
        { id: 'later', stepType: 'notify' },
      ]}
      paletteItems={palette}
      canAuthor
      onChange={onChange}
      onDelete={jest.fn()}
      onClose={jest.fn()}
    />
  );
  return onChange;
}

function renderBranch(issues?: string[]) {
  render(
    <PlaybookStepInspector
      project="Apex"
      node={{ id: 'branch-1', stepType: 'branch', config: {} }}
      paletteItem={undefined}
      otherNodeIds={['approval-gate-1']}
      priorNodeIds={['approval-gate-1']}
      allNodes={[
        { id: 'approval-gate-1', stepType: 'approval-gate' },
        { id: 'branch-1', stepType: 'branch' },
      ]}
      paletteItems={palette}
      issues={issues}
      canAuthor
      onChange={jest.fn()}
      onDelete={jest.fn()}
      onClose={jest.fn()}
    />,
  );
}

it('edits GitHub delivery without Azure work item fields and clears the issue when switching back', () => {
  const onChange = jest.fn();
  const node = {
    id: 'deliver', stepType: 'cloud-agent',
    config: { source: 'github-issue', issueNumber: '${input.issueNumber}', prompt: 'Approved plan' },
  };
  render(
    <PlaybookStepInspector project="Apex" node={node} paletteItem={undefined} otherNodeIds={[]}
      priorNodeIds={[]} allNodes={[node]} paletteItems={[]} canAuthor onChange={onChange}
      onDelete={jest.fn()} onClose={jest.fn()} />,
  );
  expect(screen.queryByText('Override work item details')).not.toBeInTheDocument();
  const issue = screen.getByLabelText('Issue number');
  expect(issue).toHaveValue('${input.issueNumber}');
  fireEvent.change(issue, { target: { value: '12' } });
  expect(onChange).toHaveBeenLastCalledWith({ ...node.config, issueNumber: 12 });
  fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'ado' } });
  expect(onChange).toHaveBeenLastCalledWith({ prompt: 'Approved plan' });
});

it('names each value a step reads and whether it is available', () => {
  renderGate({
    body: '${input.releaseName} ${steps.notify.notificationId} ${steps.later.notificationId}',
  });

  const reads = screen.getByTestId('playbook-inspector-reads');
  expect(reads).toHaveTextContent('Trigger input › Release name');
  expect(reads).toHaveTextContent('Notify (notify) › Notification id');
  expect(reads).toHaveTextContent('Notify (later) › Notification id');
  expect(reads).toHaveTextContent('not available before this step');
  expect(reads).not.toHaveTextContent('${steps');
});

it('labels a notification\'s title apart from the step title', () => {
  render(
    <PlaybookStepInspector
      project="Apex"
      node={{ id: 'notify-1', stepType: 'notify', config: {} }}
      paletteItem={{
        ...palette[0],
        inputJsonSchema: {
          type: 'object',
          properties: { title: { type: 'string' }, body: { type: 'string' } },
          required: ['title'],
        },
      }}
      otherNodeIds={[]}
      priorNodeIds={[]}
      nextNodeIds={[]}
      allNodes={[{ id: 'notify-1', stepType: 'notify' }]}
      paletteItems={palette}
      canAuthor
      onChange={jest.fn()}
      onTitleChange={jest.fn()}
      onDelete={jest.fn()}
      onClose={jest.fn()}
    />,
  );

  expect(screen.getByText('Notification title')).toBeInTheDocument();
  expect(screen.getByText('Message')).toBeInTheDocument();
  expect(screen.getAllByText(/^Title$/)).toHaveLength(1);
});

it('lists every problem the server found on the step', () => {
  renderBranch([
    'Branch step "branch-1" cannot use "approval-1.decision": no step on this Playbook has that id.',
    'Branch step "branch-1" has no continuation.',
  ]);

  const problems = screen.getByTestId('playbook-inspector-issues');
  expect(problems).toHaveTextContent('2 problems to fix before publishing');
  expect(problems).toHaveTextContent('"approval-1.decision"');
  expect(problems).toHaveTextContent('has no continuation');
});

it('shows no problem card for a step with nothing wrong', () => {
  renderBranch(undefined);

  expect(screen.queryByTestId('playbook-inspector-issues')).not.toBeInTheDocument();
});

it('leaves approver routing unset until the author asks for a reviewer group', () => {
  const onChange = renderGate({ subject: 'Ship it' });

  fireEvent.click(screen.getByTestId('playbook-gate-approver-group'));

  expect(onChange).toHaveBeenLastCalledWith({
    subject: 'Ship it',
    approverPool: 'prd',
    gatedStepId: 'later',
  });
});
