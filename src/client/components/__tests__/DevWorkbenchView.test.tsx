import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { DevWorkbenchView } from '../DevWorkbenchView';
import type { FeatureRequest } from '../../../shared/types/featureRequest';

const mockNavigate = jest.fn();
const mockStartMutateAsync = jest.fn();
const mockCloseMutateAsync = jest.fn();
const mockCompleteMutateAsync = jest.fn();
const mockStartLocalMutateAsync = jest.fn();
const mockStartCloudMutateAsync = jest.fn();
const mockCancelCloudMutateAsync = jest.fn();
const mockUseFeatureFlag = jest.fn().mockReturnValue(false);

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
}));

jest.mock('../../hooks/useAppShell', () => ({
  useAppShell: jest.fn(),
}));

jest.mock('../../hooks/useDevWorkbench', () => ({
  useAssignedBacklog: jest.fn(),
  useAssignedWorkItems: jest.fn(),
  useActiveSessions: jest.fn(),
  useStartDevSession: jest.fn(),
  useCloseDevSession: jest.fn(),
  useCompleteFeature: jest.fn(),
  useStartLocalFeature: jest.fn(),
  useStartCloudAgentRun: jest.fn(),
  useCloudAgentLaunchOptions: jest.fn().mockReturnValue({
    data: undefined,
    isLoading: false,
    error: null,
  }),
  useCloudAgentActivityStream: jest.fn(),
  useCloudAgentContext: jest.fn(),
  useCloudAgentRun: jest.fn(),
  useCloudAgentRunHistory: jest.fn(),
  useDevSession: jest.fn(),
  useCancelCloudAgentRun: jest.fn(),
  useSteerCloudAgentRun: jest.fn().mockReturnValue({ mutateAsync: jest.fn(), isPending: false }),
}));

jest.mock('../../hooks/useApexBacklog', () => ({
  useApexBacklogFeatures: jest.fn(),
}));

jest.mock('../../hooks/useProjectMenuConfig', () => ({
  useProjectMenuConfig: jest.fn(),
}));

jest.mock('../../hooks/useApexWorkItems', () => ({
  useAssignedBoardItems: jest.fn(),
}));

jest.mock('../../hooks/useFeatureFlags', () => ({
  useFeatureFlag: (...args: unknown[]) => mockUseFeatureFlag(...args),
  useFeatureFlags: jest.fn().mockReturnValue({ flags: {}, isLoading: false }),
}));

jest.mock('../StartLocalDevModal', () => ({
  __esModule: true,
  default: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="start-local-modal">
      <button type="button" onClick={onClose}>Close Local Modal</button>
    </div>
  ),
}));

jest.mock('../WorkItemContextModal', () => ({
  __esModule: true,
  default: ({ workItemId, title, onClose }: {
    workItemId: number;
    title: string;
    onClose: () => void;
  }) => (
    <div data-testid="my-work-item-context-modal">
      <span>Context for #{workItemId} {title}</span>
      <button type="button" onClick={onClose}>Close Item Context</button>
    </div>
  ),
}));

jest.mock('../FeatureContextModal', () => ({
  __esModule: true,
  default: ({ feature, intakeItem, viewMode, onClose }: {
    feature?: { featureId: string };
    intakeItem?: { id: string };
    viewMode?: string;
    onClose: () => void;
  }) => (
    <div data-testid="feature-context-modal">
      <span>Context for {viewMode === 'intake' ? intakeItem?.id : feature?.featureId}</span>
      <button type="button" onClick={onClose}>Close Context</button>
    </div>
  ),
}));

import { useAppShell } from '../../hooks/useAppShell';
import { useFeatureFlags } from '../../hooks/useFeatureFlags';
import {
  useAssignedBacklog,
  useAssignedWorkItems,
  useActiveSessions,
  useStartDevSession,
  useCloseDevSession,
  useCompleteFeature,
  useStartLocalFeature,
  useStartCloudAgentRun,
  useCloudAgentActivityStream,
  useCloudAgentContext,
  useCloudAgentRun,
  useCloudAgentRunHistory,
  useDevSession,
  useCancelCloudAgentRun,
  useCloudAgentLaunchOptions,
} from '../../hooks/useDevWorkbench';
import { useApexBacklogFeatures } from '../../hooks/useApexBacklog';
import { useProjectMenuConfig } from '../../hooks/useProjectMenuConfig';
import { useAssignedBoardItems } from '../../hooks/useApexWorkItems';
import type {
  ActiveDevSession,
  ApexBacklogGroup,
  CloudAgentRunSummary,
  LeftoverWorkSummary,
} from '../../../shared/types/devWorkbench';

afterEach(() => {
  jest.restoreAllMocks();
});

const workItems = [
  {
    id: 42,
    title: 'Implement login',
    workItemType: 'Feature',
    state: 'In Progress',
    assignedTo: 'jane@example.com',
    project: 'MaxView',
    tags: 'apex; wave-1',
  },
  {
    id: 99,
    title: 'Fix crash',
    workItemType: 'Bug',
    state: 'New',
    assignedTo: 'jane@example.com',
    project: 'MaxView',
  },
];

const assignedBacklogItems: FeatureRequest[] = [
  {
    id: 'fr-1',
    type: 'feature',
    title: 'Assigned intake feature',
    request: 'A detailed request that belongs in the assigned backlog.',
    advantage: 'Customer value',
    interviewId: null,
    submittedBy: 'user-1',
    sourceProject: 'MaxView',
    assignedTo: null,
    assignedToApex: false,
    status: 'new',
    aiStatus: 'complete',
    aiPriority: 'high',
    aiRisk: 'low',
    aiRationale: null,
    aiThreadId: null,
    teamPriority: 'critical',
    teamRisk: null,
    rank: null,
    reviewedBy: null,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
    linkedAdrs: [],
  },
];

const LocationSearch: React.FC = () => {
  const { search } = useLocation();
  return <div data-testid="location-search">{search}</div>;
};

function renderView(initialEntry = '/my-work') {
  return render(<DevWorkbenchView />, {
    wrapper: ({ children }) => (
      <MemoryRouter initialEntries={[initialEntry]}>
        <LocationSearch />
        {children}
      </MemoryRouter>
    ),
  });
}

function cloudRun(
  status: CloudAgentRunSummary['status'],
  overrides: Partial<CloudAgentRunSummary> = {},
): CloudAgentRunSummary {
  return {
    runId: 'run-1',
    status,
    prUrl: null,
    prStatus: 'none',
    finishedWithoutPr: false,
    terminalReason: null,
    checkResults: null,
    failingChecks: [],
    lastError: null,
    ...overrides,
    cloudAgentId: overrides.cloudAgentId ?? 'bc-agent-1',
    branchName: overrides.branchName ?? 'feature/apex-42-abc123',
    createdAt: overrides.createdAt ?? '2026-09-28T14:00:00.000Z',
  };
}

function mockCloudSession(
  run: CloudAgentRunSummary,
  leftoverWork: LeftoverWorkSummary | null = null,
) {
  (useActiveSessions as jest.Mock).mockReturnValue({
    data: [{
      id: 'cloud-session',
      workItemId: 42,
      status: 'in_progress',
      chatThreadId: null,
      branchName: null,
      prUrl: run.prUrl,
      createdAt: '2026-09-01T00:00:00Z',
      cloudAgentRun: run,
      leftoverWork,
    }],
  });
  (useCloudAgentRun as jest.Mock).mockReturnValue({ data: run, error: null });
  (useDevSession as jest.Mock).mockReturnValue({
    data: {
      id: 'cloud-session',
      cloudAgentRun: run,
      leftoverWork,
    },
  });
}

/** The assigned-work row for one item, so row-scoped nodes are queried per row. */
function workItemRow(itemId: number): HTMLElement {
  const row = screen.getByText(`#${itemId}`).closest('.item');
  if (!(row instanceof HTMLElement)) throw new Error(`No work item row for item ${itemId}`);
  return row;
}

/** The cloud run controls for one row, so row-scoped nodes are queried per row. */
function cloudRunControls(itemId: number): HTMLElement {
  const controls = screen.getByTestId(`my-work-cloud-run-status-${itemId}`).closest('[data-status]');
  if (!(controls instanceof HTMLElement)) throw new Error(`No cloud run controls for item ${itemId}`);
  return controls;
}

/** Row-scoped: every row with a cloud session renders its own summary button. */
function openRunDetails(itemId: number, status: RegExp): void {
  fireEvent.click(within(workItemRow(itemId)).getByRole('button', { name: status }));
}

