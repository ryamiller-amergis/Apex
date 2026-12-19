import type { ReactNode } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { InterviewChatView } from '../InterviewChatView';

// ── Module mocks ───────────────────────────────────────────────────────────────

const mockLinkInterviewMutateAsync = jest.fn();
const mockNavigate = jest.fn();
const mockPersistStagedLinksMutateAsync = jest.fn();

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
}));

jest.mock('../../hooks/useAppShell', () => ({
  useAppShell: jest.fn(() => ({
    selectedProject: 'MaxView',
    can: jest.fn(() => true),
    isInAnyGroup: jest.fn(() => true),
    permissionsLoaded: true,
  })),
}));

// Flag-off / ready stub — these suites render without QueryClientProvider.
jest.mock('../../hooks/useProjectRepositoryReadiness', () => ({
  useProjectRepositoryReadiness: jest.fn(() => ({
    isReady: true,
    message: null,
    readiness: null,
    isLoading: false,
    isFetching: false,
    flagEnabled: false,
  })),
  PROJECT_REPOSITORY_NOT_READY_MESSAGE:
    'A project administrator must clone this repository before repository-dependent AI work can run.',
}));

jest.mock('../../hooks/useFeatureRequests', () => ({
  useLinkFeatureRequestInterview: () => ({
    mutateAsync: mockLinkInterviewMutateAsync,
  }),
}));

const mockUseBrainstormInterviewSource = jest.fn((..._args: unknown[]) => ({
  data: undefined as unknown,
  isLoading: false,
  isError: false,
}));
const mockRecordBrainstormInterview = jest.fn();

jest.mock('../../hooks/useBrainstormInterviewHandoff', () => ({
  useBrainstormInterviewSource: (...args: unknown[]) => mockUseBrainstormInterviewSource(...args),
  useRecordBrainstormInterview: () => ({ mutateAsync: mockRecordBrainstormInterview }),
}));

jest.mock('../../hooks/useLinkedContext', () => ({
  usePersistStagedLinks: () => ({
    mutateAsync: mockPersistStagedLinksMutateAsync,
  }),
}));

jest.mock('../LinkedContextPicker', () => ({
  LinkedContextPicker: ({
    mode,
    project,
    stagedSelections = [],
    onStagedSelectionsChange,
    onClose,
  }: {
    mode: string;
    project: string;
    stagedSelections?: Array<{ type: 'adr' | 'design-module'; id: string; label: string }>;
    onStagedSelectionsChange?: (
      selections: Array<{ type: 'adr' | 'design-module'; id: string; label: string }>,
    ) => void;
    onClose?: () => void;
  }) => (
    <section
      data-testid="mock-linked-context-picker"
      data-mode={mode}
      data-project={project}
    >
      <span>{stagedSelections.map((selection) => selection.label).join(', ')}</span>
      <button
        type="button"
        onClick={() =>
          onStagedSelectionsChange?.([
            { type: 'adr', id: 'adr-invalid', label: 'Legacy ADR' },
            {
              type: 'design-module',
              id: 'module-valid',
              label: 'Payments Module',
            },
          ])
        }
      >
        Stage linked context
      </button>
      <button
        type="button"
        onClick={onClose}
        data-testid="linked-context-close"
      >
        Close
      </button>
    </section>
  ),
}));

jest.mock('../../hooks/useChatThreads', () => ({
  useSkillRepos: jest.fn(() => ({
    data: [{ id: 'repo-1', name: 'MaxView', defaultBranch: 'main' }],
  })),
  useSkillList: jest.fn(() => ({
    data: [
      {
        id: 'skill-1',
        name: 'grill-with-docs',
        path: '.cursor/skills/grill-with-docs/SKILL.md',
      },
    ],
  })),
  useStartChat: jest.fn(() => ({ mutateAsync: jest.fn(), isPending: false })),
  useChatThread: jest.fn(() => ({ data: null })),
}));

jest.mock('../../hooks/useProjectSkillConfig', () => ({
  useProjectSkillConfig: jest.fn(() => ({ data: null })),
  useGlobalDefaultModel: jest.fn(() => ({ data: { key: 'defaultModel', value: 'composer-2' } })),
  useAvailableModels: jest.fn(() => ({
    data: [
      { id: 'composer-2', displayName: 'Composer 2' },
      { id: 'claude-opus-4-6', displayName: 'Claude Opus 4.6' },
    ],
    isLoading: false,
  })),
}));

