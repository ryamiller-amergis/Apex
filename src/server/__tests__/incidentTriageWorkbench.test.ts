const mockGetIncidentDetail = jest.fn();
const mockGetSettings = jest.fn();
const mockUpsertIncident = jest.fn();
const mockSetIncidentAdoWorkItem = jest.fn();

const mockGetIncidentLive = jest.fn();
const mockPatchIncident = jest.fn();
const mockListIncidentJournal = jest.fn();
const mockListIncidentAttachments = jest.fn();
const mockUploadIncidentAttachment = jest.fn();
const mockDownloadIncidentAttachment = jest.fn();
const mockListIncidentChoices = jest.fn();

jest.mock('../services/incidentTriageStore', () => ({
  getIncidentDetail: (...args: unknown[]) => mockGetIncidentDetail(...args),
  getSettings: (...args: unknown[]) => mockGetSettings(...args),
  upsertIncident: (...args: unknown[]) => mockUpsertIncident(...args),
  setIncidentAdoWorkItem: (...args: unknown[]) => mockSetIncidentAdoWorkItem(...args),
}));

jest.mock('../services/serviceNowClient', () => ({
  getIncidentLive: (...args: unknown[]) => mockGetIncidentLive(...args),
  patchIncident: (...args: unknown[]) => mockPatchIncident(...args),
  listIncidentJournal: (...args: unknown[]) => mockListIncidentJournal(...args),
  listIncidentAttachments: (...args: unknown[]) => mockListIncidentAttachments(...args),
  uploadIncidentAttachment: (...args: unknown[]) => mockUploadIncidentAttachment(...args),
  downloadIncidentAttachment: (...args: unknown[]) => mockDownloadIncidentAttachment(...args),
  listIncidentChoices: (...args: unknown[]) => mockListIncidentChoices(...args),
  listActiveAssignmentGroups: () => Promise.resolve([]),
  listAssignmentGroupMembers: () => Promise.resolve([]),
}));

import {
  IncidentWorkbenchInputError,
  parseJournalFromFields,
  postIncidentNoteWithAttachments,
  stampAuthorNote,
  updateIncidentInServiceNow,
  withFallbackChoices,
} from '../services/incidentTriageWorkbench';
import {
  IncidentAdoInputError,
  createIncidentProductionIssue,
  severityForPriority,
} from '../services/incidentTriageAdo';

const SYS_ID = 'a'.repeat(32);
const INCIDENT_DETAIL = {
  incident: {
    id: 'inc-1',
    project: 'MaxView',
    sysId: SYS_ID,
    number: 'INC0516091',
    priority: '4 - Low',
    serviceNowUrl: `https://sn.example/nav_to.do?uri=incident.do?sys_id=${SYS_ID}`,
  },
  analyses: [],
};

const LIVE_ROW = {
  sysId: SYS_ID,
  number: 'INC0516091',
  shortDescription: 'Approver change',
  description: 'Need new approver',
  state: 'In Progress',
  priority: '4 - Low',
  impact: '3 - Low',
  urgency: '3 - Low',
  category: 'Software',
  subcategory: '',
  assignmentGroupSysId: 'g'.repeat(32),
  assignmentGroupName: 'System Support MaxView',
  assignedToSysId: 'u'.repeat(32),
  assignedToName: 'Jane Doe',
  openedAt: '2026-12-02 11:00:00',
  resolvedAt: null,
  sysUpdatedOn: '2026-12-15 16:00:00',
  closeCode: '',
  closeNotes: '',
};

describe('incidentTriageWorkbench', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetIncidentDetail.mockResolvedValue(INCIDENT_DETAIL);
    mockGetSettings.mockResolvedValue({
      project: 'MaxView',
      closeTemplates: [],
      adoProductionIssueAssignee: 'dev@amergis.com',
    });
    mockUpsertIncident.mockResolvedValue({ id: 'inc-1', contentHash: 'h', changed: true });
    mockPatchIncident.mockResolvedValue({ row: LIVE_ROW, fields: { state: { value: '2', displayValue: 'In Progress' } } });
    mockListIncidentJournal.mockResolvedValue([]);
    mockListIncidentAttachments.mockResolvedValue([]);
    mockListIncidentChoices.mockResolvedValue({ state: [] });
  });

  it('stamps the Apex actor name on notes and comments', () => {
    expect(stampAuthorNote('Lan Le', 'Checked logs')).toBe('[Apex: Lan Le] Checked logs');
  });

  it('rejects read-only system fields and invalid field names', async () => {
    await expect(
      updateIncidentInServiceNow('MaxView', 'inc-1', { fields: { sys_id: 'nope' } }, 'Lan Le'),
    ).rejects.toThrow(IncidentWorkbenchInputError);

    await expect(
      updateIncidentInServiceNow('MaxView', 'inc-1', { fields: { 'Bad-Name': 'x' } }, 'Lan Le'),
    ).rejects.toThrow(IncidentWorkbenchInputError);
  });

  it('patches ServiceNow fields with stamped work notes and syncs the local row', async () => {
    const res = await updateIncidentInServiceNow(
      'MaxView',
      'inc-1',
      { fields: { state: '2', assigned_to: 'u'.repeat(32) }, workNotes: 'Working on it' },
      'Lan Le',
    );

    expect(mockPatchIncident).toHaveBeenCalledWith(SYS_ID, {
      state: '2',
      assigned_to: 'u'.repeat(32),
      work_notes: '[Apex: Lan Le] Working on it',
    });
    expect(mockUpsertIncident).toHaveBeenCalledTimes(1);
    expect(res?.number).toBe('INC0516091');
  });

  it('uploads attachments before posting a note and references their filenames in the note', async () => {
    mockUploadIncidentAttachment.mockResolvedValue({
      sysId: 'f'.repeat(32),
      fileName: 'error.png',
      contentType: 'image/png',
      sizeBytes: 42,
      createdBy: 'svc',
      createdOn: '2026-12-15 16:00:00',
    });

    await postIncidentNoteWithAttachments(
      'MaxView',
      'inc-1',
      {
        kind: 'comments',
        text: 'See attached screenshot',
        files: [{ fileName: 'error.png', contentType: 'image/png', buffer: Buffer.from('abc') }],
      },
      'Lan Le',
    );

    expect(mockUploadIncidentAttachment).toHaveBeenCalledTimes(1);
    expect(mockPatchIncident).toHaveBeenCalledWith(SYS_ID, {
      comments: '[Apex: Lan Le] See attached screenshot\n[Attachment: error.png]',
    });
  });
});

