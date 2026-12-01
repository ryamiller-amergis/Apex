import { AzureDevOpsService, parseTestCaseStepsXml, placeableSuitePaths } from '../services/azureDevOps';
import { TestSuiteType, type TestSuite } from 'azure-devops-node-api/interfaces/TestPlanInterfaces';
import * as azdev from 'azure-devops-node-api';
import { retryWithBackoff } from '../utils/retry';

// Mock the retry utility
jest.mock('../utils/retry', () => ({
  retryWithBackoff: jest.fn((fn) => fn()),
}));

// Mock Azure DevOps Node API
jest.mock('azure-devops-node-api');

describe('AzureDevOpsService', () => {
  let mockConnection: any;
  let mockWitApi: any;
  let mockCoreApi: any;
  let mockGitApi: any;
  
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    
    // Set up environment variables
    process.env = {
      ...originalEnv,
      ADO_ORG: 'https://dev.azure.com/test-org',
      ADO_PAT: 'test-pat',
      ADO_PROJECT: 'TestProject',
      ADO_AREA_PATH: 'TestProject\\TestArea',
    };

    // Mock WIT API
    mockWitApi = {
      queryByWiql: jest.fn(),
      getWorkItems: jest.fn(),
      getWorkItem: jest.fn(),
      getRevisions: jest.fn(),
      updateWorkItem: jest.fn(),
      createWorkItem: jest.fn(),
    };

    // Mock Core API
    mockCoreApi = {
      getProject: jest.fn(),
    };

    mockGitApi = {
      getPullRequest: jest.fn(),
    };

    // Mock Connection
    mockConnection = {
      getWorkItemTrackingApi: jest.fn().mockResolvedValue(mockWitApi),
      getCoreApi: jest.fn().mockResolvedValue(mockCoreApi),
      getGitApi: jest.fn().mockResolvedValue(mockGitApi),
    };

    // Mock WebApi constructor
    (azdev.WebApi as any) = jest.fn().mockReturnValue(mockConnection);
    (azdev.getPersonalAccessTokenHandler as any) = jest.fn();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('constructor', () => {
    it('should create service with environment variables', () => {
      const service = new AzureDevOpsService();
      expect(azdev.WebApi).toHaveBeenCalledWith(
        'https://dev.azure.com/test-org',
        undefined,
        expect.objectContaining({ socketTimeout: 120000 })
      );
    });

    it('should allow override of project and area path', () => {
      const service = new AzureDevOpsService('CustomProject', 'CustomProject\\CustomArea');
      expect(service).toBeDefined();
    });

    it('should throw error when required env variables are missing', () => {
      delete process.env.ADO_ORG;
      expect(() => new AzureDevOpsService()).toThrow(
        'Missing required environment variable: ADO_ORG must be provided'
      );
    });
  });

  describe('queryWorkItemLinksByWiql', () => {
    it('preserves source and target IDs and ignores incomplete relation rows', async () => {
      mockWitApi.queryByWiql.mockResolvedValue({
        workItemRelations: [
          { source: { id: 10 }, target: { id: 101 } },
          { source: { id: 20 }, target: { id: 102 } },
          { source: { id: 30 } },
        ],
      });
      const service = new AzureDevOpsService();

      await expect(service.queryWorkItemLinksByWiql('SELECT links')).resolves.toEqual([
        { sourceId: 10, targetId: 101 },
        { sourceId: 20, targetId: 102 },
      ]);
      expect(mockWitApi.queryByWiql).toHaveBeenCalledWith(
        { query: 'SELECT links' },
        { project: 'TestProject' },
      );
    });
  });

  describe('listProjectBacklogWorkItems', () => {
    it('loads every epic, feature, PBI, TBI, and bug in the project without the calendar filters', async () => {
      mockWitApi.queryByWiql.mockResolvedValue({
        workItems: [{ id: 90441 }, { id: 12 }],
      });
      mockWitApi.getWorkItems.mockResolvedValue([
        {
          id: 90441,
          fields: {
            'System.Title': 'A backlog item',
            'System.State': 'New',
            'System.WorkItemType': 'Product Backlog Item',
          },
        },
        {
          id: 12,
          fields: {
            'System.Title': 'A bug',
            'System.State': 'Active',
            'System.WorkItemType': 'Bug',
          },
        },
      ]);

      const service = new AzureDevOpsService('MaxView', 'MaxView\\MaxView Infra Team');
      const result = await service.listProjectBacklogWorkItems();

      const wiql = mockWitApi.queryByWiql.mock.calls[0][0].query as string;
      expect(wiql).toContain("[System.TeamProject] = 'MaxView'");
      expect(wiql).toContain("[System.WorkItemType] = 'Epic'");
      expect(wiql).toContain("[System.WorkItemType] = 'Feature'");
      expect(wiql).toContain("[System.WorkItemType] = 'Product Backlog Item'");
      expect(wiql).toContain("[System.WorkItemType] = 'Technical Backlog Item'");
      expect(wiql).toContain("[System.WorkItemType] = 'Bug'");
      expect(wiql).not.toContain('AreaPath');
      expect(wiql).not.toContain('DueDate');
      expect(wiql).not.toContain('TargetDate');
      expect(mockWitApi.queryByWiql).toHaveBeenCalledWith(
        expect.objectContaining({ query: wiql }),
        { project: 'MaxView' },
        undefined,
        20000,
      );
      expect(result).toEqual({
        truncated: false,
        items: [
          { id: 90441, title: 'A backlog item', state: 'New', workItemType: 'Product Backlog Item' },
          { id: 12, title: 'A bug', state: 'Active', workItemType: 'Bug' },
        ],
      });
    });
  });

  describe('getWorkItems', () => {
    it('should fetch work items without date range', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.queryByWiql.mockResolvedValue({
        workItems: [{ id: 1 }, { id: 2 }],
      });

      mockWitApi.getWorkItems.mockResolvedValue([
        {
          id: 1,
          fields: {
            'System.Id': 1,
            'System.Title': 'Test Item 1',
            'System.State': 'New',
            'System.WorkItemType': 'Product Backlog Item',
            'System.ChangedDate': '2024-01-01T00:00:00Z',
            'System.CreatedDate': '2024-01-01T00:00:00Z',
            'System.AreaPath': 'TestProject\\TestArea',
            'System.IterationPath': 'TestProject\\Sprint 1',
          },
        },
        {
          id: 2,
          fields: {
            'System.Id': 2,
            'System.Title': 'Test Item 2',
            'System.State': 'In Progress',
            'System.WorkItemType': 'Product Backlog Item',
            'System.ChangedDate': '2024-01-02T00:00:00Z',
            'System.CreatedDate': '2024-01-02T00:00:00Z',
            'System.AreaPath': 'TestProject\\TestArea',
            'System.IterationPath': 'TestProject\\Sprint 1',
            'System.AssignedTo': { displayName: 'John Doe' },
            'Microsoft.VSTS.Scheduling.DueDate': '2024-01-15T00:00:00Z',
          },
        },
      ]);

      const result = await service.getWorkItems();

      expect(mockWitApi.queryByWiql).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.stringContaining("'TestProject'"),
        }),
        { project: 'TestProject' }
      );

      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({
        id: 1,
        title: 'Test Item 1',
        state: 'New',
        workItemType: 'Product Backlog Item',
      });
    });

    it('should fetch work items with date range filter', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.queryByWiql.mockResolvedValue({
        workItems: [{ id: 1 }],
      });

      mockWitApi.getWorkItems.mockResolvedValue([
        {
          id: 1,
          fields: {
            'System.Id': 1,
            'System.Title': 'Test Item',
            'System.State': 'New',
            'System.WorkItemType': 'Product Backlog Item',
            'System.ChangedDate': '2024-01-01T00:00:00Z',
            'System.CreatedDate': '2024-01-01T00:00:00Z',
            'System.AreaPath': 'TestProject\\TestArea',
            'System.IterationPath': 'TestProject\\Sprint 1',
          },
        },
      ]);

      await service.getWorkItems('2024-01-01', '2024-01-31');

      expect(mockWitApi.queryByWiql).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.stringContaining("'2024-01-01'"),
        }),
        { project: 'TestProject' }
      );
    });

    it('should return empty array when no work items found', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.queryByWiql.mockResolvedValue({
        workItems: [],
      });

      const result = await service.getWorkItems();
      expect(result).toEqual([]);
    });

    it('should handle work items in batches of 200', async () => {
      const service = new AzureDevOpsService();
      
      // Create 250 work item IDs
      const workItems = Array.from({ length: 250 }, (_, i) => ({ id: i + 1 }));
      
      mockWitApi.queryByWiql.mockResolvedValue({ workItems });
      mockWitApi.getWorkItems.mockResolvedValue([]);

      await service.getWorkItems();

      // Field batches only (200 + 50). Parents come back from WIQL, not another work-item download.
      expect(mockWitApi.getWorkItems).toHaveBeenCalledTimes(2);
    });
  });

  describe('getFeaturesByEpicIds', () => {
    it('returns a feature list for every requested epic, including the 201st', async () => {
      const service = new AzureDevOpsService();
      const epicIds = Array.from({ length: 201 }, (_, index) => index + 1);

      mockWitApi.queryByWiql.mockImplementation(async (wiql: { query: string }) => {
        const match = wiql.query.match(/IN \(([^)]+)\)/);
        const sources = match ? match[1].split(',').map((value) => Number(value.trim())) : [];
        return {
          workItemRelations: sources.map((source) => ({
            source: { id: source },
            target: { id: source + 10000 },
          })),
        };
      });
      mockWitApi.getWorkItems.mockImplementation(async (ids: number[]) =>
        ids.map((id) => ({
          id,
          fields: {
            'System.Id': id,
            'System.Title': `Feature ${id}`,
            'System.State': 'Active',
            'System.WorkItemType': 'Feature',
            'System.ChangedDate': '2024-01-01T00:00:00Z',
            'System.CreatedDate': '2024-01-01T00:00:00Z',
          },
        })),
      );

      const result = await service.getFeaturesByEpicIds(epicIds);

      expect(Object.keys(result)).toHaveLength(201);
      expect(result[1]).toEqual([expect.objectContaining({ id: 10001, workItemType: 'Feature' })]);
      expect(result[201]).toEqual([expect.objectContaining({ id: 10201, workItemType: 'Feature' })]);
    });

    it('rejects when a link query fails instead of returning empty feature lists', async () => {
      const service = new AzureDevOpsService();
      mockWitApi.queryByWiql.mockRejectedValue(new Error('wiql down'));

      await expect(service.getFeaturesByEpicIds([10])).rejects.toThrow('wiql down');
    });
  });

  describe('getReleaseEpics leaf rollup', () => {
    function adoItem(id: number, workItemType: string, state: string) {
      return {
        id,
        fields: {
          'System.Id': id,
          'System.Title': `${workItemType} ${id}`,
          'System.State': state,
          'System.WorkItemType': workItemType,
          'System.Tags': workItemType === 'Epic' ? 'ReleaseVersion' : '',
          'System.Description': '',
        },
      };
    }

    it('counts each release from its own leaves when both releases share one link graph', async () => {
      const service = new AzureDevOpsService();
      const items = new Map<number, ReturnType<typeof adoItem>>([
        [10, adoItem(10, 'Epic', 'Active')],
        [20, adoItem(20, 'Epic', 'Active')],
        [100, adoItem(100, 'Feature', 'Active')],
        [200, adoItem(200, 'Feature', 'Active')],
        [101, adoItem(101, 'Product Backlog Item', 'Done')],
        [102, adoItem(102, 'Task', 'Done')],
        [201, adoItem(201, 'Product Backlog Item', 'New')],
      ]);

      mockWitApi.queryByWiql.mockImplementation(async (wiql: { query: string }) => {
        const query = wiql.query;
        if (query.includes('Hierarchy-Forward')) {
          return {
            workItemRelations: [
              { source: { id: 100 }, target: { id: 101 } },
              { source: { id: 101 }, target: { id: 102 } },
              { source: { id: 200 }, target: { id: 201 } },
            ],
          };
        }
        if (query.includes('Related')) {
          return {
            workItemRelations: [
              { source: { id: 10 }, target: { id: 100 } },
              { source: { id: 20 }, target: { id: 200 } },
            ],
          };
        }
        return { workItems: [{ id: 10 }, { id: 20 }] };
      });
      mockWitApi.getWorkItems.mockImplementation(async (ids: number[]) =>
        ids.map((id) => items.get(id)).filter((item) => item !== undefined),
      );

      const result = await service.getReleaseEpics();
      const first = result.find((epic) => epic.id === 10);
      const second = result.find((epic) => epic.id === 20);

      expect(first).toMatchObject({ totalItems: 1, greenItems: 1, redItems: 0, completedItems: 1 });
      expect(first.childItemsSummary.map((leaf: { id: number }) => leaf.id)).toEqual([101]);
      expect(second).toMatchObject({ totalItems: 1, greenItems: 0, redItems: 1, completedItems: 0 });
      expect(second.childItemsSummary.map((leaf: { id: number }) => leaf.id)).toEqual([201]);
    });

    it('rejects the release list when a link query fails', async () => {
      const service = new AzureDevOpsService();
      mockWitApi.queryByWiql.mockImplementation(async (wiql: { query: string }) => {
        if (wiql.query.includes('WorkItemLinks')) throw new Error('wiql down');
        return { workItems: [{ id: 10 }] };
      });
      mockWitApi.getWorkItems.mockResolvedValue([adoItem(10, 'Epic', 'Active')]);

      await expect(service.getReleaseEpics()).rejects.toThrow('wiql down');
    });
  });

  describe('getQaTestGenerationContext', () => {
    it('returns PBIs and Bugs as targets and TBIs as context', async () => {
      mockWitApi.queryByWiql.mockResolvedValue({
        workItemRelations: [
          { source: { id: 10 }, target: { id: 20 } },
          { source: { id: 20 }, target: { id: 30 } },
          { source: { id: 20 }, target: { id: 31 } },
        ],
      });
      mockWitApi.getWorkItems.mockResolvedValue([
        {
          id: 10,
          fields: {
            'System.Title': 'Release',
            'System.State': 'Active',
            'System.WorkItemType': 'Epic',
            'System.AreaPath': 'MaxView',
          },
        },
        {
          id: 20,
          fields: {
            'System.Title': 'Checkout',
            'System.State': 'Active',
            'System.WorkItemType': 'Feature',
            'System.AreaPath': 'MaxView',
          },
        },
        {
          id: 30,
          fields: {
            'System.Title': 'Pay by card',
            'System.State': 'New',
            'System.WorkItemType': 'Product Backlog Item',
            'System.AreaPath': 'MaxView',
            'Microsoft.VSTS.Common.AcceptanceCriteria': '<p>Payment succeeds</p>',
          },
        },
        {
          id: 31,
          fields: {
            'System.Title': 'Gateway client',
            'System.State': 'New',
            'System.WorkItemType': 'Technical Backlog Item',
            'System.AreaPath': 'MaxView',
          },
        },
      ]);

      const service = new AzureDevOpsService('MaxView');
      const context = await service.getQaTestGenerationContext(10);

      expect(context?.root.id).toBe(10);
      expect(context?.targets.map((item) => item.id)).toEqual([30]);
      expect(context?.technicalContext.map((item) => item.id)).toEqual([31]);
      expect(context?.targets[0].parentId).toBe(20);
    });
  });

  describe('calculateCycleTime', () => {
    it('should calculate cycle time with valid state transitions', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.getRevisions.mockResolvedValue([
        {
          fields: {
            'System.State': 'New',
            'System.ChangedDate': '2024-01-01T00:00:00Z',
          },
        },
        {
          fields: {
            'System.State': 'In Progress',
            'System.ChangedDate': '2024-01-05T00:00:00Z',
            'System.AssignedTo': { displayName: 'John Doe' },
          },
        },
        {
          fields: {
            'System.State': 'Ready For Test',
            'System.ChangedDate': '2024-01-10T00:00:00Z',
            'System.AssignedTo': { displayName: 'Jane Tester' },
          },
        },
        {
          fields: {
            'System.State': 'UAT - Ready For Test',
            'System.ChangedDate': '2024-01-12T00:00:00Z',
          },
        },
      ]);

      const result = await service.calculateCycleTime(1);

      expect(result).toBeDefined();
      expect(result?.inProgressDate).toBe('2024-01-05');
      expect(result?.qaReadyDate).toBe('2024-01-10');
      expect(result?.uatReadyDate).toBe('2024-01-12');
      expect(result?.cycleTimeDays).toBe(5);
      expect(result?.qaCycleTimeDays).toBe(2);
      expect(result?.assignedTo).toBe('John Doe');
      expect(result?.qaAssignedTo).toBe('Jane Tester');
    });

    it('should return undefined when no revisions exist', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.getRevisions.mockResolvedValue([]);

      const result = await service.calculateCycleTime(1);
      expect(result).toBeUndefined();
    });

    it('should return undefined on error', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.getRevisions.mockRejectedValue(new Error('API Error'));

      const result = await service.calculateCycleTime(1);
      expect(result).toBeUndefined();
    });
  });

  describe('updateDueDate', () => {
    it('should set due date with proper ISO format', async () => {
      const service = new AzureDevOpsService();

      await service.updateDueDate(1, '2024-03-15');

      expect(mockWitApi.updateWorkItem).toHaveBeenCalledWith(
        {},
        expect.arrayContaining([
          expect.objectContaining({
            op: 'add',
            path: '/fields/Microsoft.VSTS.Scheduling.DueDate',
            value: expect.stringMatching(/2024-03-15/),
          }),
        ]),
        1,
        'TestProject'
      );
    });

    it('should remove due date when null is provided', async () => {
      const service = new AzureDevOpsService();

      await service.updateDueDate(1, null);

      expect(mockWitApi.updateWorkItem).toHaveBeenCalledWith(
        {},
        expect.arrayContaining([
          expect.objectContaining({
            op: 'remove',
            path: '/fields/Microsoft.VSTS.Scheduling.DueDate',
          }),
        ]),
        1,
        'TestProject'
      );
    });

    it('should include reason in history when provided', async () => {
      const service = new AzureDevOpsService();

      await service.updateDueDate(1, '2024-03-15', 'Client request');

      expect(mockWitApi.updateWorkItem).toHaveBeenCalledWith(
        {},
        expect.arrayContaining([
          expect.objectContaining({
            op: 'add',
            path: '/fields/System.History',
            value: 'Due date change reason: Client request',
          }),
        ]),
        1,
        'TestProject'
      );
    });
  });

  describe('updateWorkItemField', () => {
    it('should update field with friendly name mapping', async () => {
      const service = new AzureDevOpsService();

      await service.updateWorkItemField(1, 'state', 'In Progress');

      expect(mockWitApi.updateWorkItem).toHaveBeenCalledWith(
        {},
        expect.arrayContaining([
          expect.objectContaining({
            op: 'add',
            path: '/fields/System.State',
            value: 'In Progress',
          }),
        ]),
        1,
        'TestProject'
      );
    });

    it('should remove field when value is null', async () => {
      const service = new AzureDevOpsService();

      await service.updateWorkItemField(1, 'assignedTo', null);

      expect(mockWitApi.updateWorkItem).toHaveBeenCalledWith(
        {},
        expect.arrayContaining([
          expect.objectContaining({
            op: 'remove',
            path: '/fields/System.AssignedTo',
          }),
        ]),
        1,
        'TestProject'
      );
    });

    it('should use custom field name directly if not in mapping', async () => {
      const service = new AzureDevOpsService();

      await service.updateWorkItemField(1, 'Custom.MyField', 'test value');

      expect(mockWitApi.updateWorkItem).toHaveBeenCalledWith(
        {},
        expect.arrayContaining([
          expect.objectContaining({
            op: 'add',
            path: '/fields/Custom.MyField',
            value: 'test value',
          }),
        ]),
        1,
        'TestProject'
      );
    });
  });

  describe('healthCheck', () => {
    it('should return true when connection is healthy', async () => {
      const service = new AzureDevOpsService();
      
      mockCoreApi.getProject.mockResolvedValue({ name: 'TestProject' });

      const result = await service.healthCheck();
      expect(result).toBe(true);
      expect(mockCoreApi.getProject).toHaveBeenCalledWith('TestProject');
    });

    it('should return false when connection fails', async () => {
      const service = new AzureDevOpsService();
      
      mockCoreApi.getProject.mockRejectedValue(new Error('Connection failed'));

      const result = await service.healthCheck();
      expect(result).toBe(false);
    });
  });

  describe('calculateCycleTimeForItems', () => {
    it('should calculate cycle time for multiple items in batches', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.getRevisions.mockResolvedValue([
        {
          fields: {
            'System.State': 'In Progress',
            'System.ChangedDate': '2024-01-01T00:00:00Z',
          },
        },
        {
          fields: {
            'System.State': 'Ready For Test',
            'System.ChangedDate': '2024-01-05T00:00:00Z',
          },
        },
      ]);

      const result = await service.calculateCycleTimeForItems([1, 2, 3]);

      expect(result).toBeDefined();
      expect(Object.keys(result)).toHaveLength(3);
    });

    it('should handle items without cycle time data', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.getRevisions.mockResolvedValue([]);

      const result = await service.calculateCycleTimeForItems([1]);

      expect(result).toEqual({});
    });
  });

  describe('getDueDateChangeHistory', () => {
    it('should extract due date changes from revisions', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.getRevisions.mockResolvedValue([
        {
          fields: {
            'Microsoft.VSTS.Scheduling.DueDate': '2024-01-10T00:00:00Z',
            'System.ChangedBy': { displayName: 'John Doe' },
            'System.ChangedDate': '2024-01-01T00:00:00Z',
          },
        },
        {
          fields: {
            'Microsoft.VSTS.Scheduling.DueDate': '2024-01-15T00:00:00Z',
            'System.ChangedBy': { displayName: 'Jane Smith' },
            'System.ChangedDate': '2024-01-02T00:00:00Z',
            'System.History': 'Due date change reason: Client request',
          },
        },
      ]);

      const result = await service.getDueDateChangeHistory([1]);

      expect(result).toHaveLength(2);
      // First change: undefined -> 2024-01-10
      expect(result[0]).toMatchObject({
        changedBy: 'John Doe',
        oldDueDate: undefined,
        newDueDate: '2024-01-10',
      });
      // Second change: 2024-01-10 -> 2024-01-15
      expect(result[1]).toMatchObject({
        changedBy: 'Jane Smith',
        oldDueDate: '2024-01-10',
        newDueDate: '2024-01-15',
        reason: 'Client request',
      });
    });

    it('should handle items with no revisions', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.getRevisions.mockResolvedValue([]);

      const result = await service.getDueDateChangeHistory([1]);

      expect(result).toEqual([]);
    });

    it('should return empty array on error', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.getRevisions.mockRejectedValue(new Error('API Error'));

      const result = await service.getDueDateChangeHistory([1]);

      expect(result).toEqual([]);
    });
  });

  describe('getEpicChildren', () => {
    it('should fetch child PBIs from epic hierarchy', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.queryByWiql.mockResolvedValue({
        workItemRelations: [
          { target: { id: 100 } }, // Epic itself
          { target: { id: 101 } }, // Feature
          { target: { id: 102 } }, // PBI
        ],
      });

      mockWitApi.getWorkItems.mockResolvedValue([
        {
          id: 101,
          fields: {
            'System.Id': 101,
            'System.Title': 'Feature',
            'System.WorkItemType': 'Feature',
            'System.State': 'New',
            'System.ChangedDate': '2024-01-01T00:00:00Z',
            'System.CreatedDate': '2024-01-01T00:00:00Z',
            'System.AreaPath': 'TestProject\\TestArea',
            'System.IterationPath': 'TestProject\\Sprint 1',
          },
        },
        {
          id: 102,
          fields: {
            'System.Id': 102,
            'System.Title': 'PBI',
            'System.WorkItemType': 'Product Backlog Item',
            'System.State': 'New',
            'System.ChangedDate': '2024-01-01T00:00:00Z',
            'System.CreatedDate': '2024-01-01T00:00:00Z',
            'System.AreaPath': 'TestProject\\TestArea',
            'System.IterationPath': 'TestProject\\Sprint 1',
          },
        },
      ]);

      const result = await service.getEpicChildren(100);

      expect(result).toHaveLength(1); // Only Feature, PBI filtered out
      expect(result[0].workItemType).toBe('Feature');
    });

    it('should return empty array when epic has no children', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.queryByWiql.mockResolvedValue({
        workItemRelations: [],
      });

      const result = await service.getEpicChildren(100);
      expect(result).toEqual([]);
    });
  });

  describe('QA Complete Date', () => {
    it('should fetch work items with qaCompleteDate field', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.queryByWiql.mockResolvedValue({
        workItems: [{ id: 1 }],
      });

      // Create a date at noon to avoid timezone issues in tests
      const testDate = new Date(2024, 0, 20, 12, 0, 0); // Jan 20, 2024 at noon

      mockWitApi.getWorkItems.mockResolvedValue([
        {
          id: 1,
          fields: {
            'System.Id': 1,
            'System.Title': 'Test Item',
            'System.State': 'Ready For Test',
            'System.WorkItemType': 'Product Backlog Item',
            'System.ChangedDate': '2024-01-01T00:00:00Z',
            'System.CreatedDate': '2024-01-01T00:00:00Z',
            'System.AreaPath': 'TestProject\\TestArea',
            'System.IterationPath': 'TestProject\\Sprint 1',
            'Custom.QACompleteDate': testDate.toISOString(),
          },
        },
      ]);

      const result = await service.getWorkItems();

      expect(result).toHaveLength(1);
      expect(result[0].qaCompleteDate).toBe('2024-01-20');
    });

    it('should handle work items without qaCompleteDate', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.queryByWiql.mockResolvedValue({
        workItems: [{ id: 1 }],
      });

      mockWitApi.getWorkItems.mockResolvedValue([
        {
          id: 1,
          fields: {
            'System.Id': 1,
            'System.Title': 'Test Item',
            'System.State': 'New',
            'System.WorkItemType': 'Product Backlog Item',
            'System.ChangedDate': '2024-01-01T00:00:00Z',
            'System.CreatedDate': '2024-01-01T00:00:00Z',
            'System.AreaPath': 'TestProject\\TestArea',
            'System.IterationPath': 'TestProject\\Sprint 1',
          },
        },
      ]);

      const result = await service.getWorkItems();

      expect(result).toHaveLength(1);
      expect(result[0].qaCompleteDate).toBeUndefined();
    });

    it('should update qaCompleteDate field via updateWorkItemField', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.updateWorkItem.mockResolvedValue({});

      await service.updateWorkItemField(123, 'qaCompleteDate', '2024-01-25');

      expect(mockWitApi.updateWorkItem).toHaveBeenCalledWith(
        {},
        expect.arrayContaining([
          expect.objectContaining({
            op: 'add',
            path: '/fields/Custom.QACompleteDate',
            value: expect.stringContaining('2024-01-25'),
          }),
        ]),
        123,
        'TestProject'
      );
    });

    it('should convert qaCompleteDate to ISO string when updating', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.updateWorkItem.mockResolvedValue({});

      await service.updateWorkItemField(123, 'qaCompleteDate', '2024-01-25');

      const callArgs = mockWitApi.updateWorkItem.mock.calls[0];
      const patchDoc = callArgs[1];
      const addOperation = patchDoc.find((op: any) => op.path === '/fields/Custom.QACompleteDate');
      
      expect(addOperation).toBeDefined();
      expect(addOperation.value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });

    it('should remove qaCompleteDate when value is undefined', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.updateWorkItem.mockResolvedValue({});

      await service.updateWorkItemField(123, 'qaCompleteDate', undefined);

      expect(mockWitApi.updateWorkItem).toHaveBeenCalledWith(
        {},
        expect.arrayContaining([
          expect.objectContaining({
            op: 'remove',
            path: '/fields/Custom.QACompleteDate',
          }),
        ]),
        123,
        'TestProject'
      );
    });

    it('should remove qaCompleteDate when value is empty string', async () => {
      const service = new AzureDevOpsService();
      
      mockWitApi.updateWorkItem.mockResolvedValue({});

      await service.updateWorkItemField(123, 'qaCompleteDate', '');

      expect(mockWitApi.updateWorkItem).toHaveBeenCalledWith(
        {},
        expect.arrayContaining([
          expect.objectContaining({
            op: 'remove',
            path: '/fields/Custom.QACompleteDate',
          }),
        ]),
        123,
        'TestProject'
      );
    });
  });

  describe('getWorkItemsAssignedToUser', () => {
    it('queries active Features, PBIs, TBIs, and Bugs assigned to the user', async () => {
      const service = new AzureDevOpsService('MaxView');

      mockWitApi.queryByWiql.mockResolvedValue({
        workItems: [{ id: 101 }, { id: 102 }],
      });

      mockWitApi.getWorkItems.mockResolvedValue([
        {
          id: 101,
          fields: {
            'System.Title': 'Login feature',
            'System.WorkItemType': 'Feature',
            'System.State': 'In Progress',
            'System.AssignedTo': { uniqueName: 'jane@example.com' },
            'System.AreaPath': 'MaxView\\Team',
            'System.IterationPath': 'MaxView\\Sprint 1',
            'System.Tags': 'apex; wave-1',
          },
        },
        {
          id: 102,
          fields: {
            'System.Title': 'Fix crash',
            'System.WorkItemType': 'Bug',
            'System.State': 'New',
            'System.AssignedTo': { uniqueName: 'jane@example.com' },
          },
        },
      ]);

      const result = await service.getWorkItemsAssignedToUser('Jane Developer', 'MaxView');

      expect(mockWitApi.queryByWiql).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.stringContaining("[System.AssignedTo] = 'Jane Developer'"),
        }),
        { project: 'MaxView' },
      );

      const wiql = mockWitApi.queryByWiql.mock.calls[0][0].query as string;
      expect(wiql).toContain("[System.WorkItemType] IN ('Feature', 'Product Backlog Item', 'Technical Backlog Item', 'Bug', 'Production Issue')");
      expect(wiql).toContain("[System.State] NOT IN ('Done', 'Closed', 'Removed')");

      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({
        id: 101,
        title: 'Login feature',
        workItemType: 'Feature',
        state: 'In Progress',
        assignedTo: 'jane@example.com',
        project: 'MaxView',
        areaPath: 'MaxView\\Team',
        iterationPath: 'MaxView\\Sprint 1',
        tags: 'apex; wave-1',
      });
      expect(result[1]).toMatchObject({
        id: 102,
        title: 'Fix crash',
        workItemType: 'Bug',
      });
    });

    it('escapes single quotes in display names', async () => {
      const service = new AzureDevOpsService('MaxView');

      mockWitApi.queryByWiql.mockResolvedValue({ workItems: [] });

      await service.getWorkItemsAssignedToUser("O'Brien", 'MaxView');

      const wiql = mockWitApi.queryByWiql.mock.calls[0][0].query as string;
      expect(wiql).toContain("[System.AssignedTo] = 'O''Brien'");
    });

    it('omits active-state filter when activeOnly is false', async () => {
      const service = new AzureDevOpsService('MaxView');

      mockWitApi.queryByWiql.mockResolvedValue({ workItems: [] });

      await service.getWorkItemsAssignedToUser('Jane Developer', 'MaxView', { activeOnly: false });

      const wiql = mockWitApi.queryByWiql.mock.calls[0][0].query as string;
      expect(wiql).not.toContain("[System.State] NOT IN");
    });

    it('pulls in the parent feature so children can stack under it', async () => {
      const service = new AzureDevOpsService('MaxView');

      mockWitApi.queryByWiql
        .mockResolvedValueOnce({ workItems: [{ id: 32 }, { id: 31 }] })
        .mockResolvedValueOnce({ workItems: [{ id: 30 }] });
      mockWitApi.getWorkItems
        .mockResolvedValueOnce([
          {
            id: 32,
            fields: {
              'System.Title': 'Crash on save',
              'System.WorkItemType': 'Bug',
              'System.State': 'New',
              'System.AssignedTo': { uniqueName: 'jane@example.com' },
              'System.Parent': 31,
            },
          },
          {
            id: 31,
            fields: {
              'System.Title': 'Save the form',
              'System.WorkItemType': 'Product Backlog Item',
              'System.State': 'New',
              'System.AssignedTo': { uniqueName: 'jane@example.com' },
              'System.Parent': '30',
            },
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 30,
            fields: {
              'System.Title': 'Onboarding',
              'System.WorkItemType': 'Feature',
              'System.State': 'In Progress',
              'System.AssignedTo': { uniqueName: 'someone-else@example.com' },
            },
          },
        ]);

      const result = await service.getWorkItemsAssignedToUser('Jane Developer', 'MaxView');

      expect(result.map((item) => item.id)).toEqual([32, 31, 30]);
      expect(result[0]).toMatchObject({ id: 32, parentId: 30, workItemType: 'Bug' });
      expect(result[1]).toMatchObject({ id: 31, parentId: 30, workItemType: 'Product Backlog Item' });
      expect(result[2]).toMatchObject({
        id: 30,
        title: 'Onboarding',
        workItemType: 'Feature',
        groupingOnly: true,
      });
    });
  });

  describe('createWorkItemForPrd — APEX origin tagging', () => {
    function tagsFromLastCreate(): string | undefined {
      const patch = mockWitApi.createWorkItem.mock.calls[0][1] as Array<{ path: string; value: unknown }>;
      const tagOp = patch.find((op) => op.path === '/fields/System.Tags');
      return tagOp?.value as string | undefined;
    }

    it('stamps the apex tag on a created Feature', async () => {
      const service = new AzureDevOpsService('MaxView');
      mockWitApi.createWorkItem.mockResolvedValue({ id: 501 });

      await service.createWorkItemForPrd({ type: 'Feature', title: 'Shift scheduler' });

      const tags = tagsFromLastCreate();
      expect(tags).toBeDefined();
      expect(tags!.split(';').map((t) => t.trim())).toContain('apex');
    });

    it('merges apex with caller-supplied tags without duplicating it', async () => {
      const service = new AzureDevOpsService('MaxView');
      mockWitApi.createWorkItem.mockResolvedValue({ id: 502 });

      await service.createWorkItemForPrd({ type: 'Feature', title: 'Shift scheduler', tags: ['wave-1', 'apex'] });

      const tags = (tagsFromLastCreate() ?? '').split(';').map((t) => t.trim());
      expect(tags).toContain('apex');
      expect(tags).toContain('wave-1');
      expect(tags.filter((t) => t === 'apex')).toHaveLength(1);
    });

    it('writes Bug repro steps when the caller supplies them', async () => {
      const service = new AzureDevOpsService('MaxView');
      mockWitApi.createWorkItem.mockResolvedValue({ id: 504 });

      await service.createWorkItemForPrd({
        type: 'Bug',
        title: 'Playbook finding',
        description: '<p>Hidden description</p>',
        reproStepsHtml: '<p>Visible on the Bug form</p>',
      });

      const patch = mockWitApi.createWorkItem.mock.calls[0][1] as Array<{ path: string; value: unknown }>;
      expect(patch).toEqual(expect.arrayContaining([
        { op: 'add', path: '/fields/Microsoft.VSTS.TCM.ReproSteps', value: '<p>Visible on the Bug form</p>' },
      ]));
    });

    it('does not add the apex tag to non-Feature types', async () => {
      const service = new AzureDevOpsService('MaxView');
      mockWitApi.createWorkItem.mockResolvedValue({ id: 503 });

      await service.createWorkItemForPrd({ type: 'Product Backlog Item', title: 'A PBI' });

      // No tags provided and not a Feature → no System.Tags op at all.
      expect(tagsFromLastCreate()).toBeUndefined();
    });
  });

  describe('linkWorkItemToPullRequest (PBI-009 AC-2 / TBI-008 DoD-1)', () => {
    it('adds the native Azure Repos artifact relation', async () => {
      const service = new AzureDevOpsService('MaxView');
      mockGitApi.getPullRequest.mockResolvedValue({
        artifactId: 'vstfs:///Git/PullRequestId/project-id/repo-id/42',
      });
      mockWitApi.getWorkItem.mockResolvedValue({ relations: [] });

      await service.linkWorkItemToPullRequest('MaxView', 'MaxView', 42, 123);

      expect(mockGitApi.getPullRequest).toHaveBeenCalledWith('MaxView', 42, 'MaxView');
      expect(mockWitApi.updateWorkItem).toHaveBeenCalledWith(
        [],
        [{
          op: 'add',
          path: '/relations/-',
          value: {
            rel: 'ArtifactLink',
            url: 'vstfs:///Git/PullRequestId/project-id/repo-id/42',
            attributes: { name: 'Pull Request' },
          },
        }],
        123,
        'MaxView',
      );
    });

    it('does not add a duplicate native relation', async () => {
      const artifactId = 'vstfs:///Git/PullRequestId/project-id/repo-id/42';
      const service = new AzureDevOpsService('MaxView');
      mockGitApi.getPullRequest.mockResolvedValue({ artifactId });
      mockWitApi.getWorkItem.mockResolvedValue({
        relations: [{ rel: 'ArtifactLink', url: artifactId, attributes: { name: 'Pull Request' } }],
      });

      await service.linkWorkItemToPullRequest('MaxView', 'MaxView', 42, 123);

      expect(mockWitApi.updateWorkItem).not.toHaveBeenCalled();
    });

    it('constructs the artifact id when the PR response omits it', async () => {
      const service = new AzureDevOpsService('MaxView');
      mockGitApi.getPullRequest.mockResolvedValue({
        repository: { id: 'repo-id', project: { id: 'project-id' } },
      });
      mockWitApi.getWorkItem.mockResolvedValue({ relations: [] });

      await service.linkWorkItemToPullRequest('MaxView', 'MaxView', 42, 123);

      expect(mockWitApi.updateWorkItem).toHaveBeenCalledWith(
        [],
        [expect.objectContaining({
          value: expect.objectContaining({
            url: 'vstfs:///Git/PullRequestId/project-id/repo-id/42',
          }),
        })],
        123,
        'MaxView',
      );
    });
  });

  describe('getPullRequestStatus (VT-01 / TBI-006 DoD-1)', () => {
    it('maps a completed Azure Repos PR to merged', async () => {
      // Arrange
      const service = new AzureDevOpsService('MaxView');
      mockGitApi.getPullRequest.mockResolvedValue({ status: 'completed' });

      // Act
      const status = await service.getPullRequestStatus('MaxView', 'MaxView', 42);

      // Assert
      expect(status).toBe('merged');
      expect(mockGitApi.getPullRequest).toHaveBeenCalledWith('MaxView', 42, 'MaxView');
    });

    it('maps an active Azure Repos PR to open', async () => {
      // Arrange
      const service = new AzureDevOpsService('MaxView');
      mockGitApi.getPullRequest.mockResolvedValue({ status: 'active' });

      // Act
      const status = await service.getPullRequestStatus('MaxView', 'MaxView', 42);

      // Assert
      expect(status).toBe('open');
    });

    it('maps an abandoned Azure Repos PR to abandoned', async () => {
      // Arrange
      const service = new AzureDevOpsService('MaxView');
      mockGitApi.getPullRequest.mockResolvedValue({ status: 'abandoned' });

      // Act
      const status = await service.getPullRequestStatus('MaxView', 'MaxView', 42);

      // Assert
      expect(status).toBe('abandoned');
    });

    it('maps the numeric PullRequestStatus enum the SDK returns at runtime', async () => {
      // Arrange — azure-devops-node-api deserializes status into PullRequestStatus
      // (notSet=0, active=1, abandoned=2, completed=3).
      const service = new AzureDevOpsService('MaxView');

      // Act
      mockGitApi.getPullRequest.mockResolvedValue({ status: 3 });
      const completed = await service.getPullRequestStatus('MaxView', 'MaxView', 42);
      mockGitApi.getPullRequest.mockResolvedValue({ status: 1 });
      const active = await service.getPullRequestStatus('MaxView', 'MaxView', 42);
      mockGitApi.getPullRequest.mockResolvedValue({ status: 2 });
      const abandoned = await service.getPullRequestStatus('MaxView', 'MaxView', 42);

      // Assert
      expect(completed).toBe('merged');
      expect(active).toBe('open');
      expect(abandoned).toBe('abandoned');
    });

    it('maps an unknown or missing status to open', async () => {
      // Arrange
      const service = new AzureDevOpsService('MaxView');
      mockGitApi.getPullRequest.mockResolvedValue({});

      // Act
      const status = await service.getPullRequestStatus('MaxView', 'MaxView', 42);

      // Assert
      expect(status).toBe('open');
    });
  });

  describe('getRelatedItemsCycleTime', () => {
    function relatedEpic(relatedId: number) {
      mockWitApi.getWorkItem.mockResolvedValue({
        id: 99,
        relations: [
          {
            rel: 'System.LinkTypes.Related',
            url: `https://dev.azure.com/test-org/TestProject/_apis/wit/workItems/${relatedId}`,
          },
        ],
      });
      mockWitApi.getWorkItems.mockResolvedValue([
        {
          id: relatedId,
          fields: {
            'System.Title': `Work item ${relatedId}`,
            'System.State': 'Done',
            'System.WorkItemType': 'Product Backlog Item',
          },
        },
      ]);
    }

    it('AC-0 uses last In Progress, not first', async () => {
      const service = new AzureDevOpsService();
      relatedEpic(1);
      mockWitApi.getRevisions.mockResolvedValue([
        { fields: { 'System.State': 'New', 'System.ChangedDate': '2024-01-01T00:00:00Z' } },
        { fields: { 'System.State': 'In Progress', 'System.ChangedDate': '2024-01-02T00:00:00Z' } },
        { fields: { 'System.State': 'New', 'System.ChangedDate': '2024-01-03T00:00:00Z' } },
        { fields: { 'System.State': 'In Progress', 'System.ChangedDate': '2024-01-10T00:00:00Z' } },
        { fields: { 'System.State': 'Done', 'System.ChangedDate': '2024-01-12T00:00:00Z' } },
      ]);

      const result = await service.getRelatedItemsCycleTime(99);

      expect(result.items[0].lastInProgressAt).toBe('2024-01-10T00:00:00.000Z');
      expect(result.items[0].cycleTimeDays).toBe(2);
    });

    it('returns the full work item so the report can open the details panel', async () => {
      const service = new AzureDevOpsService();
      relatedEpic(7);
      mockWitApi.getRevisions.mockResolvedValue([
        { fields: { 'System.State': 'In Progress', 'System.ChangedDate': '2024-01-01T00:00:00Z' } },
        { fields: { 'System.State': 'Done', 'System.ChangedDate': '2024-01-03T00:00:00Z' } },
      ]);

      const result = await service.getRelatedItemsCycleTime(99);

      expect(result.items[0].workItem).toMatchObject({
        id: 7,
        title: 'Work item 7',
        workItemType: 'Product Backlog Item',
      });
    });

    it('AC-2 treats Closed as the cycle-time end', async () => {
      const service = new AzureDevOpsService();
      relatedEpic(2);
      mockWitApi.getRevisions.mockResolvedValue([
        { fields: { 'System.State': 'In Progress', 'System.ChangedDate': '2024-01-01T00:00:00Z' } },
        { fields: { 'System.State': 'Closed', 'System.ChangedDate': '2024-01-04T00:00:00Z' } },
      ]);

      const result = await service.getRelatedItemsCycleTime(99);

      expect(result.items[0].lastDoneAt).toBe('2024-01-04T00:00:00.000Z');
      expect(result.items[0].cycleTimeDays).toBe(3);
    });

    it('AC-3 reopen then Done uses the later Done', async () => {
      const service = new AzureDevOpsService();
      relatedEpic(3);
      mockWitApi.getRevisions.mockResolvedValue([
        { fields: { 'System.State': 'In Progress', 'System.ChangedDate': '2024-01-01T00:00:00Z' } },
        { fields: { 'System.State': 'Done', 'System.ChangedDate': '2024-01-03T00:00:00Z' } },
        { fields: { 'System.State': 'In Progress', 'System.ChangedDate': '2024-01-05T00:00:00Z' } },
        { fields: { 'System.State': 'Done', 'System.ChangedDate': '2024-01-09T00:00:00Z' } },
      ]);

      const result = await service.getRelatedItemsCycleTime(99);

      expect(result.items[0].lastInProgressAt).toBe('2024-01-05T00:00:00.000Z');
      expect(result.items[0].lastDoneAt).toBe('2024-01-09T00:00:00.000Z');
      expect(result.items[0].cycleTimeDays).toBe(4);
    });

    it('AC-5 missing Done is incomplete', async () => {
      const service = new AzureDevOpsService();
      relatedEpic(4);
      mockWitApi.getRevisions.mockResolvedValue([
        { fields: { 'System.State': 'In Progress', 'System.ChangedDate': '2024-01-01T00:00:00Z' } },
      ]);

      const result = await service.getRelatedItemsCycleTime(99);

      expect(result.items[0].cycleTimeDays).toBeNull();
      expect(result.items[0].incompleteReason).toBe('missing_done');
      expect(result.sampleSize).toBe(0);
      expect(result.incompleteCount).toBe(1);
      expect(result.medianDays).toBeNull();
    });
  });

  describe('addPullRequestLabel', () => {
    it('creates the label when the pull request does not already have it', async () => {
      const service = new AzureDevOpsService();
      mockGitApi.getPullRequestLabels = jest.fn().mockResolvedValue([{ name: 'other' }]);
      mockGitApi.createPullRequestLabel = jest.fn().mockResolvedValue({ name: 'apex-cloud-agent' });

      await service.addPullRequestLabel({
        repo: 'MaxView',
        project: 'MaxView',
        pullRequestId: 9,
        name: 'apex-cloud-agent',
      });

      expect(mockGitApi.createPullRequestLabel).toHaveBeenCalledWith(
        { name: 'apex-cloud-agent' },
        'MaxView',
        9,
        'MaxView',
      );
    });

    it('does not create the label again when the name is already present', async () => {
      const service = new AzureDevOpsService();
      mockGitApi.getPullRequestLabels = jest.fn().mockResolvedValue([{ name: 'Apex-Cloud-Agent' }]);
      mockGitApi.createPullRequestLabel = jest.fn();

      await service.addPullRequestLabel({
        repo: 'MaxView',
        project: 'MaxView',
        pullRequestId: 9,
        name: 'apex-cloud-agent',
      });

      expect(mockGitApi.createPullRequestLabel).not.toHaveBeenCalled();
    });
  });

  describe('searchWorkItems', () => {
    const pbi = {
      id: 59642,
      fields: {
        'System.Title': 'Release item',
        'System.State': 'Active',
        'System.AssignedTo': { displayName: 'Dev One' },
        'System.WorkItemType': 'Product Backlog Item',
        'System.TeamProject': 'Apex',
        'System.AreaPath': 'Apex\\Team\\Child',
      },
    };

    it('looks up a numeric query directly by ID without a WIQL query', async () => {
      const service = new AzureDevOpsService('Apex', 'Apex\\Team');
      mockWitApi.getWorkItems.mockResolvedValue([pbi]);

      const result = await service.searchWorkItems(' 59642 ', 'All');

      expect(mockWitApi.queryByWiql).not.toHaveBeenCalled();
      expect(mockWitApi.getWorkItems).toHaveBeenCalledWith(
        [59642],
        expect.arrayContaining(['System.Title', 'System.WorkItemType']),
        undefined,
        undefined,
        2,
      );
      expect(result).toEqual([
        expect.objectContaining({
          id: 59642,
          title: 'Release item',
          state: 'Active',
          assignedTo: 'Dev One',
          workItemType: 'Product Backlog Item',
        }),
      ]);
    });

    it('returns no results when the ID does not exist or does not match the chosen type', async () => {
      const service = new AzureDevOpsService('Apex', 'Apex\\Team');

      mockWitApi.getWorkItems.mockResolvedValueOnce([null]);
      expect(await service.searchWorkItems('99999999', 'All')).toEqual([]);

      mockWitApi.getWorkItems.mockResolvedValueOnce([pbi]);
      expect(await service.searchWorkItems('59642', 'Bug')).toEqual([]);
    });

    it('finds an ID in any area of the project but not in another project', async () => {
      mockWitApi.getWorkItems.mockResolvedValue([pbi]);

      expect(await new AzureDevOpsService('Other', 'Other\\Team').searchWorkItems('59642', 'All')).toEqual([]);
      expect(await new AzureDevOpsService('Apex', 'Apex\\Teammates').searchWorkItems('59642', 'All')).toHaveLength(1);
    });

    it('checks release assignments across the whole project, not just the area', async () => {
      const service = new AzureDevOpsService('Apex', 'Apex\\Team');
      const linksSpy = jest
        .spyOn(service, 'queryWorkItemLinksByWiql')
        .mockResolvedValue([{ sourceId: 58140, targetId: 59642 }] as any);

      expect(await service.findReleaseAssignments([59642])).toEqual({ 59642: [58140] });
      const wiql = linksSpy.mock.calls[0][0];
      expect(wiql).toContain("[Source].[System.TeamProject] = 'Apex'");
      expect(wiql).not.toContain('AreaPath');
    });

    it('searches text under the area path and escapes single quotes', async () => {
      const service = new AzureDevOpsService("Team's Project", "Team's Project\\Area");
      mockWitApi.queryByWiql.mockResolvedValue({ workItems: [{ id: 59642 }] });
      mockWitApi.getWorkItems.mockResolvedValue([pbi]);

      const result = await service.searchWorkItems("can't link", "Dev's Type");

      const wiql: string = mockWitApi.queryByWiql.mock.calls[0][0].query;
      expect(wiql).toContain("[System.TeamProject] = 'Team''s Project'");
      expect(wiql).toContain("[System.AreaPath] UNDER 'Team''s Project\\Area'");
      expect(wiql).toContain("[System.WorkItemType] = 'Dev''s Type'");
      expect(wiql).toContain("[System.Title] CONTAINS 'can''t link'");
      expect(result).toHaveLength(1);
    });
  });

  describe('existing Test Cases', () => {
    it('updates title and steps and adds Tested By only when the link is missing', async () => {
      mockWitApi.getWorkItem
        .mockResolvedValueOnce({ id: 700, relations: [] })
        .mockResolvedValueOnce({
          id: 700,
          relations: [{ rel: 'Microsoft.VSTS.Common.TestedBy-Reverse', url: 'https://ado/_apis/wit/workItems/100' }],
        });
      mockWitApi.updateWorkItem.mockResolvedValue({ id: 700 });
      const service = new AzureDevOpsService('MatterWorx');

      await service.updateTestCaseWorkItem({ id: 700, title: 'New', stepsHtml: '<steps/>', testedById: 100 });
      await service.updateTestCaseWorkItem({ id: 700, title: 'New', stepsHtml: '<steps/>', testedById: 100 });

      const [, firstPatch] = mockWitApi.updateWorkItem.mock.calls[0];
      const [, secondPatch] = mockWitApi.updateWorkItem.mock.calls[1];
      expect(firstPatch).toEqual(expect.arrayContaining([
        { op: 'add', path: '/fields/System.Title', value: 'New' },
        expect.objectContaining({ path: '/relations/-' }),
      ]));
      expect(secondPatch).toHaveLength(2);
    });

    it('returns Tested By cases per work item with parsed steps', async () => {
      mockWitApi.getWorkItems
        .mockResolvedValueOnce([
          {
            id: 100,
            relations: [
              { rel: 'Microsoft.VSTS.Common.TestedBy-Forward', url: 'https://ado/_apis/wit/workItems/501' },
              { rel: 'System.LinkTypes.Hierarchy-Forward', url: 'https://ado/_apis/wit/workItems/600' },
            ],
          },
          { id: 101, relations: [] },
        ])
        .mockResolvedValueOnce([
          {
            id: 501,
            fields: {
              'System.Title': 'Validate Approve Timesheet',
              'System.State': 'Ready',
              'System.WorkItemType': 'Test Case',
              'Microsoft.VSTS.TCM.Steps': '<steps id="0" last="1"><step id="2" type="ActionStep"><parameterizedString isformatted="true">&lt;DIV&gt;&lt;P&gt;Click Approve&amp;amp;Save&lt;/P&gt;&lt;/DIV&gt;</parameterizedString><parameterizedString isformatted="true">&lt;P&gt;Timesheet status displays Approved.&lt;/P&gt;</parameterizedString></step></steps>',
            },
          },
        ]);
      const service = new AzureDevOpsService('MatterWorx');

      const linked = await service.listLinkedTestCases([100, 101]);

      expect(linked.get(101)).toEqual([]);
      expect(linked.get(100)).toEqual([{
        id: 501,
        title: 'Validate Approve Timesheet',
        state: 'Ready',
        steps: [{ order: 1, action: 'Click Approve&Save', expected: 'Timesheet status displays Approved.' }],
        url: 'https://dev.azure.com/test-org/MatterWorx/_workitems/edit/501',
      }]);
    });

    it('indexes suite cases and stops at the cap', async () => {
      const getTestCaseList = jest.fn()
        .mockResolvedValueOnce(Object.assign(
          [{ workItem: { id: 1, name: 'First' } }],
          { continuationToken: 'next' },
        ))
        .mockResolvedValueOnce([{ workItem: { id: 2, name: 'Second' } }]);
      mockConnection.getTestPlanApi = jest.fn().mockResolvedValue({ getTestCaseList });
      const service = new AzureDevOpsService('MatterWorx');

      const index = await service.listSuiteCaseIndex([
        { id: 7, name: '15 Timesheets', suites: [{ id: 70, path: 'Approve' }] },
      ]);

      expect(index).toEqual({
        truncated: false,
        entries: [
          { id: 1, title: 'First', planName: '15 Timesheets', suitePath: 'Approve' },
          { id: 2, title: 'Second', planName: '15 Timesheets', suitePath: 'Approve' },
        ],
      });
      expect(getTestCaseList.mock.calls[1][6]).toBe('next');
    });
  });

  describe('creating Test Plans and suites', () => {
    it('creates a plan at the project top-level area with the iteration most plans use', async () => {
      const getTestPlans = jest.fn().mockResolvedValue([
        { id: 1, name: 'A', areaPath: 'MatterWorx\\The Bakery', iteration: 'MatterWorx' },
        { id: 2, name: 'B', areaPath: 'MatterWorx\\QA Automation', iteration: 'MatterWorx\\Sprint 4' },
        { id: 3, name: 'C', areaPath: 'MatterWorx\\The Bakery', iteration: 'MatterWorx' },
      ]);
      const createTestPlan = jest.fn().mockResolvedValue({ id: 50, rootSuite: { id: 500 } });
      mockConnection.getTestPlanApi = jest.fn().mockResolvedValue({ getTestPlans, createTestPlan });
      const service = new AzureDevOpsService('MatterWorx');

      await expect(service.createTestPlan('Delete User - Functional Testing'))
        .resolves.toEqual({ id: 50, rootSuiteId: 500 });
      expect(createTestPlan).toHaveBeenCalledWith(
        { name: 'Delete User - Functional Testing', areaPath: 'MatterWorx', iteration: 'MatterWorx' },
        'MatterWorx',
      );
    });

    it('creates a requirement suite for a PBI', async () => {
      const createTestSuite = jest.fn().mockResolvedValue({ id: 501 });
      mockConnection.getTestPlanApi = jest.fn().mockResolvedValue({ createTestSuite });
      const service = new AzureDevOpsService('MatterWorx');

      await expect(service.createTestSuite(50, 500, { name: '18452 : Delete user', requirementId: 18452 }))
        .resolves.toBe(501);
      expect(createTestSuite).toHaveBeenCalledWith({
        name: '18452 : Delete user',
        parentSuite: { id: 500, name: '' },
        suiteType: TestSuiteType.RequirementTestSuite,
        requirementId: 18452,
      }, 'MatterWorx', 50);
    });
  });

  describe('running Test Cases', () => {
    it('reads the steps with their ids and prefers the suite the case was published to', async () => {
      mockConnection.getWorkItemTrackingApi = jest.fn().mockResolvedValue({
        getWorkItems: jest.fn().mockResolvedValue([{
          id: 600,
          fields: {
            'System.Title': 'Clock in',
            'System.WorkItemType': 'Test Case',
            'Microsoft.VSTS.TCM.Steps': '<steps><step id="2"><parameterizedString>Open</parameterizedString><parameterizedString>Shows</parameterizedString></step></steps>',
          },
        }]),
      });
      mockConnection.getTestPlanApi = jest.fn().mockResolvedValue({
        getSuitesByTestCaseId: jest.fn().mockResolvedValue([
          { id: 140, name: 'Other', plan: { id: 14, name: '14 Old' } },
          { id: 151, name: 'Geofence', plan: { id: 15, name: '15 Timesheets' } },
        ]),
      });
      const service = new AzureDevOpsService('MatterWorx');

      await expect(service.getTestCaseRunTarget(600, { planId: 15, suiteId: 151 })).resolves.toEqual({
        adoTestCaseId: 600,
        adoTestCaseUrl: 'https://dev.azure.com/test-org/MatterWorx/_workitems/edit/600',
        title: 'Clock in',
        planId: 15,
        planName: '15 Timesheets',
        suiteId: 151,
        suiteName: 'Geofence',
        steps: [{ stepId: 2, order: 1, action: 'Open', expected: 'Shows' }],
      });
    });

    it('records the case and step outcomes, copies attachments, links Bugs, and completes the run', async () => {
      const getPointsList = jest.fn().mockResolvedValue([{ id: 31 }]);
      const createTestRun = jest.fn().mockResolvedValue({ id: 900 });
      const getTestResults = jest.fn().mockResolvedValue([{ id: 100000 }]);
      const updateTestResults = jest.fn().mockResolvedValue([]);
      const createTestResultAttachment = jest.fn().mockResolvedValue({});
      const createTestIterationResultAttachment = jest.fn().mockResolvedValue({});
      const updateTestRun = jest.fn().mockResolvedValue({});
      const updateWorkItem = jest.fn().mockResolvedValue({ id: 777 });
      mockConnection.getTestPlanApi = jest.fn().mockResolvedValue({ getPointsList });
      mockConnection.getTestApi = jest.fn().mockResolvedValue({
        createTestRun,
        getTestResults,
        updateTestResults,
        createTestResultAttachment,
        createTestIterationResultAttachment,
        updateTestRun,
      });
      mockConnection.getWorkItemTrackingApi = jest.fn().mockResolvedValue({ updateWorkItem });
      const service = new AzureDevOpsService('MatterWorx');
      const content = Buffer.from('png');

      const result = await service.publishManualTestResult({
        planId: 15,
        suiteId: 151,
        testCaseId: 600,
        title: 'Clock in',
        outcome: 'Failed',
        comment: 'Blocked at clock-in',
        steps: [{ stepId: 2, outcome: 'Passed', comment: '' }, { stepId: 11, outcome: 'Failed', comment: 'Spinner' }],
        attachments: [{ fileName: 'case.png', content }, { fileName: 'step.png', content, stepId: 11 }],
        bugIds: [777],
      });

      expect(getPointsList).toHaveBeenCalledWith('MatterWorx', 15, 151, undefined, '600');
      expect(createTestRun).toHaveBeenCalledWith(expect.objectContaining({
        plan: { id: '15' },
        pointIds: [31],
        automated: false,
      }), 'MatterWorx');
      const [[[update]]] = updateTestResults.mock.calls;
      expect(update).toEqual(expect.objectContaining({
        id: 100000,
        outcome: 'Failed',
        state: 'Completed',
        comment: 'Blocked at clock-in',
        associatedBugs: [{ id: '777' }],
      }));
      expect(update.iterationDetails[0].actionResults).toEqual([
        expect.objectContaining({ actionPath: '00000002', stepIdentifier: '2', outcome: 'Passed' }),
        expect.objectContaining({ actionPath: '0000000b', stepIdentifier: '11', outcome: 'Failed', errorMessage: 'Spinner' }),
      ]);
      expect(createTestResultAttachment).toHaveBeenCalledWith(
        expect.objectContaining({ fileName: 'case.png', stream: Buffer.from('png').toString('base64') }),
        'MatterWorx', 900, 100000,
      );
      expect(createTestIterationResultAttachment).toHaveBeenCalledWith(
        expect.objectContaining({ fileName: 'step.png' }), 'MatterWorx', 900, 100000, 1, '0000000b',
      );
      expect(updateTestRun).toHaveBeenCalledWith({ state: 'Completed' }, 'MatterWorx', 900);
      expect(updateWorkItem).toHaveBeenCalledWith({}, [expect.objectContaining({
        value: expect.objectContaining({ rel: 'ArtifactLink', url: 'vstfs:///TestManagement/TcmResult/900.100000' }),
      })], 777, 'MatterWorx');
      expect(result).toEqual(expect.objectContaining({ runId: 900, resultId: 100000 }));
    });

    it('creates a Bug as a child of the PBI, tested by the case, in the PBI iteration', async () => {
      const createWorkItem = jest.fn().mockResolvedValue({ id: 777 });
      mockConnection.getWorkItemTrackingApi = jest.fn().mockResolvedValue({
        getWorkItem: jest.fn().mockResolvedValue({ fields: { 'System.IterationPath': 'MatterWorx\\Sprint 9' } }),
        createWorkItem,
      });
      const service = new AzureDevOpsService('MatterWorx');

      await service.createBugWorkItem({
        title: 'Failed: Clock in',
        reproStepsHtml: '<p>Broken</p>',
        parentId: 18452,
        testCaseId: 600,
        areaPath: 'MatterWorx',
        attachments: [{ url: 'https://ado.example/att', fileName: 'screen.png' }],
      });

      const [[, patch, project, type]] = createWorkItem.mock.calls;
      expect([project, type]).toEqual(['MatterWorx', 'Bug']);
      expect(patch).toEqual(expect.arrayContaining([
        { op: 'add', path: '/fields/System.AreaPath', value: 'MatterWorx' },
        { op: 'add', path: '/fields/System.IterationPath', value: 'MatterWorx\\Sprint 9' },
        { op: 'add', path: '/fields/Microsoft.VSTS.TCM.ReproSteps', value: '<p>Broken</p>' },
        expect.objectContaining({ value: { rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/test-org/_apis/wit/workItems/18452' } }),
        expect.objectContaining({ value: { rel: 'Microsoft.VSTS.Common.TestedBy-Forward', url: 'https://dev.azure.com/test-org/_apis/wit/workItems/600' } }),
        expect.objectContaining({ value: { rel: 'AttachedFile', url: 'https://ado.example/att', attributes: { name: 'screen.png' } } }),
      ]));
    });

    it('leaves out the Tested By link for a case not in Azure DevOps yet, and adds it later', async () => {
      const createWorkItem = jest.fn().mockResolvedValue({ id: 777 });
      const updateWorkItem = jest.fn().mockResolvedValue({ id: 777 });
      mockConnection.getWorkItemTrackingApi = jest.fn().mockResolvedValue({
        getWorkItem: jest.fn().mockResolvedValue({ fields: {} }),
        createWorkItem,
        updateWorkItem,
      });
      const service = new AzureDevOpsService('MatterWorx');

      await service.createBugWorkItem({
        title: 'Failed: Clock in',
        reproStepsHtml: '<p>Broken</p>',
        parentId: 18452,
        areaPath: 'MatterWorx',
        attachments: [],
      });
      await service.linkBugToTestCase(777, 600);

      const [[, patch]] = createWorkItem.mock.calls;
      expect(JSON.stringify(patch)).not.toContain('TestedBy');
      expect(updateWorkItem).toHaveBeenCalledWith({}, [{
        op: 'add',
        path: '/relations/-',
        value: { rel: 'Microsoft.VSTS.Common.TestedBy-Forward', url: 'https://dev.azure.com/test-org/_apis/wit/workItems/600' },
      }], 777, 'MatterWorx');
    });
  });
});

describe('parseTestCaseStepsXml', () => {
  it('skips shared-step references and empty actions', () => {
    expect(parseTestCaseStepsXml(
      '<steps><compref id="3" ref="900" /><step id="4"><parameterizedString>Open app</parameterizedString><parameterizedString></parameterizedString></step><step id="5"><parameterizedString></parameterizedString></step></steps>',
    )).toEqual([{ order: 1, action: 'Open app', expected: '' }]);
    expect(parseTestCaseStepsXml(undefined)).toEqual([]);
  });

  it('reads back multi-line steps the way Apex writes them', () => {
    expect(parseTestCaseStepsXml(
      '<steps id="0" last="1"><step id="1" type="ActionStep">'
      + '<parameterizedString isformatted="true">Go to Test Environment:&lt;br/&gt;- For QA, use https://qa.example.com</parameterizedString>'
      + '<parameterizedString isformatted="true">Login &amp;amp; &amp;lt;Home&amp;gt; display.</parameterizedString>'
      + '</step></steps>',
    )).toEqual([{
      order: 1,
      action: 'Go to Test Environment:\n- For QA, use https://qa.example.com',
      expected: 'Login & <Home> display.',
    }]);
  });
});

describe('placeableSuitePaths', () => {
  it('builds paths below the plan root for static and requirement suites', () => {
    const suites = [
      { id: 1, name: '15 Timesheets', suiteType: TestSuiteType.StaticTestSuite },
      { id: 2, name: 'Geofence', suiteType: TestSuiteType.StaticTestSuite, parentSuite: { id: 1, name: '15 Timesheets' } },
      { id: 3, name: 'Inside Distance', suiteType: TestSuiteType.StaticTestSuite, parentSuite: { id: 2, name: 'Geofence' } },
      { id: 4, name: '40249 : Delete User', suiteType: TestSuiteType.RequirementTestSuite, requirementId: 40249, parentSuite: { id: 1, name: '15 Timesheets' } },
      { id: 5, name: 'Orphan', suiteType: TestSuiteType.StaticTestSuite, parentSuite: { id: 99, name: 'Missing' } },
      { id: 6, name: 'By query', suiteType: TestSuiteType.DynamicTestSuite, parentSuite: { id: 1, name: '15 Timesheets' } },
    ] as TestSuite[];

    expect(placeableSuitePaths(suites)).toEqual([
      { id: 1, path: '' },
      { id: 4, path: '40249 : Delete User', requirementId: 40249 },
      { id: 2, path: 'Geofence' },
      { id: 3, path: 'Geofence > Inside Distance' },
    ]);
  });
});