describe('DevWorkbenchView', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (useFeatureFlags as jest.Mock).mockReturnValue({ flags: {}, isLoading: false });
    (useCloudAgentLaunchOptions as jest.Mock).mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
    });

    (useAppShell as jest.Mock).mockReturnValue({
      selectedProject: 'MaxView',
      isSuperAdmin: false,
      permissionsLoaded: true,
      can: () => false,
      isInAnyGroup: () => false,
    });
    (useAssignedBacklog as jest.Mock).mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
    });
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: workItems,
      isLoading: false,
      error: null,
    });
    (useActiveSessions as jest.Mock).mockReturnValue({ data: [] });
    (useStartDevSession as jest.Mock).mockReturnValue({
      mutateAsync: mockStartMutateAsync,
      error: null,
    });
    (useCloseDevSession as jest.Mock).mockReturnValue({
      mutateAsync: mockCloseMutateAsync,
    });
    (useCompleteFeature as jest.Mock).mockReturnValue({
      mutateAsync: mockCompleteMutateAsync,
      error: null,
    });
    (useStartLocalFeature as jest.Mock).mockReturnValue({
      mutateAsync: mockStartLocalMutateAsync,
      isPending: false,
      error: null,
    });
    (useStartCloudAgentRun as jest.Mock).mockReturnValue({
      mutateAsync: mockStartCloudMutateAsync,
      isPending: false,
      error: null,
    });
    (useCloudAgentRun as jest.Mock).mockReturnValue({
      data: null,
      error: null,
    });
    (useCloudAgentRunHistory as jest.Mock).mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
    });
    (useCloudAgentActivityStream as jest.Mock).mockReturnValue({
      events: [],
      isConnected: false,
      error: null,
    });
    (useCloudAgentContext as jest.Mock).mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
    });
    (useDevSession as jest.Mock).mockReturnValue({ data: undefined });
    (useCancelCloudAgentRun as jest.Mock).mockReturnValue({
      mutateAsync: mockCancelCloudMutateAsync,
      isPending: false,
      error: null,
    });
    mockUseFeatureFlag.mockReturnValue(false);
    (useApexBacklogFeatures as jest.Mock).mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
    });
    (useProjectMenuConfig as jest.Mock).mockReturnValue({
      enabledViews: [],
      isLoading: false,
    });
    (useAssignedBoardItems as jest.Mock).mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
    });
  });

  it('renders the My Work header and assigned work items', () => {
    renderView();

    expect(screen.getByRole('heading', { name: 'My Work' })).toBeInTheDocument();
    expect(screen.getByText('Implement login')).toBeInTheDocument();
    expect(screen.getByText('Fix crash')).toBeInTheDocument();
    expect(screen.getByText('#42')).toBeInTheDocument();
    expect(screen.getAllByText('Feature').length).toBeGreaterThan(0);
  });

  it('shows a loading state while work items are loading', () => {
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
    });

    renderView();

    expect(screen.getByText(/loading assigned work items/i)).toBeInTheDocument();
  });

  it('shows an error state when work items fail to load', () => {
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error('Network error'),
    });

    renderView();

    expect(screen.getByText(/failed to load work items/i)).toBeInTheDocument();
    expect(screen.getByText(/network error/i)).toBeInTheDocument();
  });

  it('shows an empty state when no work items are assigned', () => {
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
    });

    renderView();

    expect(screen.getByText(/no active work items assigned to you/i)).toBeInTheDocument();
    expect(screen.queryByTestId('my-work-ado-search-input')).not.toBeInTheDocument();
  });

  it('filters assigned work items by title, id, state, and cloud run', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: [
        ...workItems,
        {
          id: 77,
          title: 'Review comments',
          workItemType: 'Product Backlog Item',
          state: 'In Pull Request',
          assignedTo: 'jane@example.com',
          project: 'MaxView',
        },
      ],
      isLoading: false,
      error: null,
    });
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [{
        id: 'cloud-session',
        workItemId: 42,
        status: 'in_progress',
        chatThreadId: null,
        branchName: null,
        prUrl: null,
        createdAt: '2026-09-01T00:00:00Z',
        cloudAgentRun: cloudRun('running'),
      }],
    });

    renderView();

    fireEvent.change(screen.getByTestId('my-work-ado-search-input'), {
      target: { value: '#99' },
    });
    expect(screen.getByText('Fix crash')).toBeInTheDocument();
    expect(screen.queryByText('Implement login')).not.toBeInTheDocument();
    expect(screen.queryByText('Review comments')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-ado-clear-filters'));
    expect(screen.getByText('Implement login')).toBeInTheDocument();
    expect(screen.getByText('Review comments')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-ado-status-filter-in_pr'));
    expect(screen.getByText('Review comments')).toBeInTheDocument();
    expect(screen.queryByText('Implement login')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-ado-status-filter-all'));
    fireEvent.click(screen.getByTestId('my-work-ado-cloud-filter-running'));
    expect(screen.getByText('Implement login')).toBeInTheDocument();
    expect(screen.queryByText('Fix crash')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-ado-cloud-filter-failed'));
    expect(screen.getByTestId('my-work-ado-no-matches')).toHaveTextContent(
      /no work items match your search or filters/i,
    );
    fireEvent.click(screen.getByTestId('my-work-ado-empty-clear'));
    expect(screen.getByText('Fix crash')).toBeInTheDocument();
    expect(screen.getByText('Implement login')).toBeInTheDocument();
  });

  it('filters assigned work items by Bug, TBI, PBI, and Feature', () => {
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: [
        ...workItems,
        {
          id: 77,
          title: 'Review comments',
          workItemType: 'Product Backlog Item',
          state: 'In Pull Request',
          assignedTo: 'jane@example.com',
          project: 'MaxView',
        },
        {
          id: 12,
          title: 'Index the queue',
          workItemType: 'Technical Backlog Item',
          state: 'New',
          assignedTo: 'jane@example.com',
          project: 'MaxView',
        },
      ],
      isLoading: false,
      error: null,
    });

    renderView();

    expect(within(screen.getByTestId('my-work-ado-type-filters')).getByRole('button', { name: /^Any$/i }))
      .toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('my-work-ado-type-filter-bug'));
    expect(screen.getByText('Fix crash')).toBeInTheDocument();
    expect(screen.queryByText('Implement login')).not.toBeInTheDocument();
    expect(screen.queryByText('Review comments')).not.toBeInTheDocument();
    expect(screen.queryByText('Index the queue')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-ado-type-filter-tbi'));
    expect(screen.getByText('Index the queue')).toBeInTheDocument();
    expect(screen.queryByText('Fix crash')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-ado-type-filter-pbi'));
    expect(screen.getByText('Review comments')).toBeInTheDocument();
    expect(screen.queryByText('Index the queue')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-ado-type-filter-feature'));
    expect(screen.getByText('Implement login')).toBeInTheDocument();
    expect(screen.queryByText('Review comments')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-ado-clear-filters'));
    expect(screen.getByText('Fix crash')).toBeInTheDocument();
    expect(screen.getByText('Index the queue')).toBeInTheDocument();
    expect(screen.getByText('Review comments')).toBeInTheDocument();
  });

  it('holds cloud controls until active sessions load', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
    });

    renderView();

    expect(screen.queryByRole('button', { name: /^Start cloud agent$/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('my-work-cloud-status-loading-42')).toHaveTextContent('Loading cloud status…');
    expect(screen.getByTestId('my-work-cloud-status-loading-99')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^View Context$/i })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Start Local Development$/i })).not.toBeInTheDocument();
  });

  it('does not offer Start cloud agent when active sessions fail to load', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
    });

    renderView();

    expect(screen.queryByRole('button', { name: /^Start cloud agent$/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('my-work-cloud-status-unavailable-42')).toHaveTextContent(
      'Cloud status unavailable',
    );
  });

  it('PBI-002 VT flag-off: hides cloud controls and keeps View Context available', () => {
    renderView();
    expect(screen.queryByRole('button', { name: /^Start cloud agent$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Start Development$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Start Local Development$/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('my-work-ado-cloud-filters')).not.toBeInTheDocument();
    expect(screen.queryByText('Cloud agent')).not.toBeInTheDocument();
    expect(screen.getByTestId('my-work-ado-type-filters')).toBeInTheDocument();
    expect(screen.getByTestId('my-work-ado-status-filter-in_pr')).toHaveAttribute(
      'title',
      'State is In Pull Request',
    );
    expect(screen.getAllByRole('button', { name: /^View Context$/i })).toHaveLength(2);
  });

  it('keeps Start cloud agent enabled for an ineligible work item', async () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockStartCloudMutateAsync.mockResolvedValue({ sessionId: 'cloud-session', runId: 'run-1' });
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: [{
        ...workItems[0],
        state: 'In Pull Request',
        cloudAgentEligibility: {
          allowed: false,
          reason: 'Start Development is only available for New, Approved, Committed, In Progress, Active work items (current state: In Pull Request).',
        },
      }],
      isLoading: false,
      error: null,
    });

    renderView();

    expect(screen.queryByRole('button', { name: /why can't i start this/i })).not.toBeInTheDocument();
    const button = screen.getByRole('button', { name: /^Start cloud agent$/i });
    expect(button).toBeEnabled();
    fireEvent.click(button);

    await waitFor(() => {
      expect(mockStartCloudMutateAsync).toHaveBeenCalledWith({
        workItemId: 42,
        project: 'MaxView',
        intent: 'start',
      });
    });
  });

  it('PBI-002 AC-0: shows enabled cloud start beside View Context', async () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockStartCloudMutateAsync.mockResolvedValue({ sessionId: 'cloud-session', runId: 'run-1' });
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: [{
        ...workItems[0],
        cloudAgentEligibility: { allowed: true },
      }],
      isLoading: false,
      error: null,
    });

    renderView();
    expect(screen.queryByRole('button', { name: /^Start Development$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Start Local Development$/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^View Context$/i })).toBeInTheDocument();
    const cloudStart = screen.getByTestId('my-work-start-cloud-dev-btn');
    expect(cloudStart).toBeEnabled();
    fireEvent.click(cloudStart);

    await waitFor(() => {
      expect(mockStartCloudMutateAsync).toHaveBeenCalledWith({
        workItemId: 42,
        project: 'MaxView',
        intent: 'start',
      });
      expect(screen.getByTestId('my-work-cloud-run-status-42')).toHaveTextContent('Starting');
      expect(screen.getByTestId('my-work-cancel-cloud-run-42')).toBeInTheDocument();
    });
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('stacks assigned children under their feature, including a feature you are not assigned', () => {
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: [
        {
          id: 21,
          title: 'Complete WOTC During Onboarding',
          workItemType: 'Product Backlog Item',
          state: 'In Pull Request',
          assignedTo: 'jane@example.com',
          project: 'MaxView',
          parentId: 20,
        },
        {
          id: 22,
          title: 'Extend Document Management',
          workItemType: 'Technical Backlog Item',
          state: 'In Pull Request',
          assignedTo: 'jane@example.com',
          project: 'MaxView',
          parentId: 20,
        },
        {
          id: 20,
          title: 'WOTC lifecycle',
          workItemType: 'Feature',
          state: 'In Progress',
          assignedTo: 'someone-else@example.com',
          project: 'MaxView',
          groupingOnly: true,
        },
        {
          id: 99,
          title: 'Fix crash',
          workItemType: 'Bug',
          state: 'New',
          assignedTo: 'jane@example.com',
          project: 'MaxView',
        },
      ],
      isLoading: false,
      error: null,
    });

    renderView();

    const stack = screen.getByTestId('my-work-work-item-stack-20');
    expect(within(stack).getAllByTestId(/my-work-work-item-/).map((row) => row.getAttribute('data-testid'))).toEqual([
      'my-work-work-item-20',
      'my-work-work-item-21',
      'my-work-work-item-22',
    ]);
    expect(within(stack).getByText('WOTC lifecycle')).toBeInTheDocument();
    expect(within(stack).getByText('Not assigned to you')).toBeInTheDocument();
    expect(within(stack).queryByTestId('my-work-view-context-20')).not.toBeInTheDocument();
    expect(within(stack).getByTestId('my-work-view-context-21')).toBeInTheDocument();
    expect(screen.getByTestId('my-work-work-item-99')).toBeInTheDocument();
    expect(screen.queryByTestId('my-work-work-item-stack-99')).not.toBeInTheDocument();
  });

  it('starts a cloud agent on a parent feature that is not assigned to you', async () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockStartCloudMutateAsync.mockResolvedValue({ sessionId: 'cloud-session', runId: 'run-feature' });
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: [
        {
          id: 21,
          title: 'Complete WOTC During Onboarding',
          workItemType: 'Product Backlog Item',
          state: 'In Pull Request',
          assignedTo: 'jane@example.com',
          project: 'MaxView',
          parentId: 20,
        },
        {
          id: 20,
          title: 'WOTC lifecycle',
          workItemType: 'Feature',
          state: 'In Progress',
          assignedTo: 'someone-else@example.com',
          project: 'MaxView',
          groupingOnly: true,
        },
      ],
      isLoading: false,
      error: null,
    });

    renderView();

    const featureRow = screen.getByTestId('my-work-work-item-20');
    const start = within(featureRow).getByRole('button', { name: /^Start cloud agent$/i });
    expect(start).toBeEnabled();
    fireEvent.click(start);

    await waitFor(() => {
      expect(mockStartCloudMutateAsync).toHaveBeenCalledWith({
        workItemId: 20,
        project: 'MaxView',
        intent: 'start',
      });
    });
  });

  it('opens the feature group when filtering to PBI, TBI, or Bug', () => {
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: [
        {
          id: 20,
          title: 'WOTC lifecycle',
          workItemType: 'Feature',
          state: 'In Progress',
          assignedTo: 'someone-else@example.com',
          project: 'MaxView',
          groupingOnly: true,
        },
        {
          id: 21,
          title: 'Complete WOTC During Onboarding',
          workItemType: 'Product Backlog Item',
          state: 'In Pull Request',
          assignedTo: 'jane@example.com',
          project: 'MaxView',
          parentId: 20,
        },
        {
          id: 22,
          title: 'Extend Document Management',
          workItemType: 'Technical Backlog Item',
          state: 'New',
          assignedTo: 'jane@example.com',
          project: 'MaxView',
          parentId: 20,
        },
        {
          id: 23,
          title: 'Onboarding form crashes',
          workItemType: 'Bug',
          state: 'New',
          assignedTo: 'jane@example.com',
          project: 'MaxView',
          parentId: 20,
        },
      ],
      isLoading: false,
      error: null,
    });

    renderView();

    fireEvent.click(screen.getByTestId('my-work-stack-toggle-20'));
    expect(screen.queryByText('Complete WOTC During Onboarding')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-ado-type-filter-pbi'));
    expect(screen.getByText('WOTC lifecycle')).toBeInTheDocument();
    expect(screen.getByText('Complete WOTC During Onboarding')).toBeInTheDocument();
    expect(screen.queryByText('Extend Document Management')).not.toBeInTheDocument();
    expect(screen.queryByText('Onboarding form crashes')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-ado-type-filter-bug'));
    expect(screen.getByText('Onboarding form crashes')).toBeInTheDocument();
    expect(screen.queryByText('Complete WOTC During Onboarding')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-ado-type-filter-tbi'));
    expect(screen.getByText('Extend Document Management')).toBeInTheDocument();
    expect(screen.queryByText('Onboarding form crashes')).not.toBeInTheDocument();
  });

  it('opens View Context for an assigned work item', () => {
    renderView();

    expect(screen.queryByTestId('my-work-item-context-modal')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('my-work-view-context-42'));

    expect(screen.getByTestId('my-work-item-context-modal')).toHaveTextContent('Context for #42 Implement login');
    fireEvent.click(screen.getByRole('button', { name: 'Close Item Context' }));
    expect(screen.queryByTestId('my-work-item-context-modal')).not.toBeInTheDocument();
  });

  it.each([
    ['queued', 'Starting'],
    ['dispatched', 'Starting'],
    ['running', 'Running'],
  ] as const)(
    'PBI-003 AC-0 / PBI-004 AC-2: renders %s as %s with the same Cancel operation',
    async (status, label) => {
      mockUseFeatureFlag.mockReturnValue(true);
      mockCloudSession(cloudRun(status));
      mockCancelCloudMutateAsync.mockResolvedValue({ ok: true, status: 'cancelled' });

      renderView();

      const statusRegion = screen.getByTestId('my-work-cloud-run-status-42');
      expect(statusRegion).toHaveTextContent(label);
      expect(statusRegion.parentElement).toHaveAttribute('aria-live', 'polite');
      expect(screen.queryByTestId('my-work-resume-cloud-run-42')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('my-work-cancel-cloud-run-42'));

      await waitFor(() => {
        expect(mockCancelCloudMutateAsync).toHaveBeenCalledWith('cloud-session');
        expect(screen.getByTestId('my-work-cloud-run-status-42')).toHaveTextContent('Cancelled');
        expect(screen.getByTestId('my-work-resume-cloud-run-42')).toBeInTheDocument();
      });
    },
  );

  it('a cloud-only session keeps View Context available without the legacy start action', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('running'));

    renderView();

    expect(within(workItemRow(42)).queryByRole('button', { name: 'Start Development' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume Session' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close Session' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start Local Development' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'View Context' })).toHaveLength(2);
    expect(screen.getByTestId('my-work-cancel-cloud-run-42')).toBeInTheDocument();
  });

  it('opens cloud run details from the integrated status control', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('running'));

    renderView();
    openRunDetails(42, /view cloud agent run details: running/i);

    expect(screen.getByTestId('my-work-cloud-run-drawer-42')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Activity' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('my-work-cloud-run-drawer-status-42')).toHaveTextContent('Running');
    expect(screen.getByText('Updates will appear here when available.')).toBeInTheDocument();
    expect(screen.queryByText('Connecting')).not.toBeInTheDocument();
    expect(screen.queryByText('Container job')).not.toBeInTheDocument();
    expect(screen.queryByText('Execution')).not.toBeInTheDocument();
    expect(screen.queryByText('Run history')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-cloud-run-tab-details-42'));

    expect(screen.getAllByText('bc-agent-1').length).toBeGreaterThan(0);
    expect(screen.getByText('Run history')).toBeInTheDocument();
  });

  it('keeps the message box pinned below the activity for a running run', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('running'));

    renderView();
    openRunDetails(42, /view cloud agent run details: running/i);

    expect(screen.getByTestId('my-work-cloud-run-steer-42')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('my-work-cloud-run-tab-details-42'));
    expect(screen.getByTestId('my-work-cloud-run-steer-42')).toBeInTheDocument();
    expect(screen.queryByTestId('my-work-continue-cloud-run-run-1')).not.toBeInTheDocument();
  });

  it('offers Continue this agent in the footer once the run has finished', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('completed', { finishedWithoutPr: true }));

    renderView();
    openRunDetails(42, /view cloud agent run details: finished/i);

    expect(screen.queryByTestId('my-work-cloud-run-steer-42')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('my-work-continue-cloud-run-run-1'));

    expect(mockStartCloudMutateAsync).toHaveBeenCalledWith(expect.objectContaining({
      workItemId: 42,
      intent: 'resume',
      sourceRunId: 'run-1',
    }));
  });

  it('shows the failure reason under the drawer header', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('failed', { lastError: 'Container job failed.' }));

    renderView();
    openRunDetails(42, /view cloud agent run details: failed/i);

    expect(screen.getByTestId('my-work-cloud-run-drawer-error-42')).toHaveTextContent('Container job failed.');
  });

  it('folds earlier attempts that never started a cloud agent into one line', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    const current = cloudRun('running');
    mockCloudSession(current);
    const neverStarted = (runId: string): CloudAgentRunSummary => ({
      ...cloudRun('failed', { runId }),
      cloudAgentId: null,
    });
    (useCloudAgentRunHistory as jest.Mock).mockReturnValue({
      data: [current, neverStarted('run-old-1'), neverStarted('run-old-2')],
      isLoading: false,
      error: null,
    });

    renderView();
    openRunDetails(42, /view cloud agent run details: running/i);
    fireEvent.click(screen.getByTestId('my-work-cloud-run-tab-details-42'));

    expect(screen.getByTestId('my-work-cloud-run-history-never-started-42'))
      .toHaveTextContent('2 attempts never started a cloud agent');
    expect(screen.getByText('Current')).toBeInTheDocument();
  });

  it('loads the cloud agent context only after the Context tab is opened, then copies it', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('completed'));
    (useCloudAgentContext as jest.Mock).mockReturnValue({
      data: { markdown: '# Cloud agent context\n\n- Branch: `feature/x`\n' },
      isLoading: false,
      error: null,
    });
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    renderView();
    openRunDetails(42, /view cloud agent run details: /i);

    expect(useCloudAgentContext).not.toHaveBeenCalled();
    expect(screen.queryByTestId('my-work-cloud-context-text-42')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-work-cloud-run-tab-context-42'));

    expect(useCloudAgentContext).toHaveBeenLastCalledWith('bc-agent-1', true);
    expect(screen.getByTestId('my-work-cloud-context-text-42')).toHaveTextContent('Branch: `feature/x`');

    fireEvent.click(screen.getByTestId('my-work-copy-cloud-context-42'));
    expect(writeText).toHaveBeenCalledWith('# Cloud agent context\n\n- Branch: `feature/x`\n');
  });

  it('says context is unavailable when it cannot be loaded', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('completed'));
    (useCloudAgentContext as jest.Mock).mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error('boom'),
    });

    renderView();
    openRunDetails(42, /view cloud agent run details: /i);
    fireEvent.click(screen.getByTestId('my-work-cloud-run-tab-context-42'));

    expect(screen.getByText('Context is unavailable.')).toBeInTheDocument();
    expect(screen.getByTestId('my-work-copy-cloud-context-42')).toBeDisabled();
  });

  it('streams agent updates and tool activity into the cloud run drawer', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('running'));
    (useCloudAgentActivityStream as jest.Mock).mockReturnValue({
      isConnected: true,
      error: null,
      events: [
        {
          id: '1:assistant:0',
          kind: 'assistant',
          title: 'Agent update',
          detail: 'I found the affected route and am updating it.',
        },
        {
          id: 'tool:edit-1:running',
          kind: 'tool',
          title: 'edit',
          detail: 'Running',
          status: 'running',
        },
        {
          id: 'tool:edit-1:completed',
          kind: 'tool',
          title: 'edit',
          detail: 'Completed',
          status: 'completed',
        },
        {
          id: 'tool:grep-1:completed',
          kind: 'tool',
          title: 'grep_search',
          detail: 'Completed',
          status: 'completed',
        },
        {
          id: 'tool:grep-2:completed',
          kind: 'tool',
          title: 'grep_search',
          detail: 'Completed',
          status: 'completed',
        },
      ],
    });

    renderView();
    openRunDetails(42, /view cloud agent run details: running/i);

    const activity = screen.getByTestId('my-work-cloud-run-activity-42');
    expect(within(activity).getByText('I found the affected route and am updating it.'))
      .toBeInTheDocument();
    expect(within(activity).getByText('edit · grep_search ×2')).toBeInTheDocument();
    expect(within(activity).queryByText('Running')).not.toBeInTheDocument();
    expect(screen.getByText('Live')).toBeInTheDocument();
  });

  it('shows a terminal summary instead of connecting when no activity was recorded', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('completed', {
      prUrl: 'https://github.com/example/apex/pull/42',
      prStatus: 'abandoned',
    }));

    renderView();
    openRunDetails(42, /view cloud agent run details: completed/i);

    const activity = screen.getByTestId('my-work-cloud-run-activity-42');
    expect(within(activity).getByText('No activity recorded')).toBeInTheDocument();
    expect(within(activity).queryByText('Updates will appear here when available.')).not.toBeInTheDocument();
  });

  it('TBI-004 DoD-3: keeps an actual legacy session beside a live cloud run', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    const running = cloudRun('running');
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'cloud-session',
          workItemId: 42,
          status: 'in_progress',
          chatThreadId: null,
          branchName: null,
          prUrl: null,
          createdAt: '2026-09-02T00:00:00Z',
          cloudAgentRun: running,
        },
        {
          id: 'legacy-session',
          workItemId: 42,
          status: 'in_progress',
          chatThreadId: 'thread-1',
          branchName: 'feature/42',
          prUrl: null,
          createdAt: '2026-09-01T00:00:00Z',
        },
      ],
    });
    (useCloudAgentRun as jest.Mock).mockReturnValue({ data: running, error: null });

    renderView();

    expect(screen.queryByTestId('my-work-clear-progress-42')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume Session' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close Session' })).not.toBeInTheDocument();
    expect(screen.getByTestId('my-work-cancel-cloud-run-42')).toBeInTheDocument();
  });

  it('PBI-004 AC-0: disables Cancel and labels it Cancelling… while pending', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('running'));
    (useCancelCloudAgentRun as jest.Mock).mockReturnValue({
      mutateAsync: mockCancelCloudMutateAsync,
      isPending: true,
      error: null,
    });

    renderView();

    const cancel = screen.getByTestId('my-work-cancel-cloud-run-42');
    expect(cancel).toBeDisabled();
    expect(cancel).toHaveTextContent('Cancelling…');
  });

  it('PBI-005 AC-0: renders a stable accessible PR link and hides Resume when a PR exists', () => {
    const prUrl = 'https://github.com/example/apex/pull/42';
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('completed', { prUrl }));

    renderView();

    expect(screen.getByTestId('my-work-cloud-run-status-42')).toHaveTextContent('Completed');
    expect(screen.getByTestId('my-work-cloud-run-pr-42')).toHaveAttribute('href', prUrl);
    expect(within(cloudRunControls(42)).getByRole('link', { name: 'View PR' })).toBeInTheDocument();
    expect(screen.queryByTestId('my-work-resume-cloud-run-42')).not.toBeInTheDocument();
  });

  it.each([
    ['open', 'Open'],
    ['abandoned', 'Abandoned'],
    ['merged', 'Merged'],
  ] as const)(
    'PBI-007 AC-0 / accessibility: shows %s PR status as text beside the PR link',
    (prStatus, label) => {
      const prUrl = 'https://github.com/example/apex/pull/42';
      mockUseFeatureFlag.mockReturnValue(true);
      mockCloudSession(cloudRun('completed', { prUrl, prStatus }));

      renderView();

      const status = within(cloudRunControls(42)).getByTestId('my-work-row-pr-status');
      expect(status).toHaveTextContent(label);
      const prLink = screen.getByTestId('my-work-cloud-run-pr-42');
      expect(prLink.parentElement).toContainElement(status);
      expect(status.closest('[aria-live="polite"]')).not.toBeNull();
    },
  );

  it('PBI-007 AC-0 / accessibility: renders no PR status text when the PR status is none', () => {
    const prUrl = 'https://github.com/example/apex/pull/42';
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('completed', { prUrl, prStatus: 'none' }));

    renderView();

    expect(screen.getByTestId('my-work-cloud-run-pr-42')).toBeInTheDocument();
    expect(screen.queryByTestId('my-work-row-pr-status')).not.toBeInTheDocument();
  });

  it('PBI-007 AC-0 / accessibility: renders no PR status text when the run has no PR URL', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('completed', { prUrl: null, prStatus: 'open' }));

    renderView();

    expect(screen.queryByTestId('my-work-row-pr-status')).not.toBeInTheDocument();
  });

  it('PBI-008 AC-0: shows failing checks alongside the PR link from polled session detail', () => {
    const prUrl = 'https://github.com/example/apex/pull/42';
    const run = cloudRun('completed', { prUrl });
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(run, {
      failingChecks: [],
      missingPr: false,
      incompleteAcceptanceCriteria: [],
    });
    (useDevSession as jest.Mock).mockReturnValue({
      data: {
        id: 'cloud-session',
        cloudAgentRun: run,
        leftoverWork: {
          failingChecks: ['unit'],
          missingPr: false,
          incompleteAcceptanceCriteria: [],
        },
      },
    });

    renderView();

    const liveRegion = screen.getByTestId('my-work-cloud-run-pr-42').parentElement!;
    expect(liveRegion).toHaveAttribute('aria-live', 'polite');
    expect(within(liveRegion).getByRole('link', { name: 'View PR' })).toHaveAttribute('href', prUrl);
    expect(within(liveRegion).getByTestId('my-work-leftover-work-cloud-session'))
      .toHaveTextContent('Failing check: unit');
  });

  it('PBI-008 AC-1: shows missing PR as leftover text from the active-session fallback', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('completed', { finishedWithoutPr: true }), {
      failingChecks: [],
      missingPr: true,
      incompleteAcceptanceCriteria: [],
    });
    (useDevSession as jest.Mock).mockReturnValue({ data: undefined });

    renderView();

    expect(screen.queryByTestId('my-work-cloud-run-pr-42')).not.toBeInTheDocument();
    expect(screen.getByTestId('my-work-leftover-work-cloud-session'))
      .toHaveTextContent('No pull request was opened — no PR yet');
  });

  it.each<[string, LeftoverWorkSummary | null]>([
    ['null', null],
    ['clean', {
      failingChecks: [],
      missingPr: false,
      incompleteAcceptanceCriteria: [],
    }],
  ])('PBI-008 AC-2: %s leftover summary renders no list', (_label, leftoverWork) => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('completed'), leftoverWork);

    renderView();

    expect(screen.queryByTestId('my-work-leftover-work-cloud-session')).not.toBeInTheDocument();
  });

  it('PBI-008 AC-2: a clean polled detail clears stale active-session leftover work', () => {
    const run = cloudRun('completed');
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(run, {
      failingChecks: ['unit'],
      missingPr: false,
      incompleteAcceptanceCriteria: [],
    });
    (useDevSession as jest.Mock).mockReturnValue({
      data: {
        id: 'cloud-session',
        cloudAgentRun: run,
        leftoverWork: null,
      },
    });

    renderView();

    expect(screen.queryByTestId('my-work-leftover-work-cloud-session')).not.toBeInTheDocument();
  });

  it('PBI-008 VT flag-off: hides leftover work with all cloud controls', () => {
    mockUseFeatureFlag.mockReturnValue(false);
    mockCloudSession(cloudRun('completed'), {
      failingChecks: ['e2e'],
      missingPr: true,
      incompleteAcceptanceCriteria: [],
    });

    renderView();

    expect(screen.queryByTestId('my-work-leftover-work-cloud-session')).not.toBeInTheDocument();
    expect(screen.queryByTestId('my-work-cloud-run-status-42')).not.toBeInTheDocument();
  });

  it('PBI-005 AC-2 / PBI-006 AC-2: stays terminal and states the exact no-PR copy once', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('completed', { finishedWithoutPr: true }));

    renderView();

    const controls = cloudRunControls(42);
    expect(screen.getByTestId('my-work-cloud-run-status-42')).toHaveTextContent('Finished');
    expect(within(controls).getByTestId('current-run-checks-no-pr'))
      .toHaveTextContent('Run finished, no PR yet');
    expect(within(controls).getAllByText('Run finished, no PR yet')).toHaveLength(1);
    expect(screen.queryByTestId('my-work-cloud-run-pr-42')).not.toBeInTheDocument();
    expect(within(controls).queryByText(/passed/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('my-work-resume-cloud-run-42')).toBeInTheDocument();
  });

  it('PBI-006 AC-1 / TBI-005 DoD-1: names failing suites beside the PR link and stays Completed', () => {
    const prUrl = 'https://github.com/example/apex/pull/42';
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('completed', {
      prUrl,
      checkResults: [
        { kind: 'unit', outcome: 'failed' },
        { kind: 'e2e', outcome: 'passed' },
        { kind: 'wcag', outcome: 'failed' },
      ],
      failingChecks: ['unit', 'wcag'],
    }));

    renderView();

    const controls = cloudRunControls(42);
    expect(screen.getByTestId('my-work-cloud-run-status-42')).toHaveTextContent('Completed');
    const prLink = screen.getByTestId('my-work-cloud-run-pr-42');
    expect(prLink).toHaveAttribute('href', prUrl);
    expect(prLink.parentElement)
      .toContainElement(within(controls).getByTestId('current-run-checks-summary'));

    const failing = within(controls).getByTestId('current-run-checks-failing');
    expect(within(failing).getByText('Unit checks failed')).toBeInTheDocument();
    expect(within(failing).getByText('WCAG checks failed')).toBeInTheDocument();
    expect(within(failing).queryByText('E2E checks failed')).not.toBeInTheDocument();
    expect(screen.queryByTestId('my-work-resume-cloud-run-42')).not.toBeInTheDocument();
  });

  it('PBI-006 AC-0: shows the PR link with no failure indicator when every check passed', () => {
    const prUrl = 'https://github.com/example/apex/pull/42';
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('completed', {
      prUrl,
      checkResults: [
        { kind: 'unit', outcome: 'passed' },
        { kind: 'e2e', outcome: 'passed' },
        { kind: 'wcag', outcome: 'passed' },
      ],
      failingChecks: [],
    }));

    renderView();

    const controls = cloudRunControls(42);
    expect(screen.getByTestId('my-work-cloud-run-pr-42')).toHaveAttribute('href', prUrl);
    expect(within(controls).queryByTestId('current-run-checks-summary')).not.toBeInTheDocument();
    expect(within(controls).queryByTestId('current-run-checks-failing')).not.toBeInTheDocument();
  });

  it.each(['queue_ttl', 'cloud_agent_timeout'] as const)(
    'PBI-003 AC-2 / PBI-005 AC-1: maps %s to Timed out and Resume',
    (terminalReason) => {
      mockUseFeatureFlag.mockReturnValue(true);
      mockCloudSession(cloudRun('failed', { terminalReason }));

      renderView();

      expect(screen.getByTestId('my-work-cloud-run-status-42')).toHaveTextContent('Timed out');
      expect(screen.getByTestId('my-work-resume-cloud-run-42')).toBeInTheDocument();
    },
  );

  it('TBI-004 DoD-2: renders other failures as Failed and offers Resume', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('failed', { terminalReason: 'worker_lost' }));

    renderView();

    expect(screen.getByTestId('my-work-cloud-run-status-42')).toHaveTextContent('Failed');
    expect(screen.getByTestId('my-work-resume-cloud-run-42')).toBeInTheDocument();
  });

  it('shows launch failure detail when the run failed before dispatch', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    const message = 'Service-account validation for Azure DevOps repositories is not yet implemented';
    mockCloudSession(cloudRun('failed', { lastError: message }));

    renderView();

    expect(screen.getByTestId('my-work-cloud-run-status-42')).toHaveTextContent('Failed');
    expect(screen.getByTestId('my-work-cloud-run-error-42')).toHaveTextContent(message);
    expect(screen.getByTestId('my-work-resume-cloud-run-42')).toBeInTheDocument();
  });

  it('keeps a failed Cloud Agent session attached instead of showing Start again', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    const failedRun = cloudRun('failed', { lastError: 'Container job failed.' });
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [{
        id: 'cloud-session',
        workItemId: 42,
        status: 'failed',
        chatThreadId: null,
        branchName: failedRun.branchName,
        prUrl: null,
        createdAt: failedRun.createdAt,
        cloudAgentRun: failedRun,
      }],
    });
    (useCloudAgentRun as jest.Mock).mockReturnValue({ data: failedRun, error: null });

    renderView();

    expect(screen.getByTestId('my-work-cloud-run-status-42')).toHaveTextContent('Failed');
    expect(screen.queryByRole('button', { name: /^Start cloud agent$/i })).not.toBeInTheDocument();
  });

  it('PBI-004 AC-0: renders Cancelled and offers Resume', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('cancelled'));

    renderView();

    expect(screen.getByTestId('my-work-cloud-run-status-42')).toHaveTextContent('Cancelled');
    expect(screen.getByTestId('my-work-resume-cloud-run-42')).toBeInTheDocument();
  });

  it('PBI-005 AC-1: Resume starts a new run for the same work item and project', async () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('failed', { terminalReason: 'progress_timeout' }));
    mockStartCloudMutateAsync.mockResolvedValue({ sessionId: 'cloud-session', runId: 'run-2' });

    renderView();
    fireEvent.click(screen.getByTestId('my-work-resume-cloud-run-42'));

    await waitFor(() => {
      expect(mockStartCloudMutateAsync).toHaveBeenCalledWith({
        workItemId: 42,
        project: 'MaxView',
        intent: 'resume',
      });
    });
  });

  it('PBI-003 AC-1: retains the last good Running state across a poll error', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    const running = cloudRun('running');
    mockCloudSession(running);
    (useCloudAgentRun as jest.Mock).mockReturnValue({
      data: running,
      error: new Error('Transient poll failure'),
    });

    renderView();

    expect(screen.getByTestId('my-work-cloud-run-status-42')).toHaveTextContent('Running');
    expect(screen.getByTestId('my-work-cancel-cloud-run-42')).toBeInTheDocument();
  });

  it('PBI-004 AC-1/AC-3: shows a cancel rejection inline and retains current status', async () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockCloudSession(cloudRun('running'));
    mockCancelCloudMutateAsync.mockRejectedValue(new Error('Run is already terminal.'));

    renderView();
    fireEvent.click(screen.getByTestId('my-work-cancel-cloud-run-42'));

    expect(await screen.findByText('Run is already terminal.')).toBeInTheDocument();
    expect(screen.getByTestId('my-work-cloud-run-status-42')).toHaveTextContent('Running');
    expect(screen.getByTestId('my-work-cancel-cloud-run-42')).toBeInTheDocument();
  });

  it('PBI-002 AC-2/AC-3: shows start rejection inline without creating a visible run', async () => {
    mockUseFeatureFlag.mockReturnValue(true);
    mockStartCloudMutateAsync.mockRejectedValue(new Error('A live run already exists.'));
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: [{ ...workItems[0], cloudAgentEligibility: { allowed: true } }],
      isLoading: false,
      error: null,
    });

    renderView();
    fireEvent.click(screen.getByTestId('my-work-start-cloud-dev-btn'));

    expect(await screen.findByText('A live run already exists.')).toBeInTheDocument();
    expect(screen.queryByTestId('my-work-cloud-run-status-42')).not.toBeInTheDocument();
    expect(screen.getByTestId('my-work-start-cloud-dev-btn')).toBeInTheDocument();
  });

  it('opens the launch chooser and sends the selected skill without starting immediately', async () => {
    mockUseFeatureFlag.mockReturnValue(true);
    (useFeatureFlags as jest.Mock).mockReturnValue({
      flags: { 'cloud-agent-guided-launch': true },
      isLoading: false,
    });
    (useCloudAgentLaunchOptions as jest.Mock).mockReturnValue({
      data: {
        recommendedSkillPath: '.cursor/skills/dev-orchestrator/SKILL.md',
        recommendedModel: 'composer-2.5',
        reason: 'Feature work uses dev-orchestrator.',
        skills: [{
          name: 'dev-orchestrator',
          path: '.cursor/skills/dev-orchestrator/SKILL.md',
          description: 'Implements work',
        }],
        models: [{ id: 'composer-2.5', displayName: 'Composer' }],
        priorSkillPath: null,
        priorModel: null,
        priorCustomPrompt: null,
      },
      isLoading: false,
      error: null,
    });
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: [{ ...workItems[0], cloudAgentEligibility: { allowed: true } }],
      isLoading: false,
      error: null,
    });

    renderView();
    fireEvent.click(screen.getByTestId('my-work-start-cloud-dev-btn'));

    expect(screen.getByTestId('my-work-cloud-agent-launch-dialog')).toBeInTheDocument();
    expect(screen.getByText('Feature work uses dev-orchestrator.')).toBeInTheDocument();
    expect(mockStartCloudMutateAsync).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('cloud-agent-launch-custom-prompt'), {
      target: { value: 'Prefer the existing scheduler service.' },
    });

    fireEvent.click(screen.getByTestId('cloud-agent-launch-confirm'));
    await waitFor(() => {
      expect(mockStartCloudMutateAsync).toHaveBeenCalledWith({
        workItemId: 42,
        project: 'MaxView',
        intent: 'start',
        skillPath: '.cursor/skills/dev-orchestrator/SKILL.md',
        model: 'composer-2.5',
        customPrompt: 'Prefer the existing scheduler service.',
      });
    });
  });

  it('TBI-004 DoD-3: does not render cloud controls on app-native My Work', () => {
    mockUseFeatureFlag.mockReturnValue(true);
    (useAppShell as jest.Mock).mockReturnValue({
      selectedProject: 'Apex',
      isSuperAdmin: false,
      usesBoardWorkItems: false,
    });
    (useApexBacklogFeatures as jest.Mock).mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
    });

    renderView();

    expect(screen.queryByRole('button', { name: /^Start cloud agent$/i })).not.toBeInTheDocument();
  });

  it('does not add a session In Progress label beside the work item state', () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-1',
          workItemId: 42,
          status: 'in_progress',
          chatThreadId: 'thread-1',
          branchName: 'feature/42',
          createdAt: '2026-06-01T00:00:00Z',
        },
      ],
    });

    renderView();

    const row = screen.getByText('Implement login').parentElement!.parentElement!;
    expect(within(row).getAllByText('In Progress')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /clear progress/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /resume session/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /close session/i })).not.toBeInTheDocument();
  });
});

