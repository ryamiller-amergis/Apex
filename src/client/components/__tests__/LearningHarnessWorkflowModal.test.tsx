import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { HarnessWorkflowInput, HarnessWorkflowRecord } from '../../../shared/types/learningHarness';
import { LearningHarnessWorkflowModal } from '../LearningHarnessWorkflowModal';

jest.mock('../../hooks/useLearningHarness', () => ({
  useHarnessKnowledge: () => ({ data: { folders: [], mcpServers: [] } }),
}));

const existing: HarnessWorkflowRecord = {
  id: 'ops-review', project: 'Operations', createdBy: 'author', createdAt: '', updatedAt: '',
  name: 'Monthly checks ', description: 'Check the source records.', mode: 'rubric-audit',
  playbookDefinitionId: 'published', skillPath: 'skills/review/SKILL.md',
  repoContextPaths: ['guides/Review, Q4.md'], mcpServerIds: ['team-docs'],
  promptfooSuitePath: 'checks/suite.yaml', promptfooAssertions: [],
  reviewBlueprint: {
    defaultViewKind: 'findings', deliverableTitle: 'Operations, Q4 ',
    templatePath: 'templates/Monthly, Q4.xlsx', findingsTitle: 'Issues, with owners ',
    summaryTitle: 'Monthly overview ',
    fields: [{
      fieldKey: 'status', label: 'Decision', section: 'Review', inputType: 'select',
      defaultMissingPrompt: 'Which state applies?', options: ['Pending, awaiting input', 'Reviewed '],
      exportTarget: { deliverableId: 'Team output ', sheet: 'Monthly, Q4 ', cell: 'B4', section: 'Totals' },
    }],
  },
};

const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const change = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });

function open(initialWorkflow?: HarnessWorkflowRecord) {
  const save = jest.fn<Promise<void>, [Omit<HarnessWorkflowInput, 'project'>, string?]>()
    .mockResolvedValue(undefined);
  const view = render(<LearningHarnessWorkflowModal project="Operations"
    playbooks={[{ definitionId: 'published', name: 'Review', description: null }]}
    initialWorkflow={initialWorkflow} onClose={jest.fn()} onSave={save} />);
  return { save, ...view };
}

it('round-trips an existing workflow without replacing its titles, options, targets, or empty rules', () => {
  const { save } = open(existing);
  click('workflow-wizard-step-2');
  click('workflow-wizard-next-btn');
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Dropdown options (one per line)')).toHaveValue('Pending, awaiting input\nReviewed ');
  expect(screen.getByLabelText('Sheet name')).toHaveValue('Monthly, Q4 ');
  click('workflow-wizard-save-btn');
  const [input, id] = save.mock.calls[0];
  expect(id).toBe(existing.id);
  expect({
    ...input, id, project: existing.project, createdAt: existing.createdAt,
    updatedAt: existing.updatedAt, createdBy: existing.createdBy,
  }).toEqual(existing);
});

it('saves and reopens custom titles, a template and an explicit spreadsheet target', () => {
  const first = open();
  click('workflow-preset-document-review');
  click('workflow-wizard-step-3');
  change('workflow-blueprint-deliverableTitle', 'Team review ');
  change('workflow-blueprint-templatePath', 'templates/Team.xlsx');
  change('workflow-blueprint-findingsTitle', 'Open questions');
  change('workflow-blueprint-summaryTitle', 'Team recap');
  change('workflow-field-deliverableId-0', 'team-review');
  change('workflow-field-sheet-0', 'Review, January');
  change('workflow-field-cell-0', 'AA21');
  change('workflow-field-options-0', 'Ready, with notes\nDone ');
  click('workflow-wizard-back-btn');
  click('workflow-wizard-next-btn');
  click('workflow-wizard-save-btn');
  const [saved] = first.save.mock.calls[0];
  expect(saved.reviewBlueprint).toMatchObject({
    deliverableTitle: 'Team review ', templatePath: 'templates/Team.xlsx',
    findingsTitle: 'Open questions', summaryTitle: 'Team recap',
  });
  expect(saved.reviewBlueprint?.fields[0]).toMatchObject({
    options: ['Ready, with notes', 'Done '],
    exportTarget: { deliverableId: 'team-review', sheet: 'Review, January', cell: 'AA21' },
  });
  expect(saved.reviewBlueprint?.fields[1].exportTarget).toBeUndefined();
  first.unmount();
  const reopened = open({ ...existing, ...saved });
  click('workflow-wizard-step-3');
  expect(screen.getByTestId('workflow-field-options-0')).toHaveValue('Ready, with notes\nDone ');
  click('workflow-wizard-save-btn');
  expect(reopened.save).toHaveBeenCalledWith(saved, existing.id);
});

it('rejects partial and invalid mappings and allows the author to remove a mapping entirely', () => {
  const { save } = open();
  change('workflow-name-input', 'Team review');
  click('workflow-wizard-step-3');
  click('workflow-add-field-btn');
  change('workflow-field-cell-0', 'B5');
  click('workflow-wizard-save-btn');
  expect(screen.getByText(/enter both a sheet name and a cell/i)).toBeInTheDocument();
  change('workflow-field-sheet-0', 'Decisions');
  click('workflow-wizard-save-btn');
  expect(screen.getByText(/enter a deliverable ID/i)).toBeInTheDocument();
  change('workflow-field-deliverableId-0', 'report');
  change('workflow-field-cell-0', '');
  click('workflow-wizard-save-btn');
  expect(screen.getByText(/enter both a sheet name and a cell/i)).toBeInTheDocument();
  change('workflow-field-cell-0', 'B4:B7');
  click('workflow-wizard-save-btn');
  expect(screen.getByText(/enter a single spreadsheet cell/i)).toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
  change('workflow-field-cell-0', '');
  change('workflow-field-sheet-0', '');
  change('workflow-field-deliverableId-0', '');
  click('workflow-wizard-save-btn');
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][0].reviewBlueprint?.fields[0].exportTarget).toBeUndefined();
});