jest.mock('../../hooks/useInterviews', () => ({
  useCreateInterview: jest.fn(),
  useInterview: jest.fn(() => ({ data: null, isLoading: true, isError: false })),
  useUpdateInterviewStatus: jest.fn(() => ({ mutateAsync: jest.fn(), isPending: false })),
  useUpdateInterviewTitle: jest.fn(() => ({ mutateAsync: jest.fn(), isPending: false })),
  useCreatePrd: jest.fn(() => ({ mutateAsync: jest.fn(), isPending: false })),
  useDeleteInterview: jest.fn(() => ({ mutate: jest.fn(), isPending: false })),
  useActiveUsers: jest.fn(() => ({ data: [], isLoading: false })),
}));

jest.mock('../SectionOwnerModal', () => ({
  SectionOwnerModal: jest.fn(),
}));

jest.mock('../../hooks/useChatStream', () => ({
  useChatStream: jest.fn(() => ({
    messages: [],
    streamingText: '',
    status: 'idle',
  })),
}));

jest.mock('../../hooks/useChatAttachments', () => ({
  useChatAttachments: jest.fn(() => ({
    attachments: [],
    attachmentError: null,
    addFiles: jest.fn(),
    addTextAttachments: jest.fn(),
    removeAttachment: jest.fn(),
    clearAttachments: jest.fn(),
  })),
  formatAttachmentSize: jest.fn((s: number) => `${s}B`),
}));

jest.mock('../../hooks/useSpeechInput', () => ({
  useSpeechInput: jest.fn(() => ({
    isListening: false,
    isSpeechSupported: false,
    speechError: null,
    toggle: jest.fn(),
    stop: jest.fn(),
  })),
}));

jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

jest.mock('remark-gfm', () => ({ __esModule: true, default: jest.fn() }));

// ── Helpers ────────────────────────────────────────────────────────────────────

import { useEffect } from 'react';
import { useCreateInterview } from '../../hooks/useInterviews';
import { useStartChat, useSkillList } from '../../hooks/useChatThreads';
import { useProjectSkillConfig } from '../../hooks/useProjectSkillConfig';
import { SectionOwnerModal } from '../SectionOwnerModal';

const MockSectionOwnerModal = SectionOwnerModal as jest.Mock;

function renderCompose() {
  return render(
    <MemoryRouter initialEntries={['/backlog/interview/new']}>
      <InterviewChatView />
    </MemoryRouter>,
  );
}