const apexBacklogGroups: ApexBacklogGroup[] = [
  {
    prdId: 'prd-1',
    prdTitle: 'PDF Assembly',
    epics: [
      {
        epicTitle: 'Core Platform',
        features: [
          {
            featureId: 'FEAT-001',
            featureTitle: 'Menu & Navigation',
            featurePriority: 'Must',
            epicTitle: 'Core Platform',
            prdId: 'prd-1',
            prdTitle: 'PDF Assembly',
            dependsOn: [],
            itemCount: 3,
            pbiCount: 2,
            tbiCount: 1,
          },
          {
            featureId: 'FEAT-002',
            featureTitle: 'Document Upload',
            featurePriority: 'Must',
            epicTitle: 'Core Platform',
            prdId: 'prd-1',
            prdTitle: 'PDF Assembly',
            dependsOn: ['FEAT-001'],
            itemCount: 5,
            pbiCount: 3,
            tbiCount: 2,
          },
        ],
      },
    ],
  },
];

function expandPrdAndEpic() {
  fireEvent.click(screen.getByRole('button', { name: /PDF Assembly/i }));
  fireEvent.click(screen.getByRole('button', { name: /Core Platform/i }));
}

function mockApexWorkbenchHooks(project = 'Apex') {
  (useAppShell as jest.Mock).mockReturnValue({
    selectedProject: project,
    usesBoardWorkItems: project.toLowerCase() === 'apex',
    permissionsLoaded: true,
    can: () => false,
    isInAnyGroup: () => false,
  });
  (useAssignedBacklog as jest.Mock).mockReturnValue({
    data: [],
    isLoading: false,
    error: null,
  });
  (useProjectMenuConfig as jest.Mock).mockReturnValue({
    enabledViews: [],
    isLoading: false,
  });
  (useAssignedBoardItems as jest.Mock).mockReturnValue({
    data: [],
    isLoading: false,
    error: null,
  });
  (useAssignedWorkItems as jest.Mock).mockReturnValue({
    data: undefined,
    isLoading: false,
    error: null,
  });
  (useActiveSessions as jest.Mock).mockReturnValue({ data: [] });
  (useStartDevSession as jest.Mock).mockReturnValue({
    mutateAsync: mockStartMutateAsync,
    error: null,
  });
  (useCloseDevSession as jest.Mock).mockReturnValue({
    mutateAsync: mockCloseMutateAsync,
  });
  (useCompleteFeature as jest.Mock).mockReturnValue({
    mutateAsync: mockCompleteMutateAsync,
    error: null,
  });
  (useStartLocalFeature as jest.Mock).mockReturnValue({
    mutateAsync: mockStartLocalMutateAsync,
    isPending: false,
    error: null,
  });
  (useApexBacklogFeatures as jest.Mock).mockReturnValue({
    data: apexBacklogGroups,
    isLoading: false,
    error: null,
  });
}

