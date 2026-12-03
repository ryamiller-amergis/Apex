import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PlaybookStepRun, PlaybookStepTypePaletteItem } from '../../../shared/types/playbook';
import { PlaybookStepInspector } from '../PlaybookStepInspector';
import { PlaybookRunLaunchModal } from '../PlaybookRunLaunchModal';
import { StepDetails } from '../PlaybookStepDetailDrawer';

const mockUploadMutateAsync = jest.fn();

jest.mock('../../hooks/usePlaybookRuns', () => ({
  useUploadPlaybookIntakeFiles: () => ({
    mutateAsync: mockUploadMutateAsync,
    isPending: false,
  }),
  usePlaybookStepOutput: () => ({ data: null, isFetching: false, isError: false }),
  usePlaybookStepActivity: () => ({ data: null, isError: false }),
}));

jest.mock('../../hooks/useDevWorkbench', () => ({
  useCloudAgentActivityStream: () => ({ events: [], error: null }),
}));

jest.mock('../MarkdownWithMermaid', () => ({
  MarkdownWithMermaid: ({ content }: { content: string }) => <div>{content}</div>,
}));

const HARNESS_PALETTE: PlaybookStepTypePaletteItem[] = [
  {
    stepType: 'ingest-documents',
    schemaVersion: 1,
    label: 'Ingest Documents',
    sideEffect: 'read',
    requiredPermissions: ['playbooks:run'],
    canSuspend: false,
    addable: true,
    inputJsonSchema: {
      type: 'object',
      properties: {
        files: { type: 'string' },
        windowSizePages: { type: 'number' },
        windowOverlapPages: { type: 'number' },
        ocrMinCharsPerPage: { type: 'number' },
      },
      required: ['files'],
    },
    outputJsonSchema: {
      type: 'object',
      properties: {
        pages: { type: 'array' },
        windows: { type: 'array' },
        totalPages: { type: 'number' },
      },
    },
  },
  {
    stepType: 'deterministic-verify',
    schemaVersion: 1,
    label: 'Deterministic Verify',
    sideEffect: 'read',
    requiredPermissions: ['playbooks:run'],
    canSuspend: false,
    addable: true,
    inputJsonSchema: {
      type: 'object',
      properties: {
        pages: { type: 'string' },
        extractedItems: { type: 'string' },
        patternsFilePath: { type: 'string' },
        ocrMinCharsPerPage: { type: 'number' },
      },
      required: ['pages'],
    },
    outputJsonSchema: {
      type: 'object',
      properties: {
        needsRescuePass: { type: 'boolean' },
        auditRows: { type: 'array' },
      },
    },
  },
  {
    stepType: 'export-template',
    schemaVersion: 1,
    label: 'Export Template',
    sideEffect: 'writes-apex',
    requiredPermissions: ['playbooks:run'],
    canSuspend: false,
    addable: true,
    inputJsonSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['docx', 'xlsx'] },
        fileName: { type: 'string' },
        templatePath: { type: 'string' },
        cellUpdates: { type: 'string' },
        sheets: { type: 'string' },
        title: { type: 'string' },
        subtitle: { type: 'string' },
        sections: { type: 'string' },
      },
      required: ['format', 'fileName'],
    },
    outputJsonSchema: {
      type: 'object',
      properties: {
        fileName: { type: 'string' },
        format: { type: 'string' },
        sizeBytes: { type: 'number' },
      },
    },
  },
];

