/**
 * FEAT-003 / S5 (TBI-013) — Offline smoke tests for legacy & non-chat direct
 * `@cursor/sdk` importers on `@cursor/sdk@1.5.3`.
 *
 * Covers the direct SDK runtime/type surface required by all 8 direct importers
 * and fills the unit-test gap for `apexWorkItemService.generateDraftsFromFeatureRequest`
 * (whose route suite mocks the service) and the live `Agent.create` branch of
 * `releaseChangelogService.generateReleaseChangelog` (which short-circuits when
 * `NODE_ENV === 'test'`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { Agent, Cursor, CursorAgentError, type SDKAgent, type ToolName } from '@cursor/sdk';

const mockFindFeatureRequest = jest.fn();

jest.mock('../db/drizzle', () => ({
  db: {
    query: {
      featureRequests: {
        findFirst: (...args: unknown[]) => mockFindFeatureRequest(...args),
      },
    },
  },
}));

jest.mock('../services/notificationService', () => ({
  createNotification: jest.fn(),
}));

jest.mock('../services/apexWorkItemRankingService', () => ({
  generateApexWorkItemRankings: jest.fn(),
}));

jest.mock('../services/apexWorkBoardBus', () => ({
  emitBoardChange: jest.fn(),
  subscribe: jest.fn(() => () => undefined),
}));

jest.mock('../services/projectAssigneeService', () => ({
  APEX_OWNER: 'Apex',
  assertEligibleHumanAssignee: jest.fn(),
  listProjectAssignees: jest.fn().mockResolvedValue([]),
}));

jest.mock('../services/projectSettingsService', () => ({
  getSkillConfig: jest.fn(),
  getSkillConfigById: jest.fn(),
  listSkillConfigsForProject: jest.fn(),
  resolveSkillConfig: jest.fn().mockResolvedValue({ defaultModel: 'composer-2.5' }),
}));

jest.mock('../services/appSettingsService', () => ({
  getDefaultModel: jest.fn().mockResolvedValue('composer-2.5'),
}));

jest.mock('../services/modelsService', () => ({
  fetchAvailableModels: jest.fn().mockResolvedValue([]),
  resolveCursorModelChoice: jest.fn(async (modelId: string, effort?: string) => ({
    model: modelId,
    effort,
    modelParams: undefined,
  })),
  buildCursorModelSelection: jest.fn((model: string) => ({ id: model })),
  isCursorModelBlockedMessage: jest.fn().mockReturnValue(false),
  requestModelAvailabilityProbe: jest.fn(),
}));

jest.mock('../services/releasePlatformService', () => {
  const actual = jest.requireActual('../services/releasePlatformService');
  return {
    ...actual,
    getProjectReleasePlatformsState: jest.fn().mockResolvedValue({
      project: 'Apex',
      platforms: [],
      epicPlatformIds: {},
      workItemPlatformIds: {},
    }),
  };
});

jest.mock('../services/bedrockService', () => ({
  listAvailableBedrockModels: jest.fn().mockResolvedValue([]),
}));

import { generateDraftsFromFeatureRequest } from '../services/apexWorkItemService';
import { generateReleaseChangelog } from '../services/releaseChangelogService';
import type { AzureDevOpsService } from '../services/azureDevOps';

const repoRoot = path.resolve(__dirname, '../../..');

describe('Cursor SDK 1.5.3 legacy & non-chat direct importer smoke (TBI-013)', () => {
  const originalApiKey = process.env.CURSOR_API_KEY;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalAwsAccessKey = process.env.AWS_ACCESS_KEY_ID;
  const originalAwsSecretKey = process.env.AWS_SECRET_ACCESS_KEY;

  beforeEach(() => {
    jest.restoreAllMocks();
    mockFindFeatureRequest.mockReset();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalApiKey === undefined) delete process.env.CURSOR_API_KEY;
    else process.env.CURSOR_API_KEY = originalApiKey;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalAwsAccessKey === undefined) delete process.env.AWS_ACCESS_KEY_ID;
    else process.env.AWS_ACCESS_KEY_ID = originalAwsAccessKey;
    if (originalAwsSecretKey === undefined) delete process.env.AWS_SECRET_ACCESS_KEY;
    else process.env.AWS_SECRET_ACCESS_KEY = originalAwsSecretKey;
  });

  it('preserves the 1.5.3 runtime exports and deep declaration paths used by the 8 direct importers', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'node_modules/@cursor/sdk/package.json'), 'utf8'),
    ) as { version: string };
    expect(pkg.version).toBe('1.5.3');

    // Runtime exports used across chatAgentService, askApexService, modelsService,
    // cursorCloudAgentClient, releaseChangelogService, apexWorkItemService,
    // walkthroughAiDraftService, and groundingImpactEvaluatorService.
    expect(typeof Agent).toBe('function');
    expect(typeof Agent.create).toBe('function');
    expect(typeof Agent.resume).toBe('function');
    expect(typeof Cursor).toBe('function');
    expect(typeof CursorAgentError).toBe('function');

    // Deep type-only paths imported by chatAgentService.ts and askApexService.ts.
    expect(
      fs.existsSync(path.join(repoRoot, 'node_modules/@cursor/sdk/dist/cjs/agent.d.ts')),
    ).toBe(true);
    expect(
      fs.existsSync(path.join(repoRoot, 'node_modules/@cursor/sdk/dist/cjs/options.d.ts')),
    ).toBe(true);

    // Compile-time verification of representative 1.5.3 ToolName literals.
    const verifiedTools: ToolName[] = [
      'shell',
      'read',
      'edit',
      'grep',
      'glob',
      'ls',
      'task',
      'mcp',
      'webSearch',
      'delete',
      'readLints',
      'webFetch',
      'semSearch',
      'updateTodos',
      'readTodos',
      'askQuestion',
      'await',
      'generateImage',
      'applyAgentDiff',
    ];
    expect(verifiedTools).toHaveLength(19);
  });

  it('apexWorkItemService.generateDraftsFromFeatureRequest creates an agent via 1.5.3 Agent.create, parses drafts, and disposes', async () => {
    process.env.CURSOR_API_KEY = 'smoke-test-key';
    mockFindFeatureRequest.mockResolvedValueOnce({
      id: 'fr-153',
      title: 'Export sprint metrics to CSV',
      request: 'Allow product owners to export sprint metrics',
      advantage: 'Stakeholders can analyze velocity offline',
      type: 'enhancement',
      priority: 'medium',
      notes: 'Include velocity and completion counts',
    });

    const dispose = jest.fn().mockResolvedValue(undefined);
    const wait = jest.fn().mockResolvedValue({
      id: 'run-153',
      status: 'finished',
      result: JSON.stringify([
        {
          title: 'Add CSV export button on sprint report',
          outcome: 'As a PO\nI want to export sprint metrics\nSo that I can share velocity offline',
          type: 'PBI',
          acceptanceCriteria: ['Given a sprint report, when Export CSV is clicked, then a CSV downloads'],
        },
      ]),
    });
    const send = jest.fn().mockResolvedValue({ wait });
    const createSpy = jest.spyOn(Agent, 'create').mockResolvedValueOnce({
      agentId: 'agent-work-item-153',
      send,
      [Symbol.asyncDispose]: dispose,
    } as unknown as SDKAgent);

    const drafts = await generateDraftsFromFeatureRequest({
      project: 'Apex',
      featureRequestId: 'fr-153',
      ownerId: 'user-smoke-153',
      grain: 'single',
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: 'smoke-test-key',
        model: { id: 'claude-sonnet-4-5' },
        local: expect.objectContaining({
          cwd: expect.any(String),
          settingSources: [],
        }),
        mcpServers: {},
        tools: [],
      }),
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      title: 'Add CSV export button on sprint report',
      type: 'PBI',
      acceptanceCriteria: [
        {
          text: 'Given a sprint report, when Export CSV is clicked, then a CSV downloads',
          done: false,
        },
      ],
    });
  });

  it('apexWorkItemService.generateDraftsFromFeatureRequest returns local fallback draft when CURSOR_API_KEY is unset', async () => {
    delete process.env.CURSOR_API_KEY;
    mockFindFeatureRequest.mockResolvedValueOnce({
      id: 'fr-153-fallback',
      title: 'Fallback draft smoke',
      request: 'Provide fallback when SDK key is absent',
      advantage: 'Draft creation never blocks users',
      type: 'enhancement',
      priority: 'low',
      notes: null,
    });

    const createSpy = jest.spyOn(Agent, 'create');

    const drafts = await generateDraftsFromFeatureRequest({
      project: 'Apex',
      featureRequestId: 'fr-153-fallback',
      ownerId: 'user-smoke-153',
      grain: 'single',
    });

    expect(createSpy).not.toHaveBeenCalled();
    expect(drafts).toHaveLength(1);
    expect(drafts[0].title).toBe('Fallback draft smoke');
    expect(drafts[0].type).toBe('PBI');
  });

  it('releaseChangelogService.generateReleaseChangelog invokes 1.5.3 Agent.create and streams changelog markdown', async () => {
    process.env.NODE_ENV = 'development';
    process.env.CURSOR_API_KEY = 'smoke-test-key';
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;

    const dispose = jest.fn().mockResolvedValue(undefined);
    const stream = async function* () {
      yield {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'text',
              text: '# Release 2.5 Executive Summary\n\n- Shipped upgraded Cursor SDK 1.5.3 runtime.\n',
            },
          ],
        },
      };
    };
    const send = jest.fn().mockResolvedValue({
      supports: jest.fn().mockReturnValue(true),
      stream,
      wait: jest.fn().mockResolvedValue({ status: 'finished', result: '' }),
    });
    const createSpy = jest.spyOn(Agent, 'create').mockResolvedValue({
      agentId: 'agent-changelog-153',
      send,
      [Symbol.asyncDispose]: dispose,
    } as unknown as SDKAgent);

    const mockAdoService = {
      getReleaseEpicChangelogContext: jest.fn().mockResolvedValue({
        epic: {
          id: 9153,
          version: 'Apex 2.5.0',
          status: 'Active',
          targetDate: '2026-12-15',
          description: 'SDK 1.5.3 release',
          tags: 'ReleaseVersion',
        },
        items: [
          {
            id: 9154,
            title: 'Upgrade Cursor SDK to 1.5.3',
            workItemType: 'Product Backlog Item',
            state: 'Done',
            tags: 'Platform',
            description: 'Keep all legacy callers green',
            ancestorIds: [],
            ancestorTags: '',
            children: [],
          },
        ],
      }),
    } as unknown as AzureDevOpsService;

    const response = await generateReleaseChangelog({
      epicId: 9153,
      project: 'Apex',
      forceRefresh: true,
      adoService: mockAdoService,
    });

    expect(createSpy).toHaveBeenCalled();
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: 'smoke-test-key',
        local: expect.objectContaining({
          cwd: expect.any(String),
          settingSources: [],
        }),
        mcpServers: {},
        tools: [],
      }),
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(response.source).toBe('ai');
    expect(response.markdown).toContain('Release 2.5 Executive Summary');
  });
});
