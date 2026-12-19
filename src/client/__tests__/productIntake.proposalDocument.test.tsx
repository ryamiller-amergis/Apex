import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type {
  ProductProposalContent,
  ProposalOption,
} from '../../shared/types/productRequestProposal';
import { emptyProposal } from '../../shared/utils/productRequestProposal';
import { ProposalEditPanel } from '../components/RequestAProduct/ProposalEditPanel';
import {
  changedSections,
  ProposalView,
  type ProposalSection,
} from '../components/RequestAProduct/ProposalView';

const alternative: ProposalOption = {
  name: 'Shared service',
  kind: 'Subscribe',
  benefit: 'Includes support.',
  tradeoff: 'Requires an annual commitment.',
  deliveryTime: { status: 'not-estimated', missing: 'Start date' },
  oneTimeCost: { status: 'not-applicable', reason: 'No installation' },
  recurringCost: {
    status: 'estimated',
    range: { min: 600, max: 600, currency: 'CAD', interval: 'yearly' },
    basis: 'Supplier estimate',
  },
};
const unpriced = {
  name: 'Another team',
  benefit: 'Available locally.',
  tradeoff: 'Shared capacity.',
};
const proposal: ProductProposalContent = {
  ...emptyProposal(),
  solutionName: 'Extend the current tool',
  summary: 'Keep the existing process.',
  rationale: 'The team already has access.',
  outcome: 'Reduce handoffs.',
  actionOwner: 'Department lead',
  nextStep: 'Try one case.',
  successCriteria: 'One handoff per case.',
  deliveryTime: {
    status: 'estimated',
    range: { min: 2, max: 4, unit: 'days' },
    basis: 'Trial run',
  },
  oneTimeCost: {
    status: 'estimated',
    range: { min: 60, max: 240, currency: 'CAD' },
    basis: 'Setup effort',
  },
  recurringCost: {
    status: 'estimated',
    range: { min: 10, max: 10, currency: 'CAD', interval: 'monthly' },
    basis: 'Maintenance',
  },
  options: [alternative, unpriced],
  assumptions: ['Current access remains valid.'],
  approach: [
    { name: 'Start', description: 'Enter the case.' },
    { name: 'Finish', description: 'Record the outcome.' },
  ],
  phases: [
    { name: 'Trial', deliverables: ['Working sample'] },
    { name: 'Release', deliverables: ['Team rollout'] },
  ],
};