describe('filterApexBacklogByStatus', () => {
  const { filterApexBacklogByStatus, filterApexBacklogBySearch } = jest.requireActual('../DevWorkbenchView') as typeof import('../DevWorkbenchView');

  it('returns all groups for the All filter', () => {
    const result = filterApexBacklogByStatus(apexBacklogGroups, [], 'all');
    expect(result).toHaveLength(1);
    expect(result[0].epics[0].features).toHaveLength(2);
  });

  it('keeps only Ready features for the Ready filter', () => {
    const sessions: ActiveDevSession[] = [
      {
        id: 's1',
        workItemId: null,
        chatThreadId: null,
        branchName: null,
        status: 'completed',
        prUrl: null,
        createdAt: '2026-07-01T00:00:00Z',
        prdId: 'prd-1',
        featureId: 'FEAT-001',
      },
    ];
    const result = filterApexBacklogByStatus(apexBacklogGroups, sessions, 'ready');
    expect(result[0].epics[0].features.map((f) => f.featureId)).toEqual(['FEAT-002']);
  });

  it('keeps only Complete features for the Complete filter', () => {
    const sessions: ActiveDevSession[] = [
      {
        id: 's1',
        workItemId: null,
        chatThreadId: null,
        branchName: null,
        status: 'completed',
        prUrl: null,
        createdAt: '2026-07-01T00:00:00Z',
        prdId: 'prd-1',
        featureId: 'FEAT-001',
      },
    ];
    const result = filterApexBacklogByStatus(apexBacklogGroups, sessions, 'complete');
    expect(result[0].epics[0].features.map((f) => f.featureId)).toEqual(['FEAT-001']);
  });

  it('treats locallyCompleted keys as Complete before sessions refetch', () => {
    const result = filterApexBacklogByStatus(
      apexBacklogGroups,
      [],
      'complete',
      new Set(['prd-1:FEAT-001']),
    );
    expect(result[0].epics[0].features.map((f) => f.featureId)).toEqual(['FEAT-001']);
  });

  it('returns an empty list when nothing matches', () => {
    const result = filterApexBacklogByStatus(apexBacklogGroups, [], 'in_progress');
    expect(result).toEqual([]);
  });

  describe('filterApexBacklogBySearch', () => {
    it('returns all groups when the query is blank', () => {
      expect(filterApexBacklogBySearch(apexBacklogGroups, '  ')).toEqual(apexBacklogGroups);
    });

    it('matches PRD titles and keeps all nested features', () => {
      const result = filterApexBacklogBySearch(apexBacklogGroups, 'pdf');
      expect(result).toHaveLength(1);
      expect(result[0].prdTitle).toBe('PDF Assembly');
      expect(result[0].epics[0].features).toHaveLength(2);
    });

    it('matches Epic titles and keeps features under that epic', () => {
      const result = filterApexBacklogBySearch(apexBacklogGroups, 'core platform');
      expect(result[0].epics).toHaveLength(1);
      expect(result[0].epics[0].features).toHaveLength(2);
    });

    it('matches Feature titles and keeps only those features', () => {
      const result = filterApexBacklogBySearch(apexBacklogGroups, 'navigation');
      expect(result[0].epics[0].features.map((f) => f.featureId)).toEqual(['FEAT-001']);
    });

    it('matches feature ids case-insensitively', () => {
      const result = filterApexBacklogBySearch(apexBacklogGroups, 'feat-002');
      expect(result[0].epics[0].features.map((f) => f.featureId)).toEqual(['FEAT-002']);
    });

    it('returns an empty list when nothing matches', () => {
      expect(filterApexBacklogBySearch(apexBacklogGroups, 'zzzz-no-match')).toEqual([]);
    });
  });
});

