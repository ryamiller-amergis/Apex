import { approvalReportSource } from '../playbookApprovalReport';

describe('approvalReportSource', () => {
  const edges = [
    { from: 'scan', to: 'gate' },
    { from: 'other', to: 'later' },
  ];

  it('uses the report from the step that feeds the gate', () => {
    const source = approvalReportSource([
      { id: 'run-other', stepId: 'other', outputInline: { reportMd: 'unrelated' }, completedAt: '2026-11-02T14:00:00.000Z' },
      { id: 'run-scan', stepId: 'scan', outputInline: { reportMd: 'the finding' }, completedAt: '2026-11-02T13:00:00.000Z' },
    ], edges, 'gate');

    expect(source).toEqual({ kind: 'inline', report: 'the finding' });
  });

  it('points at the step run when the report was too large to keep on the step', () => {
    const source = approvalReportSource([
      {
        id: 'run-scan',
        stepId: 'scan',
        outputInline: { spilled: true, sizeBytes: 34515, fields: ['outcome', 'output', 'reportMd'] },
        completedAt: '2026-11-02T13:00:00.000Z',
      },
    ], edges, 'gate');

    expect(source).toEqual({ kind: 'saved', stepRunId: 'run-scan' });
  });

  it('does not borrow a report from a step that does not lead to the gate', () => {
    expect(approvalReportSource([
      { id: 'run-other', stepId: 'other', outputInline: { reportMd: 'unrelated' }, completedAt: '2026-11-02T14:00:00.000Z' },
      { id: 'run-scan', stepId: 'scan', outputInline: {}, completedAt: '2026-11-02T13:00:00.000Z' },
    ], edges, 'gate')).toBeNull();
  });
});