function renderFeatureRequestCompose(overrides?: {
  type?: 'feature' | 'technical' | 'issue';
  linkedAdrs?: Array<{ id: string; title: string; slug: string | null }>;
}) {
  return render(
    <MemoryRouter
      initialEntries={[{
        pathname: '/backlog/interview/new',
        state: {
          featureRequest: {
            id: 'fr-1',
            type: overrides?.type ?? 'feature',
            title: 'Dark mode',
            request: 'Add dark mode support',
            advantage: 'Better UX at night',
            linkedAdrs: overrides?.linkedAdrs ?? [],
          },
        },
      }]}
    >
      <InterviewChatView />
    </MemoryRouter>,
  );
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe('NewInterviewCompose — title required', () => {
  let startChatMutateAsync: jest.Mock;
  let createInterviewMutateAsync: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    mockLinkInterviewMutateAsync.mockResolvedValue({ interviewId: 'iv-1' });
    mockPersistStagedLinksMutateAsync.mockResolvedValue({
      linkedContext: undefined,
      failures: [],
    });

    startChatMutateAsync = jest.fn().mockResolvedValue({ threadId: 'thread-abc' });
    (useStartChat as jest.Mock).mockReturnValue({
      mutateAsync: startChatMutateAsync,
      isPending: false,
    });

    createInterviewMutateAsync = jest.fn().mockResolvedValue({ interviewId: 'iv-1' });
    (useCreateInterview as jest.Mock).mockReturnValue({
      mutateAsync: createInterviewMutateAsync,
      isPending: false,
    });

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ ok: true }),
    }) as jest.Mock;

    MockSectionOwnerModal.mockImplementation(({ onConfirm }: { onConfirm: (s: Record<string, unknown>) => void }) => {
      useEffect(() => { onConfirm({}); }, [onConfirm]);
      return null;
    });
  });

  it('renders a required title field and message textarea', () => {
    renderCompose();
    expect(screen.getByLabelText(/title/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/describe what you'd like/i)).toBeInTheDocument();
    expect(screen.queryByTestId('copy-interview-link-btn')).not.toBeInTheDocument();
  });

  it('shows the three interview phases before the conversation starts', () => {
    renderCompose();
    expect(screen.getByTestId('interview-phase-bar')).toBeInTheDocument();
    expect(screen.getByTestId('interview-phase-discovery')).toHaveTextContent('6 topics');
    expect(screen.getByTestId('interview-phase-delivery')).toHaveTextContent('5 topics');
    expect(screen.getByTestId('interview-phase-technical')).toHaveTextContent('Optional');
  });

  it('opens staged ADR and Design Module selection from a compact composer control', async () => {
    renderCompose();

    expect(screen.queryByTestId('mock-linked-context-picker')).not.toBeInTheDocument();
    const trigger = screen.getByTestId('interview-compose-linked-context-trigger');
    expect(trigger).toHaveAccessibleName('Select ADRs and Design Modules');

    fireEvent.click(trigger);

    const dialog = screen.getByTestId('interview-compose-linked-context-dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('mock-linked-context-picker')).toHaveAttribute(
      'data-mode',
      'staged',
    );
    await waitFor(() =>
      expect(screen.getByTestId('linked-context-close')).toHaveFocus(),
    );

    fireEvent.click(screen.getByTestId('linked-context-close'));

    await waitFor(() => {
      expect(
        screen.queryByTestId('interview-compose-linked-context-dialog'),
      ).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    });
  });

  it.each(['MaxView', 'Other'])('prefills a discovery brief only for its chosen project (%s)', (project) => {
    render(
      <MemoryRouter initialEntries={[{
        pathname: '/backlog/interview/new',
        state: { productDiscovery: { project, title: 'Returns', brief: 'Compare two return workflows.' } },
      }]}>
        <InterviewChatView />
      </MemoryRouter>,
    );
    expect(screen.getByLabelText(/title/i)).toHaveValue(project === 'MaxView' ? 'Returns' : '');
    expect(screen.getByPlaceholderText(/describe what you'd like/i)).toHaveValue(project === 'MaxView' ? 'Compare two return workflows.' : '');
    expect(startChatMutateAsync).not.toHaveBeenCalled();
  });

  it('prefills the title and description from a feature request', () => {
    renderFeatureRequestCompose();

    expect(screen.getByLabelText(/title/i)).toHaveValue('Dark mode');
    expect(screen.getByPlaceholderText(/describe what you'd like/i)).toHaveValue(
      [
        'This interview originated from a feature request.',
        '',
        'Add dark mode support',
        '',
        'Advantage:',
        'Better UX at night',
      ].join('\n'),
    );
  });

  it('prefills technical work items without an advantage section', () => {
    renderFeatureRequestCompose({ type: 'technical' });

    expect(screen.getByPlaceholderText(/describe what you'd like/i)).toHaveValue(
      [
        'This interview originated from a technical work item.',
        '',
        'Add dark mode support',
      ].join('\n'),
    );
  });

  it('seeds linked ADR markdown attachments when kicking off from a work item', async () => {
    const { useChatAttachments } = jest.requireMock('../../hooks/useChatAttachments') as {
      useChatAttachments: jest.Mock;
    };
    const addTextAttachments = jest.fn();
    useChatAttachments.mockReturnValue({
      attachments: [],
      attachmentError: null,
      addFiles: jest.fn(),
      addTextAttachments,
      removeAttachment: jest.fn(),
      clearAttachments: jest.fn(),
    });

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({
        id: 'adr-1',
        content: '# Scale PDF\n\nUse a broker and workers.',
      }),
    }) as jest.Mock;

    renderFeatureRequestCompose({
      type: 'technical',
      linkedAdrs: [{ id: 'adr-1', title: 'Scale PDF', slug: 'scale-pdf' }],
    });

    await waitFor(() => {
      expect(addTextAttachments).toHaveBeenCalledWith([
        {
          name: 'scale-pdf.md',
          content: '# Scale PDF\n\nUse a broker and workers.',
          type: 'text/markdown',
        },
      ]);
    });
    expect(
      (screen.getByPlaceholderText(/describe what you'd like/i) as HTMLTextAreaElement).value,
    ).toContain('Linked accepted ADRs are attached');
  });

  it('links the feature request after creating the interview', async () => {
    renderFeatureRequestCompose();
    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => {
      expect(mockLinkInterviewMutateAsync).toHaveBeenCalledWith({
        id: 'fr-1',
        interviewId: 'iv-1',
      });
    });
  });

  it('continues posting the kickoff message when feature request linking fails', async () => {
    mockLinkInterviewMutateAsync.mockRejectedValueOnce(new Error('Link failed'));
    renderFeatureRequestCompose();
    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/harness/threads/thread-abc/commands',
        expect.any(Object),
      );
    });
  });

  it('title field is marked required with an asterisk', () => {
    renderCompose();
    expect(screen.getByText('*')).toBeInTheDocument();
  });

  it('send button is disabled when title is empty even if message is filled', () => {
    renderCompose();
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: 'A very detailed feature request for the whole system' },
    });
    expect(screen.getByLabelText('Start interview')).toBeDisabled();
  });

  it('does not show the error message before the user touches the title field', () => {
    renderCompose();
    expect(screen.queryByText(/title is required/i)).not.toBeInTheDocument();
  });

  it('shows "A title is required" error after the title field is blurred empty', () => {
    renderCompose();
    const titleInput = screen.getByLabelText(/title/i);
    fireEvent.blur(titleInput);
    expect(screen.getByText(/a title is required/i)).toBeInTheDocument();
  });

  it('shows error and keeps focus on title field when Send is clicked without a title', async () => {
    renderCompose();
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: 'Some request text' },
    });
    // Manually fire click on a disabled send button won't call handleSend,
    // so we trigger the keyboard shortcut from the textarea instead
    fireEvent.keyDown(screen.getByPlaceholderText(/describe what you'd like/i), {
      key: 'Enter',
      shiftKey: false,
    });
    await waitFor(() => {
      expect(screen.getByText(/a title is required/i)).toBeInTheDocument();
    });
    expect(startChatMutateAsync).not.toHaveBeenCalled();
  });

  it('send button becomes enabled when both title and message are filled', () => {
    renderCompose();
    fireEvent.change(screen.getByLabelText(/title/i), {
      target: { value: 'Email Resend Feature' },
    });
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: 'Add ability to resend notification emails' },
    });
    expect(screen.getByLabelText('Start interview')).not.toBeDisabled();
  });

  it('error message disappears once the user types a title', () => {
    renderCompose();
    const titleInput = screen.getByLabelText(/title/i);
    fireEvent.blur(titleInput);
    expect(screen.getByText(/a title is required/i)).toBeInTheDocument();

    fireEvent.change(titleInput, { target: { value: 'My feature' } });
    expect(screen.queryByText(/a title is required/i)).not.toBeInTheDocument();
  });

  it('creates the interview using the exact title the user entered', async () => {
    renderCompose();
    fireEvent.change(screen.getByLabelText(/title/i), {
      target: { value: 'Email Resend Feature' },
    });
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: {
        value: 'As a user I want to be able to resend notification emails that may have been missed or lost in spam so that I never miss an important system communication',
      },
    });
    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => expect(createInterviewMutateAsync).toHaveBeenCalled());

    expect(createInterviewMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Email Resend Feature' }),
    );
  });

  it('does NOT truncate or auto-derive the title from the message body', async () => {
    const longMessage = 'A'.repeat(200);
    renderCompose();
    fireEvent.change(screen.getByLabelText(/title/i), {
      target: { value: 'Short Title' },
    });
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: longMessage },
    });
    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => expect(createInterviewMutateAsync).toHaveBeenCalled());

    const { title } = createInterviewMutateAsync.mock.calls[0][0];
    expect(title).toBe('Short Title');
    expect(title).not.toContain('A'.repeat(60));
  });

  it('posts the user message to the chat thread after creating the interview', async () => {
    renderCompose();
    fireEvent.change(screen.getByLabelText(/title/i), {
      target: { value: 'My Interview' },
    });
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: 'Tell me about the architecture' },
    });
    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());

    const messageCall = (global.fetch as jest.Mock).mock.calls.find((c) =>
      String(c[0]).includes('/api/harness/threads/thread-abc/commands'),
    );
    expect(messageCall).toBeDefined();
    const body = JSON.parse(messageCall![1].body);
    expect(body.kind).toBe('send');
    expect(body.text).toBe('Tell me about the architecture');
    expect(body.commandId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it('PBI-003 AC-0 / VT-05 Given staged links, When creation resolves, Then persistence finishes before the first message posts', async () => {
    const operationOrder: string[] = [];
    createInterviewMutateAsync.mockImplementation(async () => {
      operationOrder.push('create');
      return { interviewId: 'iv-1' };
    });
    mockPersistStagedLinksMutateAsync.mockImplementation(async () => {
      operationOrder.push('persist');
      return { linkedContext: undefined, failures: [] };
    });
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (url.includes('/commands')) operationOrder.push('message');
      return { ok: true, json: () => Promise.resolve({ status: 'accepted' }) };
    });

    renderCompose();
    fireEvent.click(
      screen.getByTestId('interview-compose-linked-context-trigger'),
    );
    expect(screen.getByTestId('mock-linked-context-picker')).toHaveAttribute(
      'data-mode',
      'staged',
    );
    expect(screen.getByTestId('mock-linked-context-picker')).toHaveAttribute(
      'data-project',
      'MaxView',
    );
    fireEvent.click(screen.getByText('Stage linked context'));
    expect(
      screen.getByTestId('interview-compose-linked-context-count'),
    ).toHaveTextContent('2');
    fireEvent.change(screen.getByLabelText(/title/i), {
      target: { value: 'Grounded Interview' },
    });
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: 'Review the payment architecture' },
    });
    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => expect(operationOrder).toEqual(['create', 'persist', 'message']));
    expect(mockPersistStagedLinksMutateAsync).toHaveBeenCalledWith({
      interviewId: 'iv-1',
      selections: [
        { type: 'adr', id: 'adr-invalid' },
        { type: 'design-module', id: 'module-valid' },
      ],
    });
  });

  it('PBI-003 AC-0 / VT-05 Given no staged links, When creation resolves, Then no persistence request is made', async () => {
    renderCompose();
    fireEvent.change(screen.getByLabelText(/title/i), {
      target: { value: 'Ungrounded Interview' },
    });
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: 'Review the architecture' },
    });
    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/harness/threads/thread-abc/commands',
        expect.any(Object),
      ),
    );
    expect(mockPersistStagedLinksMutateAsync).not.toHaveBeenCalled();
  });

  it('PBI-003 AC-1 / VT-06 and AC-3 / VT-08 Given one staged link is rejected, When persistence completes, Then the created Interview opens with retry context and the first message still posts', async () => {
    mockPersistStagedLinksMutateAsync.mockResolvedValue({
      linkedContext: {
        adrLinks: [],
        designModuleLinks: [
          {
            designModuleId: 'module-valid',
            name: 'Payments Module',
          },
        ],
        count: 1,
      },
      failures: [
        {
          selection: { type: 'adr', id: 'adr-invalid' },
          error: 'ADR is no longer accepted.',
        },
      ],
    });

    renderCompose();
    fireEvent.click(
      screen.getByTestId('interview-compose-linked-context-trigger'),
    );
    fireEvent.click(screen.getByText('Stage linked context'));
    fireEvent.change(screen.getByLabelText(/title/i), {
      target: { value: 'Partially Grounded Interview' },
    });
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: 'Review the payment architecture' },
    });
    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/harness/threads/thread-abc/commands',
      expect.any(Object),
    );
    expect(mockNavigate).toHaveBeenCalledWith('/backlog/interview/iv-1', {
      state: {
        openLinkedContext: true,
        linkedContextInitialErrorText: expect.stringMatching(
          /Legacy ADR.*no longer accepted.*retry/i,
        ),
      },
    });
    const lastNavigationCall =
      mockNavigate.mock.calls[mockNavigate.mock.calls.length - 1];
    const navigationState = lastNavigationCall?.[1]?.state;
    expect(navigationState).not.toHaveProperty('stagedSelections');
  });

  it('passes the selected model into the chat thread kickoff and first message', async () => {
    renderCompose();
    fireEvent.change(screen.getByLabelText(/title/i), {
      target: { value: 'Model Test Interview' },
    });
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: 'Scope the feature' },
    });
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'claude-opus-4-6' },
    });
    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => expect(startChatMutateAsync).toHaveBeenCalled());

    expect(startChatMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        kickoff: expect.objectContaining({ model: 'claude-opus-4-6' }),
        skipAutoKickoff: true,
      }),
    );
    expect(createInterviewMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'claude-opus-4-6' }),
    );

    const messageCall = (global.fetch as jest.Mock).mock.calls.find((c) =>
      String(c[0]).includes('/api/harness/threads/thread-abc/commands'),
    );
    expect(JSON.parse(messageCall![1].body).model).toBe('claude-opus-4-6');
  });
});