describe('filterAssignedWorkItems', () => {
  const { filterAssignedWorkItems } = jest.requireActual('../DevWorkbenchView') as typeof import('../DevWorkbenchView');

  const items = [
    {
      id: 42,
      title: 'Implement login',
      workItemType: 'Feature',
      state: 'New',
      assignedTo: 'jane@example.com',
      project: 'MaxView',
    },
    {
      id: 99,
      title: 'Fix crash',
      workItemType: 'Bug',
      state: 'Active',
      assignedTo: 'jane@example.com',
      project: 'MaxView',
    },
    {
      id: 88,
      title: 'Prod outage in billing',
      workItemType: 'Production Issue',
      state: 'Active',
      assignedTo: 'jane@example.com',
      project: 'MaxView',
    },
    {
      id: 77,
      title: 'Review comments',
      workItemType: 'Product Backlog Item',
      state: 'In Pull Request',
      assignedTo: 'jane@example.com',
      project: 'MaxView',
    },
    {
      id: 12,
      title: 'Ship badge',
      workItemType: 'Product Backlog Item',
      state: 'In Progress',
      assignedTo: 'jane@example.com',
      project: 'MaxView',
    },
    {
      id: 55,
      title: 'Open pull request still New',
      workItemType: 'Feature',
      state: 'New',
      assignedTo: 'jane@example.com',
      project: 'MaxView',
    },
  ];

  const runs = new Map([
    [42, cloudRun('running')],
    [77, cloudRun('completed', { prStatus: 'open' as const, prUrl: 'https://example.test/pr/77' })],
    [12, cloudRun('failed', { runId: 'run-fail', terminalReason: 'cloud_agent_timeout' })],
    [55, cloudRun('completed', { runId: 'run-55', prStatus: 'open' as const, prUrl: 'https://example.test/pr/55' })],
    [99, cloudRun('cancelled', { runId: 'run-cancel' })],
  ]);

  function filter(options: {
    status?: 'all' | 'new' | 'in_progress' | 'in_pr';
    cloud?: 'all' | 'running' | 'completed' | 'failed';
    search?: string;
  }) {
    return filterAssignedWorkItems(items, {
      status: options.status ?? 'all',
      cloud: options.cloud ?? 'all',
      search: options.search ?? '',
      cloudRunByWorkItemId: runs,
    }).map((item) => item.id);
  }

  it('returns every item when search and filters are clear', () => {
    expect(filter({})).toEqual([42, 99, 88, 77, 12, 55]);
  });

  it('matches title and id, including a leading hash', () => {
    expect(filter({ search: 'LOGIN' })).toEqual([42]);
    expect(filter({ search: '#99' })).toEqual([99]);
    expect(filter({ search: '77' })).toEqual([77]);
    expect(filter({ search: '   ' })).toEqual([42, 99, 88, 77, 12, 55]);
    expect(filter({ search: 'missing' })).toEqual([]);
  });

  it('filters by New, In Progress or Active, and In Pull Request', () => {
    expect(filter({ status: 'new' })).toEqual([42, 55]);
    expect(filter({ status: 'in_progress' })).toEqual([99, 88, 12]);
    expect(filter({ status: 'in_pr' })).toEqual([77, 55]);
  });

  it('filters cloud runs and keeps live, finished, and failed together', () => {
    expect(filter({ cloud: 'running' })).toEqual([42]);
    expect(filter({ cloud: 'completed' })).toEqual([77, 55]);
    expect(filter({ cloud: 'failed' })).toEqual([12]);
  });

  it('treats queued and dispatched runs as running', () => {
    const queued = new Map(runs);
    queued.set(42, cloudRun('queued'));
    queued.set(99, cloudRun('dispatched', { runId: 'run-start' }));
    const ids = filterAssignedWorkItems(items, {
      status: 'all',
      cloud: 'running',
      search: '',
      cloudRunByWorkItemId: queued,
    }).map((item) => item.id);
    expect(ids).toEqual([42, 99]);
  });

  it('combines search with a status filter', () => {
    expect(filter({ search: 'badge', status: 'in_progress' })).toEqual([12]);
    expect(filter({ search: 'badge', status: 'new' })).toEqual([]);
  });

  it('filters by Bug, TBI, PBI, and Feature', () => {
    const withTbi = [
      ...items,
      {
        id: 8,
        title: 'Index the queue',
        workItemType: 'Technical Backlog Item',
        state: 'New',
        assignedTo: 'jane@example.com',
        project: 'MaxView',
      },
    ];
    const ids = (type: 'all' | 'bug' | 'production_issue' | 'tbi' | 'pbi' | 'feature') => filterAssignedWorkItems(withTbi, {
      status: 'all',
      type,
      cloud: 'all',
      search: '',
    }).map((item) => item.id);

    expect(ids('all')).toEqual([42, 99, 88, 77, 12, 55, 8]);
    expect(ids('bug')).toEqual([99]);
    expect(ids('production_issue')).toEqual([88]);
    expect(ids('tbi')).toEqual([8]);
    expect(ids('pbi')).toEqual([77, 12]);
    expect(ids('feature')).toEqual([42, 55]);
    expect(filterAssignedWorkItems(withTbi, {
      status: 'new',
      type: 'feature',
      cloud: 'all',
      search: '',
    }).map((item) => item.id)).toEqual([42, 55]);
  });

  it('leaves parent features that are only there for grouping out of the filter', () => {
    const ids = filterAssignedWorkItems([
      ...items,
      {
        id: 20,
        title: 'Parent only',
        workItemType: 'Feature',
        state: 'New',
        assignedTo: 'someone-else@example.com',
        project: 'MaxView',
        groupingOnly: true,
      },
    ], {
      status: 'all',
      type: 'all',
      cloud: 'all',
      search: '',
    }).map((item) => item.id);

    expect(ids).not.toContain(20);
  });
});