describe('Department Harness Playbook UI (Slice 2)', () => {
  beforeEach(() => {
    mockUploadMutateAsync.mockReset();
  });

  it('renders hand-built ingest-documents fields and defaults files to ${input.files}', () => {
    const onChange = jest.fn();
    render(
      <PlaybookStepInspector
        project="Proposals"
        node={{ id: 'ingest', stepType: 'ingest-documents', config: {} }}
        paletteItem={HARNESS_PALETTE[0]}
        otherNodeIds={[]}
        priorNodeIds={[]}
        nextNodeIds={[]}
        allNodes={[{ id: 'ingest', stepType: 'ingest-documents' }]}
        paletteItems={HARNESS_PALETTE}
        canAuthor
        onChange={onChange}
        onDelete={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(onChange).toHaveBeenCalledWith({ files: '${input.files}' });
    expect(screen.getByTestId('playbook-ingest-source-upload')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('playbook-inspector-field-windowSizePages')).toBeInTheDocument();
  });

  it('auto-binds deterministic-verify pages to an upstream ingest-documents step', () => {
    const onChange = jest.fn();
    render(
      <PlaybookStepInspector
        project="Proposals"
        node={{ id: 'verify', stepType: 'deterministic-verify', config: {} }}
        paletteItem={HARNESS_PALETTE[1]}
        otherNodeIds={['ingest']}
        priorNodeIds={['ingest']}
        nextNodeIds={[]}
        allNodes={[
          { id: 'ingest', stepType: 'ingest-documents', title: 'Ingest RFP' },
          { id: 'verify', stepType: 'deterministic-verify' },
        ]}
        paletteItems={HARNESS_PALETTE}
        canAuthor
        onChange={onChange}
        onDelete={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(onChange).toHaveBeenCalledWith({ pages: '${steps.ingest.pages}' });
    expect(screen.getByTestId('playbook-inspector-field-patternsFilePath')).toBeInTheDocument();
  });

  it('switches export-template fields between xlsx template patching and docx mode', () => {
    const onChange = jest.fn();
    render(
      <PlaybookStepInspector
        project="Proposals"
        node={{
          id: 'export_scorecard',
          stepType: 'export-template',
          config: {
            format: 'xlsx',
            fileName: 'Scorecard.xlsx',
            templatePath: 'templates/amergis-bid-scorecard-slg.xlsx',
          },
        }}
        paletteItem={HARNESS_PALETTE[2]}
        otherNodeIds={[]}
        priorNodeIds={[]}
        nextNodeIds={[]}
        allNodes={[{ id: 'export_scorecard', stepType: 'export-template' }]}
        paletteItems={HARNESS_PALETTE}
        canAuthor
        onChange={onChange}
        onDelete={jest.fn()}
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('playbook-export-format-xlsx')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('playbook-inspector-field-templatePath')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('playbook-export-format-docx'));
    expect(onChange).toHaveBeenCalledWith({
      format: 'docx',
      fileName: 'Scorecard.xlsx',
    });
  });

  it('uploads files in PlaybookRunLaunchModal and starts the run with staged input.files', async () => {
    mockUploadMutateAsync.mockResolvedValue({
      uploadBatchId: 'batch-123',
      files: [
        {
          path: '/data/playbook-intake-files/Proposals/batch-123/01-DPH.pdf',
          label: 'DPH.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 1024,
          sha256: 'a'.repeat(64),
        },
      ],
    });
    const onStartRun = jest.fn().mockResolvedValue(undefined);

    render(
      <PlaybookRunLaunchModal
        project="Proposals"
        playbookName="Proposal Front-End Intake"
        starting={false}
        onStartRun={onStartRun}
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByTestId('playbook-launch-submit')).toBeDisabled();

    fireEvent.change(screen.getByTestId('playbook-launch-solicitation-id'), {
      target: { value: 'DPH-RFP-2026-005' },
    });
    const pdfFile = new File(['%PDF-1.4'], 'DPH.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByTestId('playbook-launch-file-input'), {
      target: { files: [pdfFile] },
    });

    expect(screen.getByTestId('playbook-launch-file-list')).toHaveTextContent('DPH.pdf');
    expect(screen.getByTestId('playbook-launch-submit')).toBeEnabled();

    fireEvent.click(screen.getByTestId('playbook-launch-submit'));

    await waitFor(() => {
      expect(mockUploadMutateAsync).toHaveBeenCalledWith([pdfFile]);
      expect(onStartRun).toHaveBeenCalledWith({
        files: [
          {
            path: '/data/playbook-intake-files/Proposals/batch-123/01-DPH.pdf',
            label: 'DPH.pdf',
            mimeType: 'application/pdf',
          },
        ],
        uploadBatchId: 'batch-123',
        solicitationId: 'DPH-RFP-2026-005',
      });
    });
  });

  it('renders an Exported deliverable download link in StepDetails for completed export-template steps', () => {
    const exportStep: PlaybookStepRun = {
      id: 'step-run-99',
      runId: 'run-42',
      stepId: 'export_scorecard',
      stepType: 'export-template',
      title: 'Export Bid Scorecard',
      status: 'completed',
      agentRunId: null,
      resumeToken: null,
      inputInline: {},
      outputInline: {
        fileName: 'DPH-RFP-2026-005_Bid_Scorecard.xlsx',
        format: 'xlsx',
        sizeBytes: 95803,
        sha256: 'b'.repeat(64),
      },
      outputBlobRef: null,
      expiresAt: null,
      startedAt: '2026-12-03T02:00:00.000Z',
      completedAt: '2026-12-03T02:00:02.000Z',
      createdAt: '2026-12-03T02:00:00.000Z',
      updatedAt: '2026-12-03T02:00:02.000Z',
    };

    render(<StepDetails project="Proposals" runId="run-42" step={exportStep} />);

    const link = screen.getByTestId('playbook-step-artifact-download');
    expect(link).toHaveAttribute(
      'href',
      '/api/playbooks/runs/run-42/steps/step-run-99/artifact?project=Proposals',
    );
    expect(link).toHaveAttribute('download', 'DPH-RFP-2026-005_Bid_Scorecard.xlsx');
  });
});
