/**
 * Request a Product (V1) — requester response and Platform Admin review screens (plan Task 12).
 * Covers REV-03 (requester sees sent versions only), AGR-03 (acceptance text, current version),
 * EVAL-02 (file labels), REV-01 (stale draft), and the AI edit preview (AGR-01).
 */
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { RequestStatusView } from '../components/RequestAProduct/RequestStatusView';
import { ProposalReviewPage } from '../components/RequestAProduct/ProposalReviewPage';
import { observeCanvasHeight } from '../components/RequestAProduct/DecisionStudio';
import { ProductRequestQueuePage } from '../components/RequestAProduct/ProductRequestQueuePage';
import { RequestAProductPage } from '../components/RequestAProduct/RequestAProductPage';
import {
  ACCEPTANCE_DISCLAIMER,
  type ProductProposalContent,
} from '../../shared/types/productRequestProposal';
import type { IntakeEvaluation } from '../../shared/types/productRequestEvaluation';

const mockDetail = jest.fn();
const mockList = jest.fn();
const mockAdminDetail = jest.fn();
const mockQueue = jest.fn();
const mockSession = jest.fn();
const mockSend = jest.fn();
const mockThread = jest.fn();
jest.mock('../hooks/useAgentChatSession', () => ({
  useAgentChatSession: (...args: unknown[]) => mockSession(...args),
}));
jest.mock('../hooks/useHarnessModelPicker', () => ({
  useHarnessModelPicker: (model: string) => ({
    model,
    models: [],
    modelsLoading: false,
  }),
}));
jest.mock('../hooks/useProjects', () => ({
  useProjects: () => ({ data: [{ id: 'p1', name: 'Support & Sales' }] }),
}));
const mockMutations: Record<
  string,
  { mutateAsync: jest.Mock; mutate: jest.Mock; isPending: boolean }
> = {};

function mockMutation(name: string) {
  mockMutations[name] ??= {
    mutateAsync: jest.fn().mockResolvedValue({}),
    mutate: jest.fn(),
    isPending: false,
  };
  return mockMutations[name];
}

jest.mock('../hooks/useProductRequests', () => {
  class MockProductRequestApiError extends Error {
    status: number;
    body: Record<string, unknown>;
    constructor(status: number, body: Record<string, unknown>) {
      super(String(body.error ?? status));
      this.status = status;
      this.body = body;
    }
  }
  return {
    ProductRequestApiError: MockProductRequestApiError,
    postJson: (...args: unknown[]) => mockMutation('decisionPreview').mutateAsync(...args),
    useProductRequestDetail: (id: string) => mockDetail(id),
    useProductRequestList: () => mockList(),
    useCreateProductRequestDraft: () => mockMutation('createDraft'),
    useAcceptProposal: () => mockMutation('accept'),
    useDeclineProposal: () => mockMutation('declineProposal'),
    useRequestProposalChanges: () => mockMutation('requestChanges'),
    useReplyToClarification: () => mockMutation('reply'),
  };
});

jest.mock('../hooks/useProductRequestAdmin', () => ({
  useProductRequestQueue: () => mockQueue(),
  useAdminProductRequest: (id: string) => mockAdminDetail(id),
  useRunEvaluation: () => mockMutation('runEvaluation'),
  useAskClarification: () => mockMutation('askClarification'),
  useProposalThread: (...args: unknown[]) => mockThread(...args),
  useSaveProposalDraft: () => mockMutation('saveDraft'),
  useAddScreenshot: () => mockMutation('addScreenshot'),
  useApplySuggestion: () => mockMutation('applySuggestion'),
  useDiscardSuggestion: () => mockMutation('discardSuggestion'),
  useSendProposal: () => mockMutation('sendProposal'),
  useDeclineRequest: () => mockMutation('decline'),
  useRetryProvisioning: () => mockMutation('retryProvisioning'),
  useReconcileProvisioning: () => mockMutation('reconcileProvisioning'),
  useProvisioningPreview: () => ({ isPending: true }),
  useStartProvisioning: () => mockMutation('startProvisioning'),
}));

const { ProductRequestApiError } = jest.requireMock(
  '../hooks/useProductRequests'
) as {
  ProductRequestApiError: new (
    status: number,
    body: Record<string, unknown>
  ) => Error;
};

const proposal: ProductProposalContent = {
  outcome: 'Vendor requests are tracked in one place.',
  recommendation: 'build',
  rationale: 'No product fits the approval steps.',
  scopeIncluded: ['Request form', 'Approval tracker'],
  scopeExcluded: ['Payments'],
  phases: [{ name: 'Pilot', deliverables: ['Form', 'Tracker'] }],
  dependencies: [],
  risks: ['Adoption'],
  projectDecision: {
    decision: 'new-project',
    reason: 'A new team will own it.',
  },
  deliveryTime: {
    status: 'estimated',
    range: { min: 4, max: 6, unit: 'weeks' },
    basis: 'Similar intake tools',
  },
  oneTimeCost: { status: 'not-estimated', missing: 'Hosting choice' },
  recurringCost: {
    status: 'estimated',
    range: { min: 50, max: 150, currency: 'USD', interval: 'monthly' },
    basis: 'App Service',
  },
  assumptions: [],
  nextStep: 'Start the pilot.',
};

const idle = {
  isPending: false,
  isError: false,
  error: null,
  refetch: jest.fn(),
};

function requesterDetail(overrides: Record<string, unknown> = {}) {
  return {
    ...idle,
    data: {
      id: 'r1',
      status: 'awaiting_requester_review',
      answers: { title: 'Vendor intake tool' },
      submittedAt: '2026-12-17T10:00:00Z',
      attachments: [],
      activeProposalVersionId: 'v2',
      versions: [
        {
          id: 'v2',
          versionNumber: 2,
          content: proposal,
          sentAt: '2026-12-17T12:00:00Z',
        },
        {
          id: 'v1',
          versionNumber: 1,
          content: { ...proposal, outcome: 'Old outcome.' },
          sentAt: '2026-12-17T11:00:00Z',
        },
      ],
      decisions: [],
      messages: [],
      project: null,
      ...overrides,
    },
  };
}

beforeEach(() => {
  for (const key of Object.keys(mockMutations)) delete mockMutations[key];
  mockDetail.mockReset();
  mockAdminDetail.mockReset();
  mockSend.mockReset().mockResolvedValue(true);
  mockThread.mockReset().mockReturnValue({
    data: { threadId: 'private-thread', model: 'picked-model' },
  });
  mockSession.mockReset().mockReturnValue({
    send: mockSend,
    visibleMessages: [],
    canWrite: true,
    snapshotLoaded: true,
    terminalRevision: 0,
  });
  mockList.mockReturnValue({ ...idle, data: [] });
});