describe('stackAssignedWorkItems', () => {
  const { stackAssignedWorkItems } = jest.requireActual('../DevWorkbenchView') as typeof import('../DevWorkbenchView');

  const item = (
    id: number,
    workItemType: string,
    parentId: number | null = null,
    groupingOnly = false,
  ) => ({
    id,
    title: `${workItemType} ${id}`,
    workItemType,
    state: 'New',
    assignedTo: 'me',
    project: 'MaxView',
    parentId,
    ...(groupingOnly ? { groupingOnly: true } : {}),
  });

  it('puts PBIs, TBIs, and bugs under their feature', () => {
    const stacks = stackAssignedWorkItems([
      item(10, 'Feature'),
      item(11, 'Product Backlog Item', 10),
      item(12, 'Technical Backlog Item', 10),
      item(13, 'Bug', 10),
      item(14, 'Bug'),
    ]);

    expect(stacks).toEqual([
      {
        feature: expect.objectContaining({ id: 10 }),
        children: [
          expect.objectContaining({ id: 11 }),
          expect.objectContaining({ id: 12 }),
          expect.objectContaining({ id: 13 }),
        ],
      },
      {
        feature: null,
        children: [expect.objectContaining({ id: 14 })],
      },
    ]);
  });

  it('keeps a parent feature that is not assigned to you', () => {
    const stacks = stackAssignedWorkItems([
      item(21, 'Product Backlog Item', 20),
      item(20, 'Feature', null, true),
    ]);

    expect(stacks).toEqual([
      {
        feature: expect.objectContaining({ id: 20, groupingOnly: true }),
        children: [expect.objectContaining({ id: 21 })],
      },
    ]);
  });

  it('walks a bug up through its PBI to the feature', () => {
    const stacks = stackAssignedWorkItems([
      item(30, 'Feature'),
      item(31, 'Product Backlog Item', 30),
      item(32, 'Bug', 31),
    ]);

    expect(stacks).toEqual([
      {
        feature: expect.objectContaining({ id: 30 }),
        children: [
          expect.objectContaining({ id: 31 }),
          expect.objectContaining({ id: 32 }),
        ],
      },
    ]);
  });
});

