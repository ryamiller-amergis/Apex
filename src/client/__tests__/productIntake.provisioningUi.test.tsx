/**
 * Request a Product (V1) — provisioning dialog and status (plan Task 15).
 * Covers ADO-02 (organization, name, private visibility, members, unresolved members block)
 * and ADO-03 (progress steps, partial failure names the step and offers retry, success only
 * after every membership is confirmed).
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ProvisionProjectDialog } from '../components/RequestAProduct/ProvisionProjectDialog';
import { ProvisionStatus } from '../components/RequestAProduct/ProvisionStatus';
import type { ProvisioningView } from '../hooks/useProductRequestAdmin';

const mockPreview = jest.fn();
const mockStart = { mutateAsync: jest.fn(), isPending: false, isError: false, error: null as unknown };

jest.mock('../hooks/useProductRequests', () => ({
  ProductRequestApiError: class extends Error {
    body: Record<string, unknown> = {};
  },
}));
jest.mock('../hooks/useProductRequestAdmin', () => ({
  useProvisioningPreview: () => mockPreview(),
  useStartProvisioning: () => mockStart,
}));

const resolvedPreview = {
  ok: true,
  proposalVersionId: 'v2',
  organization: 'contoso',
  projectName: 'Vendor intake tool',
  visibility: 'private',
  members: [
    { status: 'resolved', email: 'dana@contoso.com', displayName: 'Dana Ruiz', roles: ['requester'] },
    { status: 'resolved', email: 'lee@contoso.com', displayName: 'Lee Park', roles: ['platform-admin'] },
  ],
};

beforeEach(() => {
  mockStart.mutateAsync.mockReset().mockResolvedValue({ ok: true });
  mockStart.isError = false;
});

describe('confirmation dialog (ADO-02)', () => {
  it('shows the organization, private visibility, name, and every member with a role', () => {
    mockPreview.mockReturnValue({ isPending: false, isError: false, data: resolvedPreview });
    render(<ProvisionProjectDialog requestId="r1" onClose={jest.fn()} />);
    expect(screen.getByTestId('provision-organization')).toHaveTextContent('contoso');
    expect(screen.getByTestId('provision-visibility')).toHaveTextContent('Private');
    expect(screen.getByLabelText('Project name')).toHaveValue('Vendor intake tool');
    const members = screen.getAllByTestId('provision-member');
    expect(members).toHaveLength(2);
    expect(members[0]).toHaveTextContent('Dana Ruiz');
    expect(members[0]).toHaveTextContent('Requester');
    expect(members[1]).toHaveTextContent('Platform Admin');
  });

  it('moves focus to the project name once the preview loads', () => {
    mockPreview.mockReturnValue({ isPending: true, isError: false, data: undefined });
    const { rerender } = render(<ProvisionProjectDialog requestId="r1" onClose={jest.fn()} />);
    mockPreview.mockReturnValue({ isPending: false, isError: false, data: resolvedPreview });
    rerender(<ProvisionProjectDialog requestId="r1" onClose={jest.fn()} />);
    expect(screen.getByLabelText('Project name')).toHaveFocus();
  });

  it('creates the project for the accepted version with the chosen name', async () => {
    const onClose = jest.fn();
    mockPreview.mockReturnValue({ isPending: false, isError: false, data: resolvedPreview });
    render(<ProvisionProjectDialog requestId="r1" onClose={onClose} />);
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Vendor Intake' } });
    fireEvent.click(screen.getByTestId('provision-confirm'));
    await waitFor(() => expect(mockStart.mutateAsync).toHaveBeenCalledWith({ proposalVersionId: 'v2', projectName: 'Vendor Intake' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('refuses a name Azure DevOps does not allow', async () => {
    mockPreview.mockReturnValue({ isPending: false, isError: false, data: resolvedPreview });
    render(<ProvisionProjectDialog requestId="r1" onClose={jest.fn()} />);
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Vendor/Intake' } });
    fireEvent.click(screen.getByTestId('provision-confirm'));
    expect(await screen.findByText('The project name has a character Azure DevOps does not allow.')).toBeInTheDocument();
    expect(mockStart.mutateAsync).not.toHaveBeenCalled();
  });

  it('names an unmatched member and blocks confirmation', () => {
    mockPreview.mockReturnValue({
      isPending: false,
      isError: false,
      data: {
        ...resolvedPreview,
        members: [
          resolvedPreview.members[0],
          { status: 'unresolved', email: 'guest@example.com', displayName: 'Guest', roles: ['platform-admin'], reason: 'not-in-organization' },
        ],
      },
    });
    render(<ProvisionProjectDialog requestId="r1" onClose={jest.fn()} />);
    expect(screen.getByTestId('provision-member-unresolved')).toHaveTextContent('Nobody is invited.');
    expect(screen.getByTestId('provision-confirm')).toBeDisabled();
  });
});

function operation(overrides: Partial<ProvisioningView> = {}): ProvisioningView {
  return {
    id: 'op1',
    proposalVersionId: 'v2',
    status: 'adding_members',
    projectName: 'Vendor intake tool',
    organization: 'contoso',
    adoProjectUrl: 'https://dev.azure.com/contoso/Vendor',
    membership: [
      { email: 'dana@contoso.com', displayName: 'Dana Ruiz', roles: ['requester'], state: 'confirmed' },
      { email: 'lee@contoso.com', displayName: 'Lee Park', roles: ['platform-admin'], state: 'pending' },
    ],
    lastErrorCategory: null,
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

const NOW = Date.parse('2026-12-17T12:00:00Z');

describe('progress (ADO-03)', () => {
  it('shows the current step and no success while members are pending', () => {
    render(<ProvisionStatus operation={operation({ updatedAt: '2026-12-17T11:59:00Z' })} pending={false} onRetry={jest.fn()} onReconcile={jest.fn()} now={NOW} />);
    expect(screen.getByTestId('provision-step-creating_project')).toHaveAttribute('data-state', 'done');
    expect(screen.getByTestId('provision-step-adding_members')).toHaveAttribute('data-state', 'current');
    expect(screen.queryByTestId('provision-complete')).not.toBeInTheDocument();
    expect(screen.queryByTestId('provision-resume')).not.toBeInTheDocument();
  });

  it('names the failed step and member, and retries', () => {
    const onRetry = jest.fn();
    render(
      <ProvisionStatus
        operation={operation({
          status: 'failed',
          lastErrorCategory: 'membership-failed',
          membership: [
            { email: 'dana@contoso.com', displayName: 'Dana Ruiz', roles: ['requester'], state: 'failed', error: 'transient' },
            { email: 'lee@contoso.com', displayName: 'Lee Park', roles: ['platform-admin'], state: 'confirmed' },
          ],
        })}
        pending={false}
        onRetry={onRetry}
        onReconcile={jest.fn()}
        now={NOW}
      />,
    );
    expect(screen.getByTestId('provision-step-adding_members')).toHaveAttribute('data-state', 'failed');
    expect(screen.getByTestId('provision-failure')).toHaveTextContent('Not added: Dana Ruiz');
    expect(screen.queryByTestId('provision-complete')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('provision-retry'));
    expect(onRetry).toHaveBeenCalledWith(undefined);
  });

  it('shows success with the link only after every member is added', () => {
    render(
      <ProvisionStatus
        operation={operation({
          status: 'complete',
          membership: operation().membership.map((m) => ({ ...m, state: 'confirmed' as const })),
        })}
        pending={false}
        onRetry={jest.fn()}
        onReconcile={jest.fn()}
        now={NOW}
      />,
    );
    const success = screen.getByTestId('provision-complete');
    expect(within(success).getByRole('link', { name: 'Open the project' })).toHaveAttribute('href', 'https://dev.azure.com/contoso/Vendor');
    expect(screen.getByTestId('provision-step-complete')).toHaveAttribute('data-state', 'done');
  });

  it('asks for a new name after a name collision', () => {
    const onRetry = jest.fn();
    render(
      <ProvisionStatus
        operation={operation({ status: 'failed', lastErrorCategory: 'name-collision', adoProjectUrl: null })}
        pending={false}
        onRetry={onRetry}
        onReconcile={jest.fn()}
        now={NOW}
      />,
    );
    expect(screen.getByTestId('provision-failure')).toHaveTextContent('Another project already uses this name');
    fireEvent.change(screen.getByLabelText('New project name'), { target: { value: 'Vendor intake 2' } });
    fireEvent.click(screen.getByTestId('provision-retry'));
    expect(onRetry).toHaveBeenCalledWith('Vendor intake 2');
  });

  it('asks the admin to check an unknown result instead of retrying', () => {
    const onReconcile = jest.fn();
    render(
      <ProvisionStatus operation={operation({ status: 'creation_unknown' })} pending={false} onRetry={jest.fn()} onReconcile={onReconcile} now={NOW} />,
    );
    expect(screen.queryByTestId('provision-retry')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('provision-reconcile'));
    expect(onReconcile).toHaveBeenCalled();
  });

  it('offers to resume a step that stopped moving', () => {
    const onRetry = jest.fn();
    render(
      <ProvisionStatus operation={operation({ updatedAt: '2026-12-17T11:50:00Z' })} pending={false} onRetry={onRetry} onReconcile={jest.fn()} now={NOW} />,
    );
    fireEvent.click(screen.getByTestId('provision-resume'));
    expect(onRetry).toHaveBeenCalledWith();
  });
});