// ── NewInterviewCompose — section owner modal ─────────────────────────────────

describe('NewInterviewCompose — section owner modal', () => {
  let startChatMutateAsync: jest.Mock;
  let createInterviewMutateAsync: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();

    startChatMutateAsync = jest.fn().mockResolvedValue({ threadId: 'thread-abc' });
    (useStartChat as jest.Mock).mockReturnValue({
      mutateAsync: startChatMutateAsync,
      isPending: false,
    });

    createInterviewMutateAsync = jest.fn().mockResolvedValue({ interviewId: 'iv-1' });
    (useCreateInterview as jest.Mock).mockReturnValue({
      mutateAsync: createInterviewMutateAsync,
      isPending: false,
    });

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ ok: true }),
    }) as jest.Mock;
  });

  it('shows the SectionOwnerModal after Send is clicked with a valid title and message', async () => {
    MockSectionOwnerModal.mockImplementation(() => (
      <div data-testid="owner-modal">Owner Modal</div>
    ));

    renderCompose();
    fireEvent.change(screen.getByLabelText(/title/i), { target: { value: 'My Interview' } });
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: 'Some feature request text' },
    });
    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => {
      expect(screen.getByTestId('owner-modal')).toBeInTheDocument();
    });
    expect(createInterviewMutateAsync).not.toHaveBeenCalled();
  });

  it('passes selected owner IDs to createInterview when the modal is confirmed', async () => {
    MockSectionOwnerModal.mockImplementation(
      ({ onConfirm }: { onConfirm: (o: { prdOwnerId?: string; designDocOwnerId?: string }) => void }) => (
        <div data-testid="owner-modal">
          <button
            onClick={() => onConfirm({ prdOwnerId: 'user-prd', designDocOwnerId: 'user-dd' })}
          >
            Confirm
          </button>
        </div>
      ),
    );

    renderCompose();
    fireEvent.change(screen.getByLabelText(/title/i), { target: { value: 'Owners Interview' } });
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: 'Please assign owners' },
    });
    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => expect(screen.getByTestId('owner-modal')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Confirm'));

    await waitFor(() => expect(createInterviewMutateAsync).toHaveBeenCalled());
    expect(createInterviewMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ prdOwnerId: 'user-prd', designDocOwnerId: 'user-dd' }),
    );
  });

  it('does NOT create the interview when the modal is cancelled', async () => {
    MockSectionOwnerModal.mockImplementation(
      ({ onCancel }: { onCancel: () => void }) => (
        <div data-testid="owner-modal">
          <button onClick={onCancel}>Cancel</button>
        </div>
      ),
    );

    renderCompose();
    fireEvent.change(screen.getByLabelText(/title/i), { target: { value: 'Cancel Owners Interview' } });
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: 'Cancel and go back' },
    });
    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => expect(screen.getByTestId('owner-modal')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Cancel'));

    expect(createInterviewMutateAsync).not.toHaveBeenCalled();
    expect(screen.queryByTestId('owner-modal')).not.toBeInTheDocument();
  });
});