describe('DevWorkbenchView — Apex backlog (Mark Complete)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockApexWorkbenchHooks();
  });

  it('uses the app-native PRD backlog for Amego instead of ADO work items', () => {
    mockApexWorkbenchHooks('Amego');

    renderView();

    expect(useAssignedWorkItems).toHaveBeenCalledWith(null);
    expect(useApexBacklogFeatures).toHaveBeenCalledWith('Amego');
    expect(screen.getByText('PDF Assembly')).toBeInTheDocument();
    expect(screen.queryByText('Implement login')).not.toBeInTheDocument();
  });

  it('defaults PRD and Epic sections to collapsed', () => {
    renderView();

    expect(screen.getByText('PDF Assembly')).toBeInTheDocument();
    expect(screen.queryByText('Menu & Navigation')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /PDF Assembly/i })).toHaveAttribute('aria-expanded', 'false');
  });

  it('searches by feature title and expands matching sections', () => {
    renderView();

    fireEvent.change(screen.getByRole('searchbox', { name: /search prds, epics, and features/i }), {
      target: { value: 'Upload' },
    });

    expect(screen.getByText('Document Upload')).toBeInTheDocument();
    expect(screen.queryByText('Menu & Navigation')).not.toBeInTheDocument();
  });

  it('searches by PRD title and shows nested features', () => {
    renderView();

    fireEvent.change(screen.getByRole('searchbox', { name: /search prds, epics, and features/i }), {
      target: { value: 'PDF Assembly' },
    });

    expect(screen.getByText('Menu & Navigation')).toBeInTheDocument();
    expect(screen.getByText('Document Upload')).toBeInTheDocument();
  });

  it('shows an empty search message when nothing matches', () => {
    renderView();

    fireEvent.change(screen.getByRole('searchbox', { name: /search prds, epics, and features/i }), {
      target: { value: 'no-such-item' },
    });

    expect(screen.getByText(/no prds, epics, or features match this search/i)).toBeInTheDocument();
  });

  it('renders status filter pills matching the interviews toolbar layout', () => {
    renderView();

    const toolbar = screen.getByRole('toolbar', { name: /filter features by status/i });
    expect(toolbar).toBeInTheDocument();
    expect(within(toolbar).getByRole('button', { name: /^All$/i })).toHaveAttribute('aria-pressed', 'true');
    expect(within(toolbar).getByRole('button', { name: /^Ready$/i })).toBeInTheDocument();
    expect(within(toolbar).getByRole('button', { name: /^In Progress$/i })).toBeInTheDocument();
    expect(within(toolbar).getByRole('button', { name: /^Complete$/i })).toBeInTheDocument();
  });

  it('filters the backlog when a status pill is selected', () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-completed-1',
          workItemId: 0,
          status: 'completed',
          chatThreadId: null,
          branchName: null,
          prUrl: null,
          createdAt: '2026-07-01T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
      ],
    });

    renderView();
    const toolbar = screen.getByRole('toolbar', { name: /filter features by status/i });
    fireEvent.click(within(toolbar).getByRole('button', { name: /^Complete/i }));
    expandPrdAndEpic();

    expect(screen.getByText('Menu & Navigation')).toBeInTheDocument();
    expect(screen.queryByText('Document Upload')).not.toBeInTheDocument();
  });

  it('shows an empty state when the filter matches nothing', () => {
    renderView();
    const toolbar = screen.getByRole('toolbar', { name: /filter features by status/i });
    fireEvent.click(within(toolbar).getByRole('button', { name: /^Complete/i }));
    expect(screen.getByText(/no features match this filter/i)).toBeInTheDocument();
  });

  it('renders features with Mark Complete buttons after expanding', () => {
    renderView();
    expandPrdAndEpic();

    expect(screen.getByText('Menu & Navigation')).toBeInTheDocument();
    expect(screen.getByText('Document Upload')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /mark complete/i })).toHaveLength(2);
  });

  it('shows Ready badge for features with no unmet dependencies', () => {
    renderView();
    expandPrdAndEpic();

    expect(screen.getAllByText('Ready').length).toBeGreaterThanOrEqual(1);
  });

  it('shows Blocked badge for features with unmet dependencies', () => {
    renderView();
    expandPrdAndEpic();

    expect(screen.getByText('Blocked by FEAT-001')).toBeInTheDocument();
  });

  it('calls completeFeature with the correct prdId and featureId', async () => {
    mockCompleteMutateAsync.mockResolvedValue({ ok: true, sessionId: 'session-new' });

    renderView();
    expandPrdAndEpic();
    const completeButtons = screen.getAllByRole('button', { name: /mark complete/i });
    fireEvent.click(completeButtons[0]);

    await waitFor(() => {
      expect(mockCompleteMutateAsync).toHaveBeenCalledWith({
        prdId: 'prd-1',
        featureId: 'FEAT-001',
        project: 'Apex',
      });
    });
  });

  it('keeps View Context and hides Start Local Development after Mark Complete', async () => {
    mockCompleteMutateAsync.mockResolvedValue({ ok: true, sessionId: 'session-new' });

    renderView();
    expandPrdAndEpic();

    const openRows = screen.getAllByRole('button', { name: /mark complete/i }).length;
    expect(screen.getAllByRole('button', { name: /start local development/i })).toHaveLength(openRows);
    expect(screen.getAllByRole('button', { name: /view context/i }).length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getAllByRole('button', { name: /mark complete/i })[0]);

    await waitFor(() => {
      expect(screen.getByText('Done')).toBeInTheDocument();
    });
    expect(screen.getAllByRole('button', { name: /start local development/i })).toHaveLength(openRows - 1);
    expect(screen.queryByRole('button', { name: /^Start Development$/i })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /view context/i }).length).toBeGreaterThanOrEqual(2);
  });

  it('completes only the selected feature and rolls parents up from all children', async () => {
    mockCompleteMutateAsync.mockResolvedValue({ ok: true, sessionId: 'session-new' });

    renderView();
    expandPrdAndEpic();
    fireEvent.click(screen.getAllByRole('button', { name: /mark complete/i })[0]);

    await waitFor(() => {
      expect(screen.getByTestId('my-work-feature-status-FEAT-001')).toHaveTextContent('Complete');
    });
    expect(screen.getByTestId('my-work-feature-status-FEAT-002')).toHaveTextContent('Ready');
    expect(screen.getByTestId('my-work-prd-status-prd-1')).toHaveTextContent('In Progress');
    expect(screen.getByTestId('my-work-epic-status-prd-1-0')).toHaveTextContent('In Progress');
    expect(screen.getAllByText('Done')).toHaveLength(1);
  });

  it('keeps View Context and hides Start Local Development when a feature is already complete', () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-completed-1',
          workItemId: 0,
          status: 'completed',
          chatThreadId: null,
          branchName: null,
          prUrl: null,
          createdAt: '2026-07-01T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
      ],
    });

    renderView();
    expandPrdAndEpic();

    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /start local development/i })).toHaveLength(
      screen.getAllByRole('button', { name: /mark complete/i }).length,
    );
    expect(screen.getAllByRole('button', { name: /view context/i }).length).toBeGreaterThanOrEqual(2);
  });

  it('shows Complete badge and Done label when a feature has a completed session', () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-completed-1',
          workItemId: 0,
          status: 'completed',
          chatThreadId: null,
          branchName: null,
          prUrl: null,
          createdAt: '2026-07-01T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
      ],
    });

    renderView();
    expandPrdAndEpic();

    expect(screen.getAllByText('Complete').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Done')).toBeInTheDocument();
  });

  it('unblocks dependent features when all dependencies are completed', () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-completed-1',
          workItemId: 0,
          status: 'completed',
          chatThreadId: null,
          branchName: null,
          prUrl: null,
          createdAt: '2026-07-01T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
      ],
    });

    renderView();
    expandPrdAndEpic();

    expect(screen.queryByText('Blocked by FEAT-001')).not.toBeInTheDocument();
    expect(screen.getAllByText('Ready').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('In Progress').length).toBeGreaterThanOrEqual(1);
  });

  it('rolls Ready status up to Epic and PRD when all features are Ready', () => {
    renderView();
    expandPrdAndEpic();

    expect(screen.getAllByText('Ready').length).toBeGreaterThanOrEqual(3);
  });

  it('rolls In Progress up to Epic and PRD when any feature is In Progress', () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-1',
          workItemId: 0,
          status: 'in_progress',
          chatThreadId: 'thread-1',
          branchName: 'feature/x',
          prUrl: null,
          createdAt: '2026-07-02T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
      ],
    });

    renderView();
    expandPrdAndEpic();

    expect(screen.getAllByText('In Progress').length).toBeGreaterThanOrEqual(3);
  });

  it('marks the feature In Progress and opens the local dev modal from Start Local Development', async () => {
    mockStartLocalMutateAsync.mockResolvedValue({ ok: true });

    renderView();
    expandPrdAndEpic();
    fireEvent.click(screen.getAllByRole('button', { name: /start local development/i })[0]);

    await waitFor(() => {
      expect(mockStartLocalMutateAsync).toHaveBeenCalledWith({
        prdId: 'prd-1',
        featureId: 'FEAT-001',
        project: 'Apex',
      });
    });
    expect(await screen.findByTestId('start-local-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /close local modal/i }));
    expect(screen.queryByTestId('start-local-modal')).not.toBeInTheDocument();
  });

  it('still opens the local dev modal when marking In Progress fails', async () => {
    mockStartLocalMutateAsync.mockRejectedValue(new Error('status write failed'));

    renderView();
    expandPrdAndEpic();
    fireEvent.click(screen.getAllByRole('button', { name: /start local development/i })[0]);

    expect(await screen.findByTestId('start-local-modal')).toBeInTheDocument();
  });

  it('allows Mark Complete while a feature is In Progress', async () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-1',
          workItemId: 0,
          status: 'in_progress',
          chatThreadId: 'thread-1',
          branchName: 'feature/x',
          prUrl: null,
          createdAt: '2026-07-02T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
      ],
    });
    mockCompleteMutateAsync.mockResolvedValue({ ok: true, sessionId: 'session-1' });

    renderView();
    expandPrdAndEpic();
    const completeButtons = screen.getAllByRole('button', { name: /mark complete/i });
    fireEvent.click(completeButtons[0]);

    await waitFor(() => {
      expect(mockCompleteMutateAsync).toHaveBeenCalledWith({
        prdId: 'prd-1',
        featureId: 'FEAT-001',
        project: 'Apex',
      });
    });
  });

  it('shows View Context on every feature including Complete and opens the modal', () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-completed-1',
          workItemId: 0,
          status: 'completed',
          chatThreadId: null,
          branchName: null,
          prUrl: null,
          createdAt: '2026-07-01T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
      ],
    });

    renderView();
    expandPrdAndEpic();

    const viewButtons = screen.getAllByRole('button', { name: /view context/i });
    expect(viewButtons.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole('button', { name: /^Start Development$/i })).not.toBeInTheDocument();

    fireEvent.click(viewButtons[0]);
    expect(screen.getByTestId('feature-context-modal')).toBeInTheDocument();
    expect(screen.getByText(/Context for FEAT-/i)).toBeInTheDocument();
  });

  it('shows Clear Progress for cloud and local in-progress sessions and never Resume/Close Session', () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-cloud',
          workItemId: 0,
          status: 'in_progress',
          chatThreadId: 'thread-1',
          branchName: 'feature/x',
          prUrl: null,
          createdAt: '2026-07-02T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
        {
          id: 'session-local',
          workItemId: 0,
          status: 'in_progress',
          chatThreadId: null,
          branchName: null,
          prUrl: null,
          createdAt: '2026-07-02T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-002',
        },
      ],
    });

    renderView();
    expandPrdAndEpic();

    expect(screen.getAllByRole('button', { name: /clear progress/i })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /resume session/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /close session/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Start Development$/i })).not.toBeInTheDocument();
  });
});