describe('Product Intake proposal document', () => {
  it('compares the recommendation and alternatives on a shared scale without changing the decision', () => {
    render(<ProposalView proposal={proposal} />);
    expect(
      screen.getByRole('heading', { name: proposal.solutionName })
    ).toBeVisible();
    expect(screen.getByText(/Department lead/)).toBeVisible();
    expect(screen.getByText(/One handoff per case/)).toBeVisible();
    const table = within(
      screen.getByRole('table', { name: 'Cost and fit by approach' })
    );
    const winner = table.getByRole('row', { name: /Recommended/ });
    expect(winner).toHaveTextContent('CAD 420–600');
    expect(
      table.getByRole('row', { name: /Shared service/ })
    ).toHaveTextContent('CAD 1,800');
    const unknown = table.getByRole('row', { name: /Another team/ });
    expect(unknown).toHaveTextContent('Not yet estimated');
    expect(unknown.querySelector('[aria-hidden]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'First year' }));
    expect(screen.getByTestId('proposal-total-cost')).toHaveTextContent(
      'CAD 180–360'
    );
    expect(winner).toHaveTextContent('CAD 180–360');
    const bar = winner.querySelector('[aria-hidden]')!;
    expect(bar.firstElementChild).toHaveStyle({ width: '30%' });
    expect(bar.lastElementChild).toHaveStyle({ width: '30%' });
    fireEvent.click(table.getByRole('button', { name: /Shared service/ }));
    expect(screen.getByText(/Requires an annual commitment/)).toBeVisible();
    expect(table.getByRole('button', { name: /Recommended/ })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    fireEvent.click(screen.getByText('Estimate details for Shared service'));
    expect(screen.getByText(/Supplier estimate/)).toBeVisible();
    expect(screen.getByText(/Missing: Start date/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '3 years' }));
    expect(screen.getByTestId('proposal-total-cost')).toHaveTextContent(
      'CAD 420–600'
    );
  });

  it('does not draw bars across currencies or treat missing amounts as free', () => {
    render(
      <ProposalView
        proposal={{
          ...proposal,
          options: [
            {
              ...alternative,
              recurringCost: {
                status: 'estimated',
                range: { min: 0, max: 0, currency: 'EUR', interval: 'monthly' },
                basis: 'Included',
              },
            },
            { ...unpriced, oneTimeCost: proposal.oneTimeCost },
          ],
        }}
      />
    );
    const table = screen.getByRole('table');
    expect(table.querySelector('[aria-hidden]')).toBeNull();
    expect(table).toHaveTextContent('EUR 0');
    expect(
      within(table).getByRole('row', { name: /Another team/ })
    ).toHaveTextContent('Not yet estimated');
    expect(screen.getByText(/Different currencies shown/)).toBeVisible();
  });

  it('lets reviewers explore the flow, delivery and assumptions and keeps older drafts readable', () => {
    const { rerender } = render(
      <ProposalView proposal={proposal} onEdit={jest.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: /Finish/ }));
    fireEvent.click(screen.getByRole('button', { name: /Release/ }));
    expect(screen.getByText('Record the outcome.')).toBeVisible();
    expect(screen.getByText('Team rollout')).toBeVisible();
    fireEvent.click(screen.getByText('Risks and assumptions'));
    expect(screen.getByText('Current access remains valid.')).toBeVisible();
    const legacy = {
      ...emptyProposal(),
      rationale: 'Check availability.',
      options: [unpriced],
    };
    rerender(<ProposalView proposal={legacy} />);
    expect(
      screen.getByRole('button', { name: /Recommended.*Build/ })
    ).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Cost period' })).toBeNull();
    expect(screen.queryByText('Delivery plan')).toBeNull();
    expect(screen.queryByText('How it will work')).toBeNull();
    rerender(
      <ProposalView
        proposal={{
          ...emptyProposal(),
          recommendation: 'decline',
          rationale: 'No demand.',
        }}
      />
    );
    expect(screen.getByText('No demand.')).toBeVisible();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByTestId('proposal-total-cost')).toBeNull();
  });

  it('marks new decision fields and alternative estimate changes in suggestion previews', () => {
    const edited = {
      ...proposal,
      solutionName: 'New plan',
      actionOwner: 'Team lead',
      successCriteria: 'Faster review',
      options: [{ ...alternative, deliveryTime: proposal.deliveryTime }],
    };
    const changes = changedSections(proposal, edited);
    expect(changes).toEqual(['summary', 'options', 'decision']);
    render(<ProposalView proposal={edited} changed={changes} />);
    expect(screen.getAllByText('Changed')).toHaveLength(3);
    expect(screen.getByText(/Supplier estimate/)).toBeVisible();
  });
});

function edit(section?: ProposalSection) {
  const onSave = jest.fn().mockResolvedValue(true);
  render(
    <ProposalEditPanel
      draft={{ revision: 2, content: proposal }}
      section={section}
      pending={false}
      onCancel={jest.fn()}
      onSave={onSave}
    />
  );
  return onSave;
}

describe('Manual proposal edits', () => {
  it('preserves optional estimates and missing properties when editing the full document', async () => {
    const onSave = edit();
    fireEvent.change(screen.getByLabelText('Solution name'), {
      target: { value: 'Revised plan' },
    });
    fireEvent.change(screen.getByLabelText('Action owner'), {
      target: { value: 'Coordinator' },
    });
    fireEvent.change(screen.getByLabelText('Success criteria'), {
      target: { value: 'Shorter process' },
    });
    fireEvent.click(screen.getByTestId('proposal-save'));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        ...proposal,
        solutionName: 'Revised plan',
        actionOwner: 'Coordinator',
        successCriteria: 'Shorter process',
      })
    );
  });

  it('keeps estimates attached to their option when removing a row and adding an estimate', async () => {
    const onSave = edit('options');
    fireEvent.click(screen.getByText('Remove option 1'));
    fireEvent.click(screen.getByText('Estimates for option 1'));
    fireEvent.click(screen.getByText('Add one-time cost'));
    fireEvent.change(screen.getByLabelText('What is missing to estimate'), {
      target: { value: 'A quote' },
    });
    fireEvent.click(screen.getByTestId('proposal-save'));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        ...proposal,
        options: [
          {
            ...unpriced,
            oneTimeCost: { status: 'not-estimated', missing: 'A quote' },
          },
        ],
      })
    );
  });

  it('rejects blank amounts and allows explicit removal of an alternative estimate', async () => {
    const onSave = edit('options');
    fireEvent.click(screen.getByText('Estimates for option 1'));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('proposal-save'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/recurringCost/);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Remove recurring cost'));
    fireEvent.click(screen.getByTestId('proposal-save'));
    const remaining = { ...alternative };
    delete remaining.recurringCost;
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        ...proposal,
        options: [remaining, unpriced],
      })
    );
  });
});