// ── NewInterviewCompose — no interview skill blocks submission ─────────────────

describe('NewInterviewCompose — no interview skill configured', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    (useProjectSkillConfig as jest.Mock).mockReturnValue({
      data: {
        id: 'settings-1',
        skillRepo: 'MaxView',
        skillBranch: 'main',
        interviewSkillPath: null,
      },
    });

    (useSkillList as jest.Mock).mockReturnValue({ data: [] });

    (useStartChat as jest.Mock).mockReturnValue({
      mutateAsync: jest.fn(),
      isPending: false,
    });

    (useCreateInterview as jest.Mock).mockReturnValue({
      mutateAsync: jest.fn(),
      isPending: false,
    });

    MockSectionOwnerModal.mockImplementation(() => null);
  });

  it('shows a warning pill when no interview skill is configured', () => {
    renderCompose();
    expect(screen.getByText(/no interview skill configured/i)).toBeInTheDocument();
  });

  it('shows an error message explaining the skill is missing', () => {
    renderCompose();
    expect(screen.getByText(/no interview skill is configured for this repo project/i)).toBeInTheDocument();
  });

  it('send button is disabled even when title and message are filled', () => {
    renderCompose();
    fireEvent.change(screen.getByLabelText(/title/i), {
      target: { value: 'My Interview' },
    });
    fireEvent.change(screen.getByPlaceholderText(/describe what you'd like/i), {
      target: { value: 'Tell me about the architecture' },
    });
    expect(screen.getByLabelText('Start interview')).toBeDisabled();
  });

  it('does not show the skill hint paragraph', () => {
    renderCompose();
    expect(screen.queryByText(/skill will guide this structured interview/i)).not.toBeInTheDocument();
  });
});