describe('DevWorkbenchView — Assigned Backlog', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockApexWorkbenchHooks();
    (useAssignedBacklog as jest.Mock).mockReturnValue({
      data: assignedBacklogItems,
      isLoading: false,
      error: null,
    });
  });

  it('renders Assigned Backlog first with item details and View Context', () => {
    renderView();
    const page = screen.getByTestId('my-work-page');
    const sections = within(page).getAllByRole('region');

    expect(sections[0]).toHaveAttribute('data-testid', 'my-work-assigned-backlog-section');
    expect(screen.getByTestId('my-work-assigned-backlog-row-fr-1')).toHaveTextContent('Assigned intake feature');
    expect(screen.getByTestId('my-work-assigned-backlog-row-fr-1')).toHaveTextContent(/critical/i);
    fireEvent.click(screen.getByTestId('my-work-assigned-backlog-view-context-fr-1'));
    expect(screen.getByText('Context for fr-1')).toBeInTheDocument();
  });

  it('always renders the exact Assigned Backlog empty copy', () => {
    (useAssignedBacklog as jest.Mock).mockReturnValue({ data: [], isLoading: false, error: null });
    renderView();
    expect(screen.getByText('No Apex Backlog items assigned to you.')).toBeInTheDocument();
  });

  it('opens a matching deep-linked item and clears the query params', async () => {
    const scrollIntoView = jest.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    renderView('/my-work?section=backlog&itemId=fr-1');

    await waitFor(() => {
      expect(screen.getByText('Context for fr-1')).toBeInTheDocument();
      expect(scrollIntoView).toHaveBeenCalled();
      expect(screen.getByTestId('location-search')).toHaveTextContent('');
    });
  });

  it('shows a toast and clears params when a deep-linked item is missing', async () => {
    renderView('/my-work?section=backlog&itemId=missing');

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/assigned backlog item is no longer available/i);
      expect(screen.getByTestId('location-search')).toHaveTextContent('');
    });
  });

  it('does not treat a failed assigned-backlog load as a missing deep-link', async () => {
    (useAssignedBacklog as jest.Mock).mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error('Network error'),
    });
    const { rerender } = renderView('/my-work?section=backlog&itemId=fr-1');

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Context for fr-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('location-search')).toHaveTextContent('?section=backlog&itemId=fr-1');

    (useAssignedBacklog as jest.Mock).mockReturnValue({
      data: assignedBacklogItems,
      isLoading: false,
      error: null,
    });
    rerender(<DevWorkbenchView />);

    await waitFor(() => {
      expect(screen.getByText('Context for fr-1')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('keeps the deep-link modal open when ADO work items finish loading', async () => {
    mockApexWorkbenchHooks('MaxView');
    (useAssignedBacklog as jest.Mock).mockReturnValue({
      data: assignedBacklogItems,
      isLoading: false,
      error: null,
    });
    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
    });
    const { rerender } = renderView('/my-work?section=backlog&itemId=fr-1');

    await waitFor(() => {
      expect(screen.getByText('Context for fr-1')).toBeInTheDocument();
    });

    (useAssignedWorkItems as jest.Mock).mockReturnValue({
      data: workItems,
      isLoading: false,
      error: null,
    });
    rerender(<DevWorkbenchView />);

    expect(screen.getByText('Context for fr-1')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Implement login')).toBeInTheDocument();
  });
});

describe('DevWorkbenchView — session-to-feature matching', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockApexWorkbenchHooks();
  });

  it('prefers active session over closed session for the same feature', () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-old-closed',
          workItemId: 0,
          status: 'closed',
          chatThreadId: null,
          branchName: 'feature/apex-feat-001-old',
          prUrl: null,
          createdAt: '2026-07-01T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
        {
          id: 'session-active',
          workItemId: 0,
          status: 'in_progress',
          chatThreadId: 'thread-2',
          branchName: 'feature/apex-feat-001-new',
          prUrl: null,
          createdAt: '2026-07-05T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
      ],
    });

    renderView();
    expandPrdAndEpic();

    expect(screen.getAllByText('In Progress').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Done')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /resume session/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /clear progress/i })).toBeInTheDocument();
  });

  it('closing feature 001 does not affect feature 002 session', async () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-feat-001',
          workItemId: 0,
          status: 'in_progress',
          chatThreadId: 'thread-1',
          branchName: 'feature/apex-feat-001',
          prUrl: null,
          createdAt: '2026-07-01T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
        {
          id: 'session-feat-002',
          workItemId: 0,
          status: 'in_progress',
          chatThreadId: 'thread-2',
          branchName: 'feature/apex-feat-002',
          prUrl: null,
          createdAt: '2026-07-02T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-002',
        },
      ],
    });
    mockCloseMutateAsync.mockResolvedValue({ ok: true });

    renderView();
    expandPrdAndEpic();

    const inProgressBadges = screen.getAllByText('In Progress');
    expect(inProgressBadges.length).toBeGreaterThanOrEqual(2);

    const clearButtons = screen.getAllByRole('button', { name: /clear progress/i });
    fireEvent.click(clearButtons[0]);

    await waitFor(() => {
      expect(mockCloseMutateAsync).toHaveBeenCalledWith('session-feat-001');
      expect(mockCloseMutateAsync).not.toHaveBeenCalledWith('session-feat-002');
    });
  });

  it('does not cross-reference sessions between different features', () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-feat-002',
          workItemId: 0,
          status: 'in_progress',
          chatThreadId: 'thread-2',
          branchName: 'feature/apex-feat-002',
          prUrl: null,
          createdAt: '2026-07-02T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-002',
        },
        {
          id: 'session-feat-001',
          workItemId: 0,
          status: 'in_progress',
          chatThreadId: 'thread-1',
          branchName: 'feature/apex-feat-001',
          prUrl: null,
          createdAt: '2026-07-01T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
      ],
    });

    renderView();
    expandPrdAndEpic();

    const inProgressBadges = screen.getAllByText('In Progress');
    expect(inProgressBadges.length).toBeGreaterThanOrEqual(2);

    const clearButtons = screen.getAllByRole('button', { name: /clear progress/i });
    expect(clearButtons).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /resume session/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /close session/i })).not.toBeInTheDocument();
  });

  it('shows In Progress with In PR note for a feature with a pushed session', () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-feat-001',
          workItemId: 0,
          status: 'in_progress',
          chatThreadId: 'thread-1',
          branchName: 'feature/apex-feat-001',
          prUrl: 'https://dev.azure.com/org/project/_git/repo/pullrequest/123',
          createdAt: '2026-07-01T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
      ],
    });

    renderView();
    expandPrdAndEpic();

    expect(screen.getAllByText('In Progress').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('In PR')).toBeInTheDocument();
  });

  it('with multiple sessions per feature, active session wins over older closed one regardless of array order', async () => {
    (useActiveSessions as jest.Mock).mockReturnValue({
      data: [
        {
          id: 'session-new-active',
          workItemId: 0,
          status: 'in_progress',
          chatThreadId: 'thread-new',
          branchName: 'feature/apex-feat-001-retry',
          prUrl: null,
          createdAt: '2026-07-05T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
        {
          id: 'session-old-closed',
          workItemId: 0,
          status: 'closed',
          chatThreadId: null,
          branchName: 'feature/apex-feat-001-first',
          prUrl: null,
          createdAt: '2026-07-01T00:00:00Z',
          prdId: 'prd-1',
          featureId: 'FEAT-001',
        },
      ],
    });
    mockCloseMutateAsync.mockResolvedValue({ ok: true });

    renderView();
    expandPrdAndEpic();

    expect(screen.getAllByText('In Progress').length).toBeGreaterThanOrEqual(1);

    const clearButton = screen.getByRole('button', { name: /clear progress/i });
    fireEvent.click(clearButton);

    await waitFor(() => {
      expect(mockCloseMutateAsync).toHaveBeenCalledWith('session-new-active');
    });
  });
});
