import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RequestAProductPage } from '../components/RequestAProduct/RequestAProductPage';
import { ProductRequestApiError } from '../hooks/useProductRequests';

const mockList = jest.fn();
const mockDetail = jest.fn();
const mockCreate = jest.fn();
const mockSave = jest.fn();
const mockSubmit = jest.fn();
const mockUpload = jest.fn();
const mockRemove = jest.fn();

jest.mock('../hooks/useProductRequests', () => {
  class MockProductRequestApiError extends Error {
    status: number;
    body: { error?: string; errors?: Record<string, string> };
    constructor(status: number, body: { error?: string; errors?: Record<string, string> }) {
      super(body.error ?? `Request failed with status ${status}`);
      this.status = status;
      this.body = body;
    }
  }
  return {
    ProductRequestApiError: MockProductRequestApiError,
    useProductRequestList: () => mockList(),
    useProductRequestDetail: (id: string | null) => mockDetail(id),
    useCreateProductRequestDraft: () => mockCreate(),
    useSaveProductRequestDraft: () => mockSave(),
    useSubmitProductRequest: () => mockSubmit(),
    useUploadProductRequestFiles: () => mockUpload(),
    useRemoveProductRequestAttachment: () => mockRemove(),
  };
});

const idle = { isPending: false, isError: false, error: null };

const draftAnswers = {
  requesterName: 'Dana Ruiz',
  title: '',
  department: '',
  request: '',
  problem: '',
  existingSolution: '',
};

const scopeFile = {
  id: 'a1',
  fileName: 'scope.pdf',
  contentType: 'application/pdf',
  byteSize: 1024,
  createdAt: '2026-12-17T10:00:00Z',
};

function setDraft(attachments = [scopeFile], answers: Record<string, unknown> = draftAnswers) {
  mockDetail.mockReturnValue({
    ...idle,
    data: { id: 'r1', status: 'draft', answers, submittedAt: null, attachments },
  });
}

function fillRequiredFields() {
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Scheduling tool' } });
  fireEvent.change(screen.getByLabelText('Department'), { target: { value: 'Operations' } });
  fireEvent.change(screen.getByLabelText('What do you want to build?'), { target: { value: 'A roster tool' } });
  fireEvent.change(screen.getByLabelText('What problem does it solve?'), { target: { value: 'Rosters take days' } });
  fireEvent.change(screen.getByLabelText('What do you use today?'), { target: { value: 'Spreadsheets' } });
  fireEvent.change(screen.getByLabelText('Who will use it?'), { target: { value: 'internal' } });
    fireEvent.change(screen.getByLabelText('Data sensitivity'), { target: { value: 'internal-only' } });
}

async function startRequest() {
  fireEvent.click(screen.getByTestId('start-product-request'));
  await waitFor(() => expect(screen.queryByTestId('start-product-request')).not.toBeInTheDocument());
}