// ── NewInterviewCompose — started from a Brainstorm session ───────────────────

describe('NewInterviewCompose — Start Interview from Brainstorm', () => {
  let startChatMutateAsync: jest.Mock;
  let createInterviewMutateAsync: jest.Mock;

  function source(artifactType: 'technical_design' | 'discovery_brief') {
    return {
      sessionId: 's-1',
      sessionTitle: 'queue chat',
      artifactType,
      markdown: '# Queue design\n\nWorkers poll.',
      version: 3,
    };
  }

  function renderBrainstormCompose() {
    return render(
      <MemoryRouter initialEntries={['/backlog/interview/new?brainstormSessionId=s-1']}>
        <InterviewChatView />
      </MemoryRouter>,
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
    (useProjectSkillConfig as jest.Mock).mockReturnValue({ data: null });
    (useSkillList as jest.Mock).mockReturnValue({
      data: [
        { id: 'skill-1', name: 'grill-with-docs', path: '.cursor/skills/grill-with-docs/SKILL.md' },
        { id: 'skill-2', name: 'grill-design', path: '.cursor/skills/grill-design/SKILL.md' },
      ],
    });
    startChatMutateAsync = jest.fn().mockResolvedValue({ threadId: 'thread-abc' });
    (useStartChat as jest.Mock).mockReturnValue({ mutateAsync: startChatMutateAsync, isPending: false });
    createInterviewMutateAsync = jest.fn().mockResolvedValue({ interviewId: 'iv-1' });
    (useCreateInterview as jest.Mock).mockReturnValue({ mutateAsync: createInterviewMutateAsync, isPending: false });
    mockPersistStagedLinksMutateAsync.mockResolvedValue({ linkedContext: undefined, failures: [] });
    mockRecordBrainstormInterview.mockResolvedValue({ handoffId: 'h-1', state: 'completed' });
    mockUseBrainstormInterviewSource.mockReturnValue({
      data: source('technical_design'),
      isLoading: false,
      isError: false,
    });
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ ok: true }) }) as jest.Mock;
    MockSectionOwnerModal.mockImplementation(({ onConfirm }: { onConfirm: (s: Record<string, unknown>) => void }) => {
      useEffect(() => { onConfirm({}); }, [onConfirm]);
      return null;
    });
  });

  it('loads the session named in the query string for the selected project', () => {
    renderBrainstormCompose();
    expect(mockUseBrainstormInterviewSource).toHaveBeenCalledWith('MaxView', 's-1');
  });

  it('does not load a brainstorm without the query parameter', () => {
    renderCompose();
    expect(mockUseBrainstormInterviewSource).toHaveBeenCalledWith('MaxView', null);
    expect(screen.queryByTestId('interview-compose-brainstorm-chip')).not.toBeInTheDocument();
  });

  it('prefills the title and opening prompt, and stages the brainstorm as linked context', async () => {
    renderBrainstormCompose();

    await waitFor(() => expect(screen.getByLabelText(/title/i)).toHaveValue('Queue design'));
    expect(
      (screen.getByPlaceholderText(/describe what you'd like/i) as HTMLTextAreaElement).value,
    ).toContain('"Queue design"');
    expect(screen.getByTestId('interview-compose-brainstorm-chip')).toHaveTextContent('Queue design');
    expect(screen.getByTestId('interview-compose-linked-context-count')).toHaveTextContent('1');
  });

  it('keeps the prefilled fields editable', async () => {
    renderBrainstormCompose();
    await waitFor(() => expect(screen.getByLabelText(/title/i)).toHaveValue('Queue design'));
    fireEvent.change(screen.getByLabelText(/title/i), { target: { value: 'My own title' } });
    expect(screen.getByLabelText(/title/i)).toHaveValue('My own title');
  });

  it('uses grill-design for a technical design and records the interview on the session', async () => {
    renderBrainstormCompose();
    await waitFor(() => expect(screen.getByLabelText(/title/i)).toHaveValue('Queue design'));

    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => expect(mockRecordBrainstormInterview).toHaveBeenCalledWith({ interviewId: 'iv-1' }));
    expect(startChatMutateAsync).toHaveBeenCalledWith(expect.objectContaining({
      kickoff: expect.objectContaining({ skillPath: '.cursor/skills/grill-design/SKILL.md' }),
    }));
    expect(mockPersistStagedLinksMutateAsync).toHaveBeenCalledWith({
      interviewId: 'iv-1',
      selections: [{ type: 'brainstorm', id: 's-1' }],
    });
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/backlog/interview/iv-1'));
  });

  it('uses the project default interview skill for a discovery brief', async () => {
    mockUseBrainstormInterviewSource.mockReturnValue({
      data: source('discovery_brief'),
      isLoading: false,
      isError: false,
    });
    renderBrainstormCompose();
    await waitFor(() => expect(screen.getByLabelText(/title/i)).toHaveValue('Queue design'));

    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => expect(startChatMutateAsync).toHaveBeenCalled());
    expect(startChatMutateAsync).toHaveBeenCalledWith(expect.objectContaining({
      kickoff: expect.objectContaining({ skillPath: '.cursor/skills/grill-with-docs/SKILL.md' }),
    }));
  });

  it('still posts the first message when recording the link on the session fails', async () => {
    mockRecordBrainstormInterview.mockRejectedValueOnce(new Error('record failed'));
    renderBrainstormCompose();
    await waitFor(() => expect(screen.getByLabelText(/title/i)).toHaveValue('Queue design'));

    fireEvent.click(screen.getByLabelText('Start interview'));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith('/api/harness/threads/thread-abc/commands', expect.any(Object));
    });
  });

  it('removing the brainstorm chip drops it from the staged links', async () => {
    renderBrainstormCompose();
    await waitFor(() => expect(screen.getByTestId('interview-compose-brainstorm-chip')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('interview-compose-brainstorm-chip-remove'));

    expect(screen.queryByTestId('interview-compose-brainstorm-chip')).not.toBeInTheDocument();
    expect(screen.queryByTestId('interview-compose-linked-context-count')).not.toBeInTheDocument();
  });

  it('explains when the brainstorm cannot be loaded', () => {
    mockUseBrainstormInterviewSource.mockReturnValue({ data: undefined, isLoading: false, isError: true });
    renderBrainstormCompose();
    expect(screen.getByTestId('interview-compose-brainstorm-error')).toHaveTextContent(/could not load the brainstorm/i);
  });
});