describe('requester response (REV-03, AGR-03)', () => {
  it('shows the current sent version with the acceptance disclaimer', () => {
    mockDetail.mockReturnValue(requesterDetail());
    render(<RequestStatusView requestId="r1" onBack={jest.fn()} />);
    expect(
      screen.getByRole('heading', { name: 'Proposal version 2' })
    ).toBeInTheDocument();
    expect(screen.getByTestId('acceptance-disclaimer')).toHaveTextContent(
      ACCEPTANCE_DISCLAIMER
    );
    const current = within(screen.getByTestId('proposal-view'));
    expect(current.getByTestId('proposal-outcome')).toHaveTextContent(
      'Vendor requests are tracked in one place.'
    );
    expect(current.getByTestId('proposal-one-time-cost')).toHaveTextContent(
      'Not yet estimated. Missing: Hosting choice'
    );
    expect(current.getByTestId('proposal-recurring-cost')).toHaveTextContent(
      'USD 50–150 per month'
    );
    expect(screen.getByTestId('proposal-version-1')).toBeInTheDocument();
  });

  it('accepts the version on screen', async () => {
    mockDetail.mockReturnValue(requesterDetail());
    render(<RequestStatusView requestId="r1" onBack={jest.fn()} />);
    fireEvent.click(screen.getByTestId('accept-proposal'));
    await waitFor(() =>
      expect(mockMutations.accept.mutateAsync).toHaveBeenCalledWith({
        proposalVersionId: 'v2',
      })
    );
  });

  it('explains a stale version and reloads', async () => {
    const detail = requesterDetail();
    mockDetail.mockReturnValue(detail);
    render(<RequestStatusView requestId="r1" onBack={jest.fn()} />);
    mockMutations.accept.mutateAsync.mockRejectedValueOnce(
      new ProductRequestApiError(409, {
        error: 'A newer proposal version exists. Reload to see it.',
        code: 'stale-version',
      })
    );
    fireEvent.click(screen.getByTestId('accept-proposal'));
    expect(await screen.findByTestId('request-action-error')).toHaveTextContent(
      'A newer proposal version exists'
    );
    expect(detail.refetch).toHaveBeenCalled();
  });

  it('needs a comment to ask for changes', async () => {
    mockDetail.mockReturnValue(requesterDetail());
    render(<RequestStatusView requestId="r1" onBack={jest.fn()} />);
    fireEvent.click(screen.getByTestId('request-changes-toggle'));
    const form = screen.getByTestId('request-changes-form');
    fireEvent.click(
      within(form).getByRole('button', { name: 'Send change request' })
    );
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Enter a comment.'
    );
    expect(mockMutations.requestChanges.mutateAsync).not.toHaveBeenCalled();

    fireEvent.change(within(form).getByLabelText('What should change?'), {
      target: { value: 'Add a weekly report' },
    });
    fireEvent.click(
      within(form).getByRole('button', { name: 'Send change request' })
    );
    await waitFor(() =>
      expect(mockMutations.requestChanges.mutateAsync).toHaveBeenCalledWith({
        proposalVersionId: 'v2',
        comment: 'Add a weekly report',
      })
    );
  });

  it('answers an open clarification question', async () => {
    mockDetail.mockReturnValue(
      requesterDetail({
        status: 'submitted',
        activeProposalVersionId: null,
        versions: [],
        messages: [
          {
            id: 'm1',
            kind: 'clarification_question',
            body: 'How many users?',
            createdAt: '2026-12-17T10:30:00Z',
          },
        ],
      })
    );
    render(<RequestStatusView requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('clarification-question')).toHaveTextContent(
      'How many users?'
    );
    fireEvent.change(screen.getByLabelText('Your answer'), {
      target: { value: 'About 40' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    await waitFor(() =>
      expect(mockMutations.reply.mutateAsync).toHaveBeenCalledWith({
        body: 'About 40',
      })
    );
  });

  it('shows the decline reason', () => {
    mockDetail.mockReturnValue(
      requesterDetail({
        status: 'declined',
        activeProposalVersionId: null,
        versions: [],
        messages: [
          {
            id: 'm2',
            kind: 'decline_reason',
            body: 'An existing tool covers this.',
            createdAt: '2026-12-17T10:30:00Z',
          },
        ],
      })
    );
    render(<RequestStatusView requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('decline-reason')).toHaveTextContent(
      'An existing tool covers this.'
    );
    expect(screen.queryByTestId('accept-proposal')).not.toBeInTheDocument();
  });

  it('shows the project link only once the project is ready', () => {
    mockDetail.mockReturnValue(
      requesterDetail({
        status: 'accepted',
        decisions: [
          {
            proposalVersionId: 'v2',
            decision: 'accepted',
            comment: null,
            decidedAt: '2026-12-17T13:00:00Z',
          },
        ],
      })
    );
    const { rerender } = render(
      <RequestStatusView requestId="r1" onBack={jest.fn()} />
    );
    expect(screen.queryByTestId('ado-project-link')).not.toBeInTheDocument();
    expect(screen.queryByTestId('accept-proposal')).not.toBeInTheDocument();

    mockDetail.mockReturnValue(
      requesterDetail({
        status: 'accepted',
        decisions: [
          {
            proposalVersionId: 'v2',
            decision: 'accepted',
            comment: null,
            decidedAt: '2026-12-17T13:00:00Z',
          },
        ],
        project: { url: 'https://dev.azure.com/contoso/Vendor' },
      })
    );
    rerender(<RequestStatusView requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('ado-project-link')).toHaveAttribute(
      'href',
      'https://dev.azure.com/contoso/Vendor'
    );
  });

  it('opens the request from a notification link', () => {
    mockDetail.mockReturnValue(requesterDetail());
    render(<RequestAProductPage openRequestId="r1" />);
    expect(screen.getByTestId('request-status-view')).toBeInTheDocument();
    expect(mockDetail).toHaveBeenCalledWith('r1');
  });
});

const evaluation: IntakeEvaluation = {
  verdict: 'needs-clarification',
  confidence: 'medium',
  priority: 'high',
  risk: 'low',
  techVelocity: 'stable',
  nativeBenefit: 'medium',
  audience: 'mixed',
  dataLeavesTenant: false,
  deliveryApproach: 'low-code-config',
  recommendedLane: 'fix-existing',
  recommendedTooling: ['Power Apps'],
  hostingRecommendation: 'azure-existing',
  operationalOwner: 'Procurement',
  reuseOpportunity: 'Reuse the vendor directory.',
  entersInterviewFlow: false,
  buildBuyRentSummary: 'Extend the current tool before buying a new one.',
  rationale: 'The existing license includes forms.',
  existingOverlap: 'Vendor portal',
  clarifyingQuestions: ['How many users?', 'Who signs off?'],
  assessment: {
    businessCase: 'Reduce the time spent tracking approvals.',
    requirements: ['Track open requests'],
    technicalApproach: 'Configure a form.',
    alternatives: 'Use a shared mailbox.',
    deliveryPlan: 'Pilot with one team.',
    financialAnalysis: 'No new license cost.',
    risks: ['Missing contacts'],
    assumptions: ['All users have accounts'],
    evidence: [
      {
        attachmentId: 'a1',
        page: 4,
        quote: '<b>Track each request</b>',
        finding: 'The team needs a tracker.',
      },
      {
        attachmentId: 'a2',
        page: null,
        quote: '40 users',
        finding: 'The pilot has 40 users.',
      },
    ],
  },
};

function adminView(overrides: Record<string, unknown> = {}) {
  return {
    ...idle,
    data: {
      id: 'r1',
      title: 'Vendor intake tool',
      requesterOid: 'owner',
      requesterName: 'Dana Ruiz',
      department: 'Procurement',
      status: 'submitted',
      answers: {
        request: 'A vendor form',
        problem: 'Lost emails',
        dataSensitivity: 'internal-only',
      },
      submittedAt: '2026-12-17T10:00:00Z',
      activeProposalVersionId: null,
      screenshots: [],
      attachments: [
        {
          id: 'a1',
          fileName: 'scope.pdf',
          contentType: 'application/pdf',
          byteSize: 2048,
          createdAt: '2026-12-17T10:00:00Z',
        },
      ],
      fileReview: [
        {
          attachmentId: 'a1',
          fileName: 'scope.pdf',
          status: 'included',
          truncated: false,
        },
      ],
      fileTextApproved: false,
      evaluationRuns: [
        {
          id: 'run1',
          attemptNumber: 1,
          status: 'draft_ready',
          bedrockModelId: 'haiku',
          errorCategory: null,
          failureDetail: null,
          allowFileText: false,
          fileContext: [
            {
              attachmentId: 'a1',
              fileName: 'scope.pdf',
              status: 'omitted',
              reason: 'file-text-not-approved',
            },
          ],
          result: { draftApplied: true },
          createdAt: '2026-12-17T10:01:00Z',
          completedAt: '2026-12-17T10:02:00Z',
        },
      ],
      draft: {
        revision: 3,
        content: proposal,
        fromAi: false,
        updatedAt: '2026-12-17T10:05:00Z',
      },
      suggestions: [],
      versions: [],
      decisions: [],
      messages: [],
      provisioning: null,
      ...overrides,
    },
  };
}

describe('Platform Admin review (EVAL-02, REV-01, AGR-01)', () => {
  it('keeps the canvas stable through fractional reflows and resizes on expansion and collapse', () => {
    const original = window.ResizeObserver;
    let notify: ResizeObserverCallback;
    const observer = { observe: jest.fn(), unobserve: jest.fn(), disconnect: jest.fn() };
    window.ResizeObserver = jest.fn((callback: ResizeObserverCallback) => {
      notify = callback;
      return observer;
    });
    const main = document.createElement('main');
    const measure = (height: number) => {
      const size = [{ blockSize: height, inlineSize: 800 }];
      notify([{
        target: main,
        contentRect: main.getBoundingClientRect(),
        borderBoxSize: size,
        contentBoxSize: size,
        devicePixelContentBoxSize: size,
      }], observer);
    };
    jest.useFakeTimers();
    try {
      const frame = document.createElement('iframe');
      const stop = observeCanvasHeight(frame, main);
      const resize = (height: number) => {
        measure(height);
        jest.advanceTimersByTime(20);
      };
      resize(600);
      for (const height of [600.25, 599.8, 601.1, 0, 600]) {
        resize(height);
        expect(frame.style.height).toBe('608px');
      }
      resize(820);
      expect(frame.style.height).toBe('828px');
      resize(600);
      expect(frame.style.height).toBe('608px');
      measure(900);
      stop();
      jest.advanceTimersByTime(20);
      expect(observer.disconnect).toHaveBeenCalled();
      expect(frame.style.height).toBe('608px');
    } finally {
      window.ResizeObserver = original;
      jest.useRealTimers();
    }
  });

  it('opens the saved plan, saves private inputs against its revision and keeps Undo after reload', async () => {
    const delivery = {
      platform: 'web', developers: 1, confidence: 'medium', basis: 'Admin-only estimate inputs', contingency: 25,
      stages: [{ phase: 'Pilot', release: 'MVP', development: 30, integration: 0, migration: 0, testing: 0,
        product: 10, waitWeeks: 0, dependency: 'Pilot users', acceptance: 'A user can submit a request.' }],
      resources: [{ item: 'Storage', unit: 'GB', category: 'hosting', monthlyUnits: 20 }],
    };
    const content = { ...proposal, delivery };
    mockAdminDetail.mockReturnValue(adminView({
      draft: { ...adminView().data.draft, content },
      revisions: [{ revision: 2, previous: proposal, updatedAt: '2026-12-16T10:00:00Z' }],
    }));
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    const planning = await screen.findByRole('region', { name: 'Delivery feasibility' });
    expect(planning).toHaveTextContent('Admin-only estimate inputs');
    fireEvent.click(within(planning).getByText(/Hosting and operations/));
    fireEvent.change(within(planning).getByLabelText('Engineer / hour'), { target: { value: '95' } });
    fireEvent.change(within(planning).getByLabelText('USD per GB'), { target: { value: '0.75' } });
    fireEvent.change(within(planning).getByLabelText('Source and date'), { target: { value: 'Private offer' } });
    expect(planning).toHaveTextContent('$15.00/month');
    fireEvent.click(within(planning).getByText('Save planning inputs'));
    expect(mockMutation('saveDraft').mutateAsync).toHaveBeenCalledWith(expect.objectContaining({
      baseRevision: 3, planningRates: expect.objectContaining({ engineer: 95,
        prices: [{ item: 'Storage', unit: 'GB', price: 0.75, source: 'Private offer' }] }),
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(mockMutation('saveDraft').mutateAsync).toHaveBeenCalledWith({ baseRevision: 3, restoreRevision: 2 });
    fireEvent.click(screen.getByTestId('preview-proposal'));
    const preview = await screen.findByTestId('requester-preview');
    expect(preview).toHaveTextContent('MVP · Pilot');
    expect(preview).not.toHaveTextContent(/Admin-only estimate inputs|Private offer/);
  });

  it('scrolls only the private transcript as Ask Apex streams', () => {
    mockAdminDetail.mockReturnValue(adminView());
    const page = render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    const transcript = screen.getByTestId('product-intake-chat-transcript');
    const end = transcript.lastElementChild as HTMLElement;
    end.scrollIntoView = jest.fn();
    Object.defineProperty(transcript, 'scrollHeight', { value: 950 });
    mockSession.mockReturnValue({ ...mockSession(), isRunning: true, streamingText: 'Comparing options' });
    page.rerender(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(transcript.scrollTop).toBe(950);
    expect(end.scrollIntoView).not.toHaveBeenCalled();
  });

  it('opens the private canvas automatically and reads only the cached result after a harness turn', async () => {
      const [run] = adminView().data.evaluationRuns;
      mockAdminDetail.mockReturnValue(adminView({
        draft: null, evaluationRuns: [{ ...run, status: 'clarification_needed', result: { evaluation } }],
      }));
      mockSession.mockReturnValue({
        send: mockSend, snapshotLoaded: true, canWrite: true, terminalRevision: 0,
        visibleMessages: [
          { id: 'q', role: 'user', text: 'Use the existing software?' },
          { id: 'a', role: 'agent', text: 'Try a pilot at two sites.' },
        ],
      });
      const generate = mockMutation('decisionPreview').mutateAsync;
      const initial = {
        id: 'first',
        document: {
          recommendation: 'Pilot the form', reason: 'Reuse our licenses', action: 'Choose sites',
          success: 'Faster approvals', owner: 'Operations', changeIf: 'Needs offline support',
          options: [{ name: 'Form', path: 'Reuse', time: 'One week', setup: [100, 100], annual: [10, 10],
            currency: 'USD', benefit: 'Faster', tradeoff: 'Limits', basis: 'Planning rate' }],
          sections: [], citations: [],
        }, files: [], warnings: [], sources: [],
      };
      generate.mockResolvedValueOnce(initial).mockResolvedValueOnce({
        ...initial, id: 'second', document: { ...initial.document, recommendation: 'Test a second site' },
      });
      const view = render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
      expect(screen.queryByTestId('decision-canvas')).not.toBeInTheDocument();
      expect(screen.getByTestId('preview-proposal')).toBeDisabled();
      const studio = within(await screen.findByTestId('decision-studio'));
      expect(screen.queryByText(/Try OpenUI|Generate brief|Add brief to my question/)).not.toBeInTheDocument();
      expect(await studio.findByText('Pilot the form')).toBeVisible();
      expect(generate).toHaveBeenCalledWith('/api/product-requests/admin/r1/canvas',
        { revision: 0, evaluationId: run.id, cachedOnly: true, update: false });
      expect(studio.getByText('USD 110')).toBeVisible();
      fireEvent.click(studio.getByRole('button', { name: '3 years' }));
      expect(studio.getByText('USD 130')).toBeVisible();
      expect(mockSend).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Update canvas from chat' }));
      expect(mockSend).toHaveBeenCalledWith(expect.stringContaining('using my latest decisions in this chat'), { model: 'picked-model' });
      mockSession.mockReturnValue({ ...mockSession(), terminalRevision: 1 });
      view.rerender(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
      expect(await studio.findByText('Test a second site')).toBeVisible();
      expect(studio.queryByText('Pilot the form')).not.toBeInTheDocument();
      expect(generate).toHaveBeenLastCalledWith('/api/product-requests/admin/r1/canvas',
        { revision: 0, evaluationId: run.id, cachedOnly: true, update: false });
      expect(generate).toHaveBeenCalledTimes(2);
      const content = { ...proposal, outcome: 'Test a second site' };
      generate.mockResolvedValueOnce({ content });
      fireEvent.click(screen.getByTestId('preview-proposal'));
      expect(await screen.findByTestId('requester-preview')).toHaveTextContent(content.outcome);
      expect(generate).toHaveBeenLastCalledWith('/api/product-requests/admin/r1/prepare-proposal',
        { revision: 0, evaluationId: run.id, canvasId: 'second' });
      expect(mockMutations.sendProposal.mutateAsync).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('send-proposal'));
      await waitFor(() => expect(mockMutations.sendProposal.mutateAsync).toHaveBeenCalledWith({
        draftRevision: 0, evaluationId: run.id, content,
      }));
      expect(mockMutations.saveDraft.mutateAsync).not.toHaveBeenCalled();
      expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('shows the queue waiting state separately from a queued AI run', () => {
    mockQueue.mockReturnValue({
      ...idle,
      data: [{ ...adminView().data, evaluationStatus: 'awaiting_ai_review' }],
    });
    render(<ProductRequestQueuePage onOpen={jest.fn()} onBack={jest.fn()} />);
    expect(screen.getByTestId('product-request-queue-row')).toHaveTextContent(
      'Awaiting AI review'
    );
  });

  it('waits for approval and distinguishes readable, shortened and unavailable files from a past run', async () => {
    const [file] = adminView().data.attachments;
    mockAdminDetail.mockReturnValue(
      adminView({
        evaluationRuns: [],
        draft: null,
        attachments: [
          file,
          { ...file, id: 'a2', fileName: 'cost.pptx' },
          { ...file, id: 'a3', fileName: 'scan.pdf' },
        ],
        fileReview: [
          {
            attachmentId: 'a2',
            fileName: 'cost.pptx',
            status: 'omitted',
            reason: 'human-review-only',
          },
          {
            attachmentId: 'a3',
            fileName: 'scan.pdf',
            status: 'omitted',
            reason: 'no-text',
          },
          {
            attachmentId: 'a1',
            fileName: 'scope.pdf',
            status: 'included',
            truncated: true,
          },
        ],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Awaiting AI review');
    expect(screen.queryByTestId('evaluation-run')).not.toBeInTheDocument();
    expect(screen.getByText('1 of 3 ready for AI')).toBeInTheDocument();
    const files = screen.getByTestId('review-attachments');
    expect(files).not.toHaveTextContent(/sent to AI|reviewed by AI/);
    const rows = within(files).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent(/scope.pdf.*Ready for AI.*shortened/);
    expect(rows[1]).toHaveTextContent(/cost.pptx.*human review only/);
    expect(rows[2]).toHaveTextContent(/scan.pdf.*no readable text/);
    expect(
      within(files).getByRole('link', { name: 'scope.pdf' })
    ).toHaveAttribute('download');
    expect(screen.getByTestId('review-evaluation')).toHaveTextContent(
      'reruns and AI edits'
    );
    expect(mockMutations.runEvaluation.mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Approve and evaluate with attachments',
      })
    );
    await waitFor(() =>
      expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenCalledWith({
        allowFileText: true,
      })
    );
  });

  it.each([
    [
      {
        attachmentId: 'a1',
        fileName: 'scope.pdf',
        status: 'omitted',
        reason: 'unreadable',
      },
    ],
    [undefined],
  ])(
    'does not offer to approve files without confirmed readable text (%j)',
    async (review) => {
      mockAdminDetail.mockReturnValue(
        adminView({
          evaluationRuns: [],
          fileReview: review ? [review] : undefined,
        })
      );
      render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
      expect(screen.getByTestId('run-evaluation')).toBeDisabled();
      expect(screen.getByTestId('review-attachments')).toHaveTextContent(
        review ? 'could not be read' : 'readiness unavailable'
      );
      fireEvent.click(screen.getByTestId('run-without-attachments'));
      await waitFor(() =>
        expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenCalledWith({
          allowFileText: false,
        })
      );
    }
  );

  it('offers approved files again and explains how to withdraw approval for AI edits', async () => {
    mockAdminDetail.mockReturnValue(adminView({ fileTextApproved: true }));
    const { rerender } = render(
      <ProposalReviewPage requestId="r1" onBack={jest.fn()} />
    );
    expect(screen.getByTestId('ai-edit-context')).toHaveTextContent(
      'approved attachments: scope.pdf'
    );
    expect(screen.getByTestId('review-evaluation')).toHaveTextContent(
      'withdraw approval'
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Evaluate with approved attachments' })
    );
    await waitFor(() =>
      expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenCalledWith({
        allowFileText: true,
      })
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Evaluate without attachments' })
    );
    await waitFor(() =>
      expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenLastCalledWith({
        allowFileText: false,
      })
    );
    mockAdminDetail.mockReturnValue(adminView({ fileTextApproved: false }));
    rerender(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('ai-edit-context')).toHaveTextContent(
      'do not use attachment text'
    );
    expect(screen.getByTestId('run-evaluation')).toHaveTextContent(
      'Approve and evaluate with attachments'
    );
  });

  it('runs a request with no files without asking for attachment approval', async () => {
    mockAdminDetail.mockReturnValue(
      adminView({ attachments: [], fileReview: [], evaluationRuns: [] })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(
      screen.queryByTestId('run-without-attachments')
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run evaluation' }));
    await waitFor(() =>
      expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenCalledWith({
        allowFileText: false,
      })
    );
  });

  it('shows the requester AI preference in the submitted answers', () => {
    mockAdminDetail.mockReturnValue(
      adminView({ answers: { aiPreference: 'not-sure' } })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(
      screen.getByText('AI features in the proposed product').nextElementSibling
    ).toHaveTextContent('Not sure');
  });

  it('labels files the AI did not read and offers a retry with file text', async () => {
    mockAdminDetail.mockReturnValue(adminView());
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('evaluation-file-context')).toHaveTextContent(
      'scope.pdf: not reviewed by AI. This evaluation did not include attachment text.'
    );
    expect(screen.getByTestId('evaluation-run')).toHaveTextContent(
      'no recorded summary or rationale'
    );
    expect(screen.getByTestId('ai-edit-context')).toHaveTextContent(
      'do not use attachment text'
    );
    expect(screen.queryByTestId('allow-file-text')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('run-evaluation'));
    await waitFor(() =>
      expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenCalledWith({
        allowFileText: true,
      })
    );
  });

  it('lets an admin replace a no-file evaluation on the old worker', async () => {
    const [previous] = adminView().data.evaluationRuns;
    mockAdminDetail.mockReturnValue(
      adminView({
        attachments: [],
        evaluationRuns: [
          {
            ...previous,
            fileContext: [],
            status: 'running',
            bedrockModelId: null,
          },
        ],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(
      screen.queryByTestId('run-without-attachments')
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run with Bedrock' }));
    await waitFor(() =>
      expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenCalledWith({
        allowFileText: false,
        replaceLegacy: true,
      })
    );
  });

  it('keeps approval explicit when replacing a legacy run with files', async () => {
    const [previous] = adminView().data.evaluationRuns;
    mockAdminDetail.mockReturnValue(
      adminView({
        evaluationRuns: [
          { ...previous, status: 'running', bedrockModelId: null },
        ],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    fireEvent.click(screen.getByTestId('run-evaluation'));
    await waitFor(() =>
      expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenCalledWith({
        allowFileText: true,
        replaceLegacy: true,
      })
    );
  });

  it.each([
    ['pending', 'queued'],
    ['running', 'running'],
  ])('shows a %s Bedrock evaluation and disables retry', (status, label) => {
    const [previous] = adminView().data.evaluationRuns;
    mockAdminDetail.mockReturnValue(
      adminView({
        evaluationRuns: [
          {
            ...previous,
            status,
            allowFileText: true,
            fileContext: [],
            result: null,
          },
        ],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(
      screen.getByText(
        `The evaluation is ${label}. This page updates when it finishes.`
      )
    ).toBeInTheDocument();
    expect(screen.getByTestId('evaluation-run')).toHaveTextContent(
      'Waiting for file details.'
    );
    expect(screen.getByTestId('run-evaluation')).toBeDisabled();
    expect(screen.getByTestId('run-without-attachments')).toBeDisabled();
  });

  it('gives one recovery instruction for a prior format failure and keeps file approval', async () => {
    const [previous] = adminView().data.evaluationRuns;
    mockAdminDetail.mockReturnValue(
      adminView({
        fileTextApproved: true,
        draft: null,
        evaluationRuns: [
          {
            ...previous,
            status: 'failed',
            result: null,
            allowFileText: true,
            errorCategory: 'invalid-output',
            failureDetail:
              'The Bedrock response did not match the evaluation format. Retry, or write the proposal by hand.',
          },
        ],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('evaluation-run-error')).toHaveTextContent(
      'No upload is needed.'
    );
    expect(screen.queryByText(/The Bedrock response/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Retry proposal only' })
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Re-evaluate with approved attachments',
      })
    );
    await waitFor(() =>
      expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenCalledWith({
        allowFileText: true,
      })
    );
  });

  it('shows only progress during drafting and offers proposal-only recovery when drafting stops', async () => {
    const [previous] = adminView().data.evaluationRuns;
    const saved = {
      ...previous,
      status: 'running',
      allowFileText: true,
      result: { evaluation: { ...evaluation, verdict: 'build' } },
      fileContext: [
        {
          attachmentId: 'a1',
          fileName: 'scope.pdf',
          status: 'included',
          truncated: false,
        },
      ],
    };
    mockAdminDetail.mockReturnValue(
      adminView({ fileTextApproved: true, evaluationRuns: [saved] })
    );
    const { rerender } = render(
      <ProposalReviewPage requestId="r1" onBack={jest.fn()} />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Apex is preparing the proposal'
    );
    expect(screen.queryByTestId('evaluation-summary')).not.toBeInTheDocument();
    expect(screen.queryByTestId('draft-view')).not.toBeInTheDocument();
    expect(screen.queryByTestId('decision-canvas')).not.toBeInTheDocument();
    expect(screen.getByTestId('run-evaluation')).toBeDisabled();
    const failed = {
      ...saved,
      status: 'failed',
      errorCategory: 'proposal-incomplete',
      failureDetail: 'The proposal did not pass checks for phases.',
    };
    mockAdminDetail.mockReturnValue(
      adminView({ fileTextApproved: true, evaluationRuns: [failed] })
    );
    rerender(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('evaluation-run-status')).toHaveTextContent(
      'Assessment ready'
    );
    expect(screen.getByTestId('evaluation-run-error')).toHaveTextContent(
      'Your current draft is unchanged.'
    );
    expect(screen.getByTestId('evaluation-summary')).toHaveTextContent(
      'scope.pdf · Page 4'
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry proposal only' })
    );
    await waitFor(() =>
      expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenCalledWith({
        allowFileText: true,
        retryProposalFrom: 'run1',
      })
    );
    mockAdminDetail.mockReturnValue(
      adminView({ fileTextApproved: false, evaluationRuns: [failed] })
    );
    rerender(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(
      screen.queryByRole('button', { name: 'Retry proposal only' })
    ).not.toBeInTheDocument();
  });

  it('keeps an admin draft separate until the admin explicitly takes the new proposal', async () => {
    const [previous] = adminView().data.evaluationRuns;
    const result = {
      evaluation: { ...evaluation, verdict: 'build' },
      draftApplied: false,
      notAppliedReason: 'manual-draft',
      proposal: { ...proposal, outcome: 'New suggested outcome' },
    };
    mockAdminDetail.mockReturnValue(
      adminView({ evaluationRuns: [{ ...previous, result }] })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(
      screen.getByRole('link', { name: 'Review current draft' })
    ).toHaveAttribute('href', '#draft-heading');
    fireEvent.click(
      screen.getByRole('button', { name: 'Review new proposal' })
    );
    expect(screen.getByTestId('replacement-preview')).toHaveTextContent(
      'New suggested outcome'
    );
    expect(mockMutations.saveDraft.mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep my draft' }));
    expect(await screen.findByTestId('draft-view')).toHaveTextContent(
      proposal.outcome
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Review new proposal' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use this proposal' }));
    await waitFor(() =>
      expect(mockMutations.saveDraft.mutateAsync).toHaveBeenCalledWith({
        baseRevision: 3,
        content: result.proposal,
      })
    );
    await screen.findByTestId('draft-view');
    fireEvent.click(screen.getByText(/Full evaluation ·/));
    fireEvent.click(screen.getByText('View the AI proposal separately'));
    expect(screen.getByTestId('unapplied-proposal')).toHaveTextContent(
      'New suggested outcome'
    );
    expect(screen.getByTestId('draft-view')).not.toHaveTextContent(
      'New suggested outcome'
    );
  });

  it('opens the working proposal first and keeps the assessment separate', async () => {
    const [previous] = adminView().data.evaluationRuns;
    const decision = {
      nextStep: 'Pilot in purchasing.',
      internalChecks: ['Verify the existing connector.'],
      options: [
        {
          name: 'Reuse the form',
          benefit: 'No migration',
          tradeoff: 'Limited routing',
        },
      ],
    };
    mockAdminDetail.mockReturnValue(
      adminView({
        answers: { budget: '$25,000', targetDate: '2027-12-01' },
        draft: { ...adminView().data.draft, fromAi: true },
        evaluationRuns: [
          {
            ...previous,
            result: {
              evaluation: { ...evaluation, verdict: 'build', decision },
              draftApplied: true,
            },
          },
        ],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.queryByTestId('draft-view')).not.toBeInTheDocument();
    expect(await screen.findByTitle('Interactive decision brief')).toBeVisible();
    const draft = screen.getByTestId('draft-view');
    expect(draft).not.toBeVisible();
    fireEvent.click(screen.getByText(/Saved proposal · revision/));
    expect(draft).toBeVisible();
    expect(draft).not.toHaveTextContent('Verify the existing connector.');
    expect(draft).toHaveTextContent('4–6 weeks');
    expect(draft).toHaveTextContent('Not yet estimated');
    expect(draft).toHaveTextContent('USD 50–150 per month');
    expect(screen.getByTestId('evaluation-run')).not.toHaveAttribute('open');
    expect(within(draft).getByText('Tracker')).toBeVisible();
    expect(screen.getByTestId('ai-suggestion')).toBeVisible();
    expect(mockMutations.sendProposal.mutateAsync).not.toHaveBeenCalled();
  });

  it('starts discovery from a saved evaluation and routes only the reviewed brief to a selected project', async () => {
    const [previous] = adminView().data.evaluationRuns;
    const assessment = {
      ...evaluation.assessment,
      alternatives:
        '(1) Build: flexible. Challenges include delivery time. (2) Buy: ready now.',
      evidence: [
        {
          attachmentId: 'a1',
          page: 3,
          finding: 'Potential annual savings of $23K.',
          quote: 'Private PDF passage',
        },
      ],
    };
    mockAdminDetail.mockReturnValue(
      adminView({
        draft: null,
        evaluationRuns: [
          {
            ...previous,
            status: 'clarification_needed',
            result: { evaluation: { ...evaluation, assessment } },
          },
        ],
      })
    );
    function Location() {
      const location = useLocation();
      return location.state ? (
        <div data-testid="handoff">
          {location.pathname + location.search} {JSON.stringify(location.state)}
        </div>
      ) : null;
    }
    render(
      <MemoryRouter>
        <ProposalReviewPage requestId="r1" onBack={jest.fn()} />
        <Location />
      </MemoryRouter>
    );
    fireEvent.click(await screen.findByText('Assessment details'));
    const canvas = screen.getByTestId('decision-canvas');
    const workspace = screen.getByTestId('review-assessment');
    expect(workspace).toContainElement(canvas);
    expect(workspace).toContainElement(screen.getByTestId('proposal-chat-input'));
    expect(screen.getByText('Private · Assessment')).toBeVisible();
    expect(screen.getByTestId('preview-proposal')).toBeDisabled();
    expect(screen.queryByText('Shorten the executive summary')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('What should we test first?'));
    expect(mockSend).toHaveBeenCalledWith(expect.stringContaining('Recommend the first option'), { model: 'picked-model' });
    expect(canvas).toHaveTextContent('Options to compare');
    const alternative = within(canvas).getByRole('button', { name: 'Buy' });
    fireEvent.click(alternative);
    expect(alternative).toHaveAttribute('aria-pressed', 'true');
    expect(canvas).toHaveTextContent('Potential annual savings of $23K.');
    expect(
      screen.queryByTestId('ask-clarification-form')
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start discovery' }));
    const brief = screen.getByLabelText('Requirements and assumptions');
    expect((brief as HTMLTextAreaElement).value).toContain('A vendor form');
    fireEvent.change(brief, {
      target: { value: 'Compare two options with procurement.' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Route to existing project' })
    );
    const open = screen.getByRole('button', {
      name: 'Open interview in project',
    });
    expect(open).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Existing project'), {
      target: { value: 'Support & Sales' },
    });
    fireEvent.click(open);
    const handoff = screen.getByTestId('handoff');
    expect(handoff).toHaveTextContent(
      '/backlog/interview/new?project=Support%20%26%20Sales'
    );
    expect(handoff).toHaveTextContent('Compare two options with procurement.');
    expect(handoff).not.toHaveTextContent('Private PDF passage');
    expect(mockMutations.askClarification.mutateAsync).not.toHaveBeenCalled();
    expect(mockMutations.runEvaluation.mutateAsync).not.toHaveBeenCalled();
  });

  it('only reruns a preliminary assessment with approved files when the admin requests it', async () => {
    const [previous] = adminView().data.evaluationRuns;
    mockAdminDetail.mockReturnValue(
      adminView({
        draft: null,
        fileTextApproved: true,
        evaluationRuns: [
          { ...previous, status: 'clarification_needed', allowFileText: true, result: { evaluation } },
        ],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    const workspace = within(screen.getByTestId('review-assessment'));
    expect(mockMutations.runEvaluation.mutateAsync).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
    fireEvent.click(workspace.getByRole('button', { name: 'Re-evaluate with approved files' }));
    await waitFor(() => expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenCalledWith({ allowFileText: true }));
    expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenCalledTimes(1);
    expect(mockMutations.askClarification.mutateAsync).not.toHaveBeenCalled();
  });

  it('shows a preliminary assessment with plain-text findings from the run snapshot and editable questions', async () => {
    const [previous] = adminView().data.evaluationRuns;
    mockAdminDetail.mockReturnValue(
      adminView({
        draft: null,
        evaluationRuns: [
          {
            ...previous,
            status: 'clarification_needed',
            allowFileText: true,
            fileContext: [
              {
                attachmentId: 'a2',
                fileName: 'users.txt',
                status: 'included',
                truncated: false,
              },
              {
                attachmentId: 'a1',
                fileName: 'original.pdf',
                status: 'included',
                truncated: true,
              },
            ],
            result: { evaluation, questions: ['How many users?'] },
          },
        ],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('evaluation-file-context')).toHaveTextContent(
      'original.pdf: sent to AI as reference text (shortened to fit)'
    );
    fireEvent.click(screen.getByRole('button', { name: /Review sources and evaluation/ }));
    fireEvent.click(screen.getByText(/Full evaluation ·/));
    fireEvent.click(screen.getByText('Document findings (2)'));
    const summary = screen.getByTestId('evaluation-summary');
    expect(summary).toHaveTextContent(
      'Preliminary assessment: Needs clarification'
    );
    expect(summary).toHaveTextContent('Low-code configuration');
    expect(summary).toHaveTextContent('Improve an existing system');
    expect(summary).toHaveTextContent('No new license cost.');
    expect(summary).toHaveTextContent('Missing contacts');
    expect(summary).toHaveTextContent('All users have accounts');
    const findings = within(
      screen.getByTestId('document-findings')
    ).getAllByRole('figure');
    expect(findings[0]).toHaveTextContent('original.pdf · Page 4');
    expect(findings[0]).toHaveTextContent('The team needs a tracker.');
    expect(findings[0]).toHaveTextContent('<b>Track each request</b>');
    expect(findings[1]).toHaveTextContent('users.txt');
    expect(findings[1]).not.toHaveTextContent('Page');
    fireEvent.click(
      screen.getByRole('button', { name: 'Request clarification' })
    );
    const field = screen.getByLabelText('Ask the requester a question');
    expect(field).toHaveValue('How many users?');
    fireEvent.change(field, { target: { value: 'Please confirm:' } });
    const buttons = screen.getAllByRole('button', { name: 'Use question' });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);
    fireEvent.click(buttons[1]);
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveValue(
      'Please confirm:\nHow many users?\nWho signs off?'
    );
    expect(mockMutations.askClarification.mutateAsync).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'Who approves the pilot?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
    await waitFor(() =>
      expect(mockMutations.askClarification.mutateAsync).toHaveBeenCalledWith({
        question: 'Who approves the pilot?',
      })
    );
  });

  it('separates unmatched findings and uncited documents from real source passages', () => {
    const [previous] = adminView().data.evaluationRuns;
    const assessment = {
      ...evaluation.assessment,
      evidence: evaluation.assessment!.evidence.slice(0, 1),
      citationReview: {
        uncitedAttachmentIds: ['a2'],
        unsupportedFindings: ['Confirm the pilot size.'],
        malformedCount: 1,
      },
    };
    mockAdminDetail.mockReturnValue(
      adminView({
        evaluationRuns: [
          {
            ...previous,
            status: 'draft_ready',
            fileContext: [
              {
                attachmentId: 'a1',
                fileName: 'scope.pdf',
                status: 'included',
                truncated: false,
              },
              {
                attachmentId: 'a2',
                fileName: 'users.txt',
                status: 'included',
                truncated: false,
              },
            ],
            result: { evaluation: { ...evaluation, assessment } },
          },
        ],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    const review = screen.getByTestId('citation-review');
    expect(review).toHaveTextContent('users.txt');
    expect(review).not.toHaveTextContent('scope.pdf');
    expect(review).toHaveTextContent('Confirm the pilot size.');
    expect(review).toHaveTextContent('Incomplete references omitted: 1');
    expect(screen.getByTestId('document-findings')).toHaveTextContent(
      'scope.pdf · Page 4'
    );
    expect(screen.getByTestId('document-findings')).not.toHaveTextContent(
      'Confirm the pilot size.'
    );
    expect(
      screen.queryByTestId('evaluation-run-error')
    ).not.toBeInTheDocument();
  });

  it('does not invent a missing summary, rationale or findings for an older evaluation', () => {
    const [previous] = adminView().data.evaluationRuns;
    const older = {
      ...evaluation,
      assessment: undefined,
      buildBuyRentSummary: '',
      rationale: ' ',
    };
    mockAdminDetail.mockReturnValue(
      adminView({
        evaluationRuns: [{ ...previous, result: { evaluation: older } }],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    const summary = screen.getByTestId('evaluation-summary');
    expect(summary).toHaveTextContent('did not include a summary');
    expect(summary).toHaveTextContent('did not include a rationale');
    expect(screen.queryByTestId('document-findings')).not.toBeInTheDocument();
  });

  it('keeps manual controls but offers no AI actions on regulated requests, even without a run', () => {
    mockAdminDetail.mockReturnValue(
      adminView({
        answers: { dataSensitivity: 'regulated' },
        evaluationRuns: [],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('review-evaluation')).toHaveTextContent(
      'Manual review only'
    );
    expect(screen.queryByTestId('run-evaluation')).not.toBeInTheDocument();
    expect(
      screen.queryByTestId('run-without-attachments')
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-suggestion')).not.toBeInTheDocument();
    expect(screen.getByTestId('edit-draft')).toBeEnabled();
    expect(
      screen.queryByRole('button', { name: 'Route to existing project' })
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Request clarification' })
    );
    expect(screen.getByTestId('ask-clarification-form')).toBeInTheDocument();
  });

  it('sends the draft revision on screen', async () => {
    mockAdminDetail.mockReturnValue(adminView());
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('draft-source')).toHaveTextContent(
      'Revision 3, edited by an admin'
    );
    expect(screen.queryByTestId('send-proposal')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('preview-proposal')).toBeEnabled());
    fireEvent.click(screen.getByTestId('preview-proposal'));
    expect(screen.queryByTestId('ai-suggestion')).not.toBeInTheDocument();
    expect(screen.queryByTestId('review-evaluation')).not.toBeInTheDocument();
    expect(screen.getByTestId('requester-preview')).toHaveTextContent(
      proposal.outcome
    );
    expect(mockMutations.sendProposal.mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('send-proposal'));
    await waitFor(() =>
      expect(mockMutations.sendProposal.mutateAsync).toHaveBeenCalledWith({
        draftRevision: 3,
        evaluationId: 'run1',
      })
    );
  });

  it('lets an admin review and edit a decline without sending a proposal', async () => {
    const content = {
      ...proposal, recommendation: 'decline', rationale: 'The existing service already supports this workflow.',
      options: [{ name: 'Existing portal', benefit: 'No migration', tradeoff: 'Limited routing' }],
    };
    mockAdminDetail.mockReturnValue(adminView({ draft: { revision: 3, content, fromAi: true } }));
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    await screen.findByTitle('Interactive decision brief');
    expect(screen.getByTestId('preview-proposal')).toBeDisabled();
    fireEvent.click(screen.getByTestId('decline-toggle'));
    const reason = screen.getByLabelText('Reason shown to the requester') as HTMLTextAreaElement;
    expect(reason.value).toContain(content.rationale);
    expect(reason.value).toContain('Existing portal');
    expect(mockMutations.decline.mutateAsync).not.toHaveBeenCalled();
    fireEvent.change(reason, { target: { value: 'Please use the existing portal.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm decline' }));
    await waitFor(() => expect(mockMutations.decline.mutateAsync).toHaveBeenCalledWith({
      reason: 'Please use the existing portal.',
    }));
    expect(mockMutations.sendProposal.mutateAsync).not.toHaveBeenCalled();
  });

  it('requires the admin to explain a decline that conflicts with a delivery recommendation', async () => {
    mockAdminDetail.mockReturnValue(adminView());
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    fireEvent.click(screen.getByTestId('decline-toggle'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm decline' }));
    expect(await screen.findByText(/Replace the prompt/)).toBeVisible();
    expect(mockMutations.decline.mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('decline-form')).not.toBeInTheDocument();
  });

  it('offers to include a new requester reply without silently approving files', async () => {
    mockAdminDetail.mockReturnValue(adminView({
      messages: [{ id: 'm', kind: 'clarification_reply', body: 'Start with 40 users.', createdAt: '2026-12-18T10:00:00Z' }],
    }));
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(within(screen.getByTestId('review-draft')).getByText('Start with 40 users.')).toBeVisible();
    expect(mockMutations.runEvaluation.mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Re-evaluate with reply/ }));
    await waitFor(() => expect(mockMutations.runEvaluation.mutateAsync).toHaveBeenCalledWith({ allowFileText: false }));
  });

  it('blocks sending a draft that is not ready and says why', () => {
    mockAdminDetail.mockReturnValue(
      adminView({
        draft: {
          revision: 1,
          content: { ...proposal, scopeIncluded: [] },
          fromAi: true,
          updatedAt: '',
        },
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('preview-proposal')).toBeDisabled();
    expect(screen.getByTestId('send-blockers')).toHaveTextContent(
      'scopeIncluded needs at least one item'
    );
  });

  it('offers to load the latest draft after a stale save', async () => {
    const view = adminView();
    mockAdminDetail.mockReturnValue(view);
    mockMutations.saveDraft = {
      mutateAsync: jest.fn().mockRejectedValue(
        new ProductRequestApiError(409, {
          error: 'The draft changed since you opened it.',
          code: 'stale-revision',
          currentRevision: 4,
        })
      ),
      mutate: jest.fn(),
      isPending: false,
    };
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    fireEvent.click(screen.getByTestId('edit-draft'));
    fireEvent.click(screen.getByTestId('proposal-save'));
    await waitFor(() =>
      expect(mockMutations.saveDraft.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ baseRevision: 3 })
      )
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Load the latest draft' })
    );
    expect(view.refetch).toHaveBeenCalled();
  });

  it('previews an AI edit and applies it only when asked', async () => {
    mockAdminDetail.mockReturnValue(
      adminView({
        suggestions: [
          {
            id: 's1',
            instruction: 'Add a weekly report',
            baseRevision: 3,
            status: 'ready',
            content: {
              ...proposal,
              outcome: 'Includes a weekly summary report.',
            },
            failureDetail: null,
            createdAt: '',
          },
        ],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(
      within(screen.getByTestId('suggestion-preview')).getByTestId(
        'proposal-outcome'
      )
    ).toHaveTextContent('weekly summary report');
    fireEvent.click(screen.getByRole('button', { name: 'Show original' }));
    expect(screen.getByTestId('draft-view')).toHaveTextContent(
      'Vendor requests are tracked'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show changes' }));
    expect(mockMutations.applySuggestion.mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('apply-suggestion'));
    await waitFor(() =>
      expect(mockMutations.applySuggestion.mutateAsync).toHaveBeenCalledWith(
        's1'
      )
    );
  });

  it('keeps manual review available when the private thread cannot open', async () => {
    const refetch = jest.fn();
    mockThread.mockReturnValue({ isError: true, refetch });
    mockAdminDetail.mockReturnValue(adminView());
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('product-intake-chat-load-error')).toBeVisible();
    fireEvent.click(screen.getByTestId('product-intake-chat-snapshot-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(mockSend).not.toHaveBeenCalled();
    expect(screen.getByTestId('edit-draft')).toBeEnabled();
    await waitFor(() => expect(screen.getByTestId('preview-proposal')).toBeEnabled());
  });

  it('asks a private question without editing or contacting the requester', async () => {
    const refetch = jest.fn();
    mockAdminDetail.mockReturnValue({ ...adminView(), refetch });
    const { rerender } = render(
      <ProposalReviewPage requestId="r1" onBack={jest.fn()} />
    );
    expect(mockSession).toHaveBeenCalledWith('private-thread', {
      harnessArea: 'product-intake',
    });
    fireEvent.change(screen.getByTestId('proposal-chat-input'), {
      target: { value: 'Who can see the report?' },
    });
    fireEvent.click(screen.getByTestId('proposal-chat-send'));
    await waitFor(() =>
      expect(mockSend).toHaveBeenCalledWith('Who can see the report?', {
        model: 'picked-model',
      })
    );
    mockSession.mockReturnValue({
      send: mockSend,
      canWrite: true,
      snapshotLoaded: true,
      terminalRevision: 1,
      visibleMessages: [
        {
          id: 'reply',
          role: 'agent',
          text: 'Check report access with payroll.',
        },
      ],
    });
    rerender(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(
      await screen.findByText('Check report access with payroll.')
    ).toBeVisible();
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(mockMutations.askClarification.mutateAsync).not.toHaveBeenCalled();
    expect(mockMutations.saveDraft.mutateAsync).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('preview-proposal')).toBeEnabled());
    fireEvent.click(screen.getByTestId('preview-proposal'));
    expect(
      screen.queryByText('Check report access with payroll.')
    ).not.toBeInTheDocument();
  });

  it('keeps the original revision for section edits and preserves reporting details', async () => {
    const content = {
      ...proposal,
      summary: 'Publish an attendance report.',
      highlights: [{ label: 'Target', value: 'Friday' }],
      options: [{ name: 'Export', benefit: 'Quick', tradeoff: 'Manual work' }],
      approach: [{ name: 'Filter', description: 'Select attendance by week.' }],
    };
    mockAdminDetail.mockReturnValue(
      adminView({ draft: { revision: 3, content } })
    );
    const { rerender } = render(
      <ProposalReviewPage requestId="r1" onBack={jest.fn()} />
    );
    fireEvent.click(await screen.findByText(/Saved proposal · revision/));
    expect(screen.getByTestId('draft-view')).toHaveTextContent('Friday');
    fireEvent.click(
      screen.getByRole('button', { name: 'Edit executive summary' })
    );
    fireEvent.change(screen.getByLabelText('Executive summary'), {
      target: { value: 'Share the report weekly.' },
    });
    mockAdminDetail.mockReturnValue(
      adminView({ draft: { revision: 4, content: proposal } })
    );
    rerender(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    fireEvent.click(screen.getByTestId('proposal-save'));
    await waitFor(() =>
      expect(mockMutations.saveDraft.mutateAsync).toHaveBeenCalledWith({
        baseRevision: 3,
        content: { ...content, summary: 'Share the report weekly.' },
      })
    );
  });

  it('shows private assessment details and calculated scores only while reviewing', async () => {
    const [run] = adminView().data.evaluationRuns;
    const assessment = {
      ...evaluation.assessment,
      architecture: [{ from: 'Time clock', flow: 'Timesheets', to: 'Payroll' }],
      coverage: [
        {
          requirement: 'Holidays',
          priority: 'High',
          solution: 'Check dates',
          gap: 'Verify calendar',
          phase: 'Pilot',
        },
      ],
    };
    mockAdminDetail.mockReturnValue(
      adminView({
        evaluationRuns: [
          {
            ...run,
            result: {
              evaluation: { ...evaluation, verdict: 'build', assessment },
            },
            fileContext: [
              {
                status: 'included',
                attachmentId: 'f1',
                fileName: 'inputs.xlsx',
                scores: [
                  {
                    label: 'Fit / 5',
                    sheet: 'Reporting',
                    rows: 2,
                    earned: 17,
                    possible: 20,
                    percent: 85,
                  },
                ],
              },
            ],
          },
        ],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    fireEvent.click(await screen.findByText(/Saved proposal · revision/));
    fireEvent.click(screen.getByText(/Requirements and coverage/));
    expect(screen.getByRole('progressbar')).toHaveValue(85);
    expect(screen.getByText('Verify calendar')).toBeVisible();
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'no results' },
    });
    expect(screen.getByText('No matching requirements.')).toBeVisible();
    fireEvent.click(screen.getByTestId('preview-proposal'));
    expect(screen.queryByText(/Time clock/)).not.toBeInTheDocument();
    expect(screen.queryByText(/17\/20/)).not.toBeInTheDocument();
  });

  it('requests a scoped AI edit and undoes only the revision it applied', async () => {
    mockAdminDetail.mockReturnValue(adminView());
    const { rerender } = render(
      <ProposalReviewPage requestId="r1" onBack={jest.fn()} />
    );
    fireEvent.click(screen.getByText('Shorten the executive summary'));
    await waitFor(() =>
      expect(mockSend).toHaveBeenCalledWith(
        expect.stringContaining('executive summary'),
        { model: 'picked-model' }
      )
    );
    expect(mockMutations.saveDraft.mutateAsync).not.toHaveBeenCalled();
    const content = { ...proposal, summary: 'Test the intake form.' };
    mockAdminDetail.mockReturnValue(
      adminView({
        suggestions: [
          { id: 'edit', baseRevision: 3, status: 'ready', content },
        ],
      })
    );
    rerender(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('preview-proposal')).toBeDisabled();
    fireEvent.click(screen.getByTestId('apply-suggestion'));
    await screen.findByText('The AI edit was applied to the draft.');
    mockAdminDetail.mockReturnValue(
      adminView({ draft: { revision: 4, content } })
    );
    rerender(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(mockMutations.saveDraft.mutateAsync).toHaveBeenCalledWith({
        baseRevision: 4,
        content: proposal,
      })
    );
  });

  it('does not silently replace a preview when the draft changes', async () => {
    mockAdminDetail.mockReturnValue(adminView());
    const { rerender } = render(
      <ProposalReviewPage requestId="r1" onBack={jest.fn()} />
    );
    await waitFor(() => expect(screen.getByTestId('preview-proposal')).toBeEnabled());
    fireEvent.click(screen.getByTestId('preview-proposal'));
    mockAdminDetail.mockReturnValue(
      adminView({
        draft: {
          revision: 4,
          content: { ...proposal, outcome: 'Different outcome' },
        },
      })
    );
    rerender(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('requester-preview')).not.toHaveTextContent(
      'Different outcome'
    );
    expect(screen.getByTestId('send-proposal')).toBeDisabled();
  });

  it('shows why a regulated request has no AI result', () => {
    mockAdminDetail.mockReturnValue(
      adminView({
        draft: null,
        evaluationRuns: [
          {
            id: 'run1',
            attemptNumber: 1,
            status: 'failed',
            errorCategory: 'ai-not-allowed',
            failureDetail: 'Regulated data is not sent to AI.',
            allowFileText: false,
            fileContext: [
              {
                attachmentId: 'a1',
                fileName: 'scope.pdf',
                status: 'omitted',
                reason: 'ai-not-allowed',
              },
            ],
            result: null,
            createdAt: '',
            completedAt: null,
          },
        ],
      })
    );
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByTestId('evaluation-run-error')).toHaveTextContent(
      'AI is not allowed for this request. Review it by hand.'
    );
    expect(screen.getByTestId('edit-draft')).toHaveTextContent(
      'Write the draft by hand'
    );
  });

  it('tells a non-admin they cannot review', () => {
    mockAdminDetail.mockReturnValue({
      ...idle,
      isError: true,
      error: new ProductRequestApiError(403, { error: 'Forbidden' }),
      data: undefined,
    });
    render(<ProposalReviewPage requestId="r1" onBack={jest.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Only Platform Admins can review product requests.'
    );
  });
});