describe('Request a Product UI', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockList.mockReturnValue({ ...idle, data: [] });
    mockCreate.mockReturnValue({ ...idle, mutateAsync: jest.fn().mockResolvedValue({ id: 'r1' }) });
    mockSave.mockReturnValue({ ...idle, mutateAsync: jest.fn().mockResolvedValue({}) });
    mockSubmit.mockReturnValue({ ...idle, isPending: false, mutateAsync: jest.fn().mockResolvedValue({ id: 'r1', status: 'submitted', duplicate: false }) });
    mockUpload.mockReturnValue({ ...idle, isPending: false, mutate: jest.fn() });
    mockRemove.mockReturnValue({ ...idle, isPending: false, mutate: jest.fn() });
    setDraft();
  });

  it('opens without selecting a project and shows only the requester own requests and status', () => {
    mockList.mockReturnValue({
      ...idle,
      data: [
        { id: 'r1', title: 'Scheduling tool', status: 'submitted', createdAt: '2026-12-01', submittedAt: '2026-12-02' },
        { id: 'r2', title: '', status: 'draft', createdAt: '2026-12-03', submittedAt: null },
      ],
    });

    render(<RequestAProductPage />);

    expect(screen.getByRole('heading', { name: 'Request a product' })).toBeInTheDocument();
    expect(screen.getByText(/you do not need to select a project/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start a new request' })).toBeEnabled();

    const items = screen.getAllByTestId('my-product-request-item');
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText('Scheduling tool')).toBeInTheDocument();
    expect(within(items[0]).getByTestId('my-product-request-status')).toHaveTextContent('Submitted');
    expect(within(items[0]).queryByRole('button', { name: 'Continue draft' })).not.toBeInTheDocument();
    expect(within(items[1]).getByText('Untitled draft')).toBeInTheDocument();
    expect(within(items[1]).getByRole('button', { name: 'Continue draft' })).toBeInTheDocument();
  });

  it('keeps typed answers and attached files when the server returns field errors', async () => {
    mockList.mockReturnValue({ ...idle, data: [] });
    const submitMutate = jest.fn().mockRejectedValue(
      new ProductRequestApiError(422, { error: 'Validation failed', errors: { problem: 'required' } }),
    );
    mockSubmit.mockReturnValue({ ...idle, mutateAsync: submitMutate });

    render(<RequestAProductPage />);
    await startRequest();

    fillRequiredFields();
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));

    expect(await screen.findByText('This field is required.')).toBeInTheDocument();
    expect(screen.getByLabelText('What problem does it solve?')).toHaveValue('Rosters take days');
    expect(screen.getByLabelText('Title')).toHaveValue('Scheduling tool');
    expect(screen.getByTestId('request-files-list')).toHaveTextContent('scope.pdf');
    expect(submitMutate).toHaveBeenCalledWith({ submissionIntentKey: expect.any(String) });
  });

  it('explains attachment formats, approval and manual review before submission', async () => {
    render(<RequestAProductPage />);
    await startRequest();
    const files = screen.getByTestId('request-files-field');
    expect(files).toHaveTextContent('Eligible for AI review: PDF, DOCX, TXT, MD, CSV and XLSX');
    expect(files).toHaveTextContent('Human review only: PPTX, PNG and JPG');
    expect(files).toHaveTextContent('A Platform Admin must approve file text before AI can use it.');
    expect(screen.getByTestId('request-files-input')).toHaveAttribute('accept', '.pdf,.docx,.txt,.md,.csv,.xlsx,.pptx,.png,.jpg,.jpeg');
    fireEvent.change(screen.getByLabelText('Data sensitivity'), { target: { value: 'regulated' } });
    expect(files).toHaveTextContent('AI cannot review regulated requests or their attachments.');
    expect(files).not.toHaveTextContent('Eligible for AI review');
  });

  it('explains admin review after submitting a request with files without claiming AI has started', async () => {
    mockDetail.mockReturnValue({
      ...idle,
      data: { id: 'r1', status: 'submitted', answers: draftAnswers, submittedAt: null, attachments: [scopeFile] },
    });
    render(<RequestAProductPage />);
    await startRequest();
    expect(screen.getByText(/A Platform Admin reviews your attachments/)).toBeInTheDocument();
  });

  it('shows a per-file error for a rejected file and keeps the files that were added', async () => {
    const uploadMutate = jest.fn((_files: File[], options?: { onSuccess?: (result: unknown) => void }) =>
      options?.onSuccess?.({
        added: [{ id: 'a2', fileName: 'notes.txt', contentType: 'text/plain', byteSize: 10, createdAt: '2026-12-17' }],
        rejected: [{ fileName: 'tool.exe', reason: 'unsupported-type' }],
      }),
    );
    mockUpload.mockReturnValue({ ...idle, isPending: false, mutate: uploadMutate });

    render(<RequestAProductPage />);
    await startRequest();

    const input = screen.getByTestId('request-files-input') as HTMLInputElement;
    const bad = new File(['MZ'], 'tool.exe', { type: 'application/octet-stream' });
    const good = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [bad, good] } });

    expect(uploadMutate).toHaveBeenCalledWith([bad, good], expect.any(Object));
    expect(await screen.findByText('tool.exe: This file type is not allowed.')).toBeInTheDocument();
    expect(screen.getByTestId('request-files-list')).toHaveTextContent('scope.pdf');
  });

  it('submits a complete request with zero attachments', async () => {
    setDraft([]);
    const saveMutate = jest.fn().mockResolvedValue({});
    const submitMutate = jest.fn().mockResolvedValue({ id: 'r1', status: 'submitted', duplicate: false });
    mockSave.mockReturnValue({ ...idle, mutateAsync: saveMutate });
    mockSubmit.mockReturnValue({ ...idle, mutateAsync: submitMutate });

    render(<RequestAProductPage />);
    await startRequest();

    fillRequiredFields();
    fireEvent.click(screen.getByRole('button', { name: 'Submit request' }));

    await waitFor(() => expect(submitMutate).toHaveBeenCalledWith({ submissionIntentKey: expect.any(String) }));
    expect(saveMutate).toHaveBeenCalledWith(expect.objectContaining({ title: 'Scheduling tool', audience: 'internal' }));
  });

  it('shows only the status for a request that is no longer a draft', async () => {
    mockDetail.mockReturnValue({
      ...idle,
      data: { id: 'r1', status: 'awaiting_requester_review', answers: draftAnswers, submittedAt: null, attachments: [] },
    });

    render(<RequestAProductPage />);
    await startRequest();

    expect(screen.getByTestId('product-request-status')).toHaveTextContent('awaiting requester review');
    expect(screen.queryByTestId('product-request-form')).not.toBeInTheDocument();
  });

  it('reports a new draft through onOpenDraft so the URL keeps it open after a remount', async () => {
    const onOpenDraft = jest.fn();
    const { unmount } = render(<RequestAProductPage onOpenDraft={onOpenDraft} />);
    await startRequest();
    expect(onOpenDraft).toHaveBeenCalledWith('r1');

    unmount();
    render(<RequestAProductPage openDraftId="r1" onOpenDraft={onOpenDraft} />);
    expect(screen.getByTestId('product-request-form')).toBeInTheDocument();
    expect(mockDetail).toHaveBeenCalledWith('r1');

    fireEvent.click(screen.getByRole('button', { name: 'Back to my requests' }));
    expect(onOpenDraft).toHaveBeenLastCalledWith(null);
  });

  it('shows an error and stays on the list when the draft cannot be created', async () => {
    mockCreate.mockReturnValue({ ...idle, isError: true, mutateAsync: jest.fn().mockRejectedValue(new Error('boom')) });
    const onOpenDraft = jest.fn();
    render(<RequestAProductPage onOpenDraft={onOpenDraft} />);
    fireEvent.click(screen.getByTestId('start-product-request'));

    expect(await screen.findByRole('alert')).toHaveTextContent('The request could not be started.');
    expect(onOpenDraft).not.toHaveBeenCalled();
    expect(screen.getByTestId('start-product-request')).toBeInTheDocument();
  });

  it('dictates into one field, keeps typed text, and blocks dictation for regulated requests', async () => {
    class TestRecognition {
      onstart?: () => void;
      onend?: () => void;
      onresult?: (event: { results: Array<{ isFinal: boolean; 0: { transcript: string } }> }) => void;
      start = () => this.onstart?.();
      stop = () => this.onend?.();
    }
    const recognition = new TestRecognition();
    const original = Object.getOwnPropertyDescriptor(window, 'SpeechRecognition');
    Object.defineProperty(window, 'SpeechRecognition', {
      configurable: true,
      value: jest.fn(() => recognition),
    });

    try {
      const { unmount } = render(<RequestAProductPage />);
      await startRequest();
      const requestMic = screen.getByTestId('product-request-request-microphone');
      const problemMic = screen.getByTestId('product-request-problem-microphone');
      const sensitivity = screen.getByLabelText('Data sensitivity');
      expect(requestMic).toBeDisabled();
      fireEvent.change(sensitivity, { target: { value: 'internal-only' } });
      fireEvent.change(screen.getByLabelText('What do you want to build?'), { target: { value: 'A tool' } });
      fireEvent.click(requestMic);
      expect(problemMic).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Submit request' })).toBeDisabled();
      act(() => recognition.onresult?.({ results: [{ isFinal: true, 0: { transcript: 'for shift leads' } }] }));
      expect(screen.getByLabelText('What do you want to build?')).toHaveValue('A tool for shift leads');
      expect(screen.getByLabelText('What problem does it solve?')).toHaveValue('');
      fireEvent.click(requestMic);
      expect(problemMic).toBeEnabled();
      fireEvent.change(sensitivity, { target: { value: 'regulated' } });
      expect(requestMic).toBeDisabled();
      expect(screen.getByLabelText('What do you want to build?')).not.toHaveAttribute('readonly');
      unmount();
    } finally {
      if (original) Object.defineProperty(window, 'SpeechRecognition', original);
      else Reflect.deleteProperty(window, 'SpeechRecognition');
    }
  });
});