describe('incidentTriageAdo', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetIncidentDetail.mockResolvedValue(INCIDENT_DETAIL);
    mockGetSettings.mockResolvedValue({
      project: 'MaxView',
      closeTemplates: [],
      adoProductionIssueAssignee: 'default-owner@amergis.com',
    });
    mockSetIncidentAdoWorkItem.mockResolvedValue(true);
  });

  it('creates an ADO Production Issue assigned to the project default assignee when omitted', async () => {
    const ado = {
      createProductionIssueWorkItem: jest.fn().mockResolvedValue({
        id: 77701,
        url: 'https://dev.azure.com/amergis/MaxView/_workitems/edit/77701',
      }),
    };

    const created = await createIncidentProductionIssue(ado, {
      project: 'MaxView',
      incidentId: 'inc-1',
      title: '[INC0516091] Approver change',
      description: 'Investigate approver sync',
      reportedBy: 'lan.le@amergis.com',
    });

    expect(ado.createProductionIssueWorkItem).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '[INC0516091] Approver change',
        severity: '4 - Low (Minimal impact, low urgency)',
        reportedBy: 'lan.le@amergis.com',
        assignedTo: 'default-owner@amergis.com',
      }),
    );
    expect(mockSetIncidentAdoWorkItem).toHaveBeenCalledWith('MaxView', 'inc-1', {
      id: 77701,
      url: 'https://dev.azure.com/amergis/MaxView/_workitems/edit/77701',
    });
    expect(created).toEqual({
      id: 77701,
      url: 'https://dev.azure.com/amergis/MaxView/_workitems/edit/77701',
      assignedTo: 'default-owner@amergis.com',
    });
  });

  it('maps the ServiceNow priority to the Production Issue severity', () => {
    expect(severityForPriority('1 - Critical')).toBe('1 - Critical (Business-critical failure; users blocked)');
    expect(severityForPriority('2 - High')).toBe('2 - High (Significant impact on operations)');
    expect(severityForPriority(null)).toBe('3 - Medium (Moderate impact, limited scope)');
  });

  it('validates title and description', async () => {
    const ado = { createProductionIssueWorkItem: jest.fn() };
    await expect(
      createIncidentProductionIssue(ado, {
        project: 'MaxView',
        incidentId: 'inc-1',
        title: '',
        description: 'x',
      }),
    ).rejects.toThrow(IncidentAdoInputError);
  });
});

describe('parseJournalFromFields', () => {
  it('parses combined work notes and customer comments from ServiceNow display values', () => {
    const entries = parseJournalFromFields({
      comments_and_work_notes: {
        value: '',
        displayValue: [
          '12/16/2026 12:07 PM - Maxview Change User API (Work notes)',
          '[Apex: Lan Le] Live self-check work note.',
          '',
          '12/16/2026 11:00 AM - Jane Doe (Additional comments)',
          'Customer reply line 1',
          'Customer reply line 2',
          '',
        ].join('\n'),
      },
    });
    expect(entries).toEqual([
      {
        sysId: 'fallback-0-work_notes',
        element: 'work_notes',
        createdOn: '12/16/2026 12:07 PM',
        createdBy: 'Maxview Change User API',
        value: '[Apex: Lan Le] Live self-check work note.',
      },
      {
        sysId: 'fallback-1-comments',
        element: 'comments',
        createdOn: '12/16/2026 11:00 AM',
        createdBy: 'Jane Doe',
        value: 'Customer reply line 1\nCustomer reply line 2',
      },
    ]);
  });
});

describe('withFallbackChoices', () => {
  it('fills empty choice lists with standard defaults and reconciles live display values', () => {
    const result = withFallbackChoices(
      { state: [], impact: [], priority: [{ value: '1', label: 'Custom P1' }] },
      {
        state: { value: '2', displayValue: 'Active' },
        impact: { value: '4', displayValue: '3 - single user (non-VIP)' },
      },
    );
    expect(result.priority).toEqual([{ value: '1', label: 'Custom P1' }]);
    expect(result.state.find((o) => o.value === '2')).toEqual({ value: '2', label: 'Active' });
    expect(result.impact.find((o) => o.value === '4')).toEqual({
      value: '4',
      label: '3 - single user (non-VIP)',
    });
  });
});
