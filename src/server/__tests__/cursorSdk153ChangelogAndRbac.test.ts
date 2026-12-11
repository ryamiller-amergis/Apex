import fs from 'fs';
import path from 'path';
import express from 'express';
import request from 'supertest';
import aiCostRouter from '../routes/aiCost';
import { getUserPermissions } from '../services/rbacService';
import { getEvents, getSummary, getTimeseries } from '../services/aiCostAnalyticsService';
import { readValidChangelogEntries, resetChangelogCache } from '../services/changelogService';

jest.mock('../services/rbacService', () => ({
  getUserPermissions: jest.fn(),
}));
jest.mock('../services/groupService', () => ({
  getUserGroupNames: jest.fn(),
}));
jest.mock('../services/userProjectAssignmentService', () => ({
  getAssignmentsForUser: jest.fn(),
}));
jest.mock('../utils/superAdmin', () => ({
  isSuperAdminRequest: jest.fn().mockReturnValue(false),
}));
jest.mock('../services/aiCostAnalyticsService', () => ({
  getSummary: jest.fn(),
  getTimeseries: jest.fn(),
  getEvents: jest.fn(),
}));
jest.mock('../services/aiCostForecastService', () => ({
  getForecast: jest.fn(),
}));
jest.mock('../services/aiCostDailyBriefService', () => ({
  getLatestDailyBrief: jest.fn(),
  generateDailyBrief: jest.fn(),
}));
jest.mock('../db/drizzle', () => ({
  db: {},
}));

const mockGetUserPermissions = getUserPermissions as jest.MockedFunction<
  typeof getUserPermissions
>;
const mockGetSummary = getSummary as jest.MockedFunction<typeof getSummary>;
const mockGetTimeseries = getTimeseries as jest.MockedFunction<typeof getTimeseries>;
const mockGetEvents = getEvents as jest.MockedFunction<typeof getEvents>;

function buildAiCostApp(oid: string) {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { profile: { oid } };
    next();
  });
  app.use('/api/ai-cost', aiCostRouter);
  return app;
}

describe('FEAT-003 PBI-011 — AI Cost Analytics RBAC and release notes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetChangelogCache();
  });

  describe('VT-18 (PBI-011 AC-3): AI Cost Analytics permission enforcement', () => {
    it('returns 403 when user lacks analytics:ai-cost:view on AI Cost Analytics routes', async () => {
      mockGetUserPermissions.mockResolvedValue(new Set(['home:view', 'chat:view']));
      const app = buildAiCostApp('user-without-ai-cost-permission');

      const [summaryRes, timeseriesRes, eventsRes] = await Promise.all([
        request(app).get('/api/ai-cost/summary?project=Apex'),
        request(app).get('/api/ai-cost/timeseries?project=Apex'),
        request(app).get('/api/ai-cost/events?project=Apex'),
      ]);

      for (const res of [summaryRes, timeseriesRes, eventsRes]) {
        expect(res.status).toBe(403);
        expect(res.body).toEqual({
          error: 'Forbidden',
          missing: ['analytics:ai-cost:view'],
        });
      }

      expect(mockGetSummary).not.toHaveBeenCalled();
      expect(mockGetTimeseries).not.toHaveBeenCalled();
      expect(mockGetEvents).not.toHaveBeenCalled();
    });
  });

  describe('VT-19 (PBI-011 AC-0): Release notes and What\'s New changelog entry', () => {
    it('1.44.1 changelog entry documents cancelled/failed run usage inclusion without account or spend figures', () => {
      const entries = readValidChangelogEntries();
      const topEntry = entries.find((entry) => entry.version === '1.44.1')!;

      expect(topEntry).toBeDefined();
      expect(topEntry.version).toBe('1.44.1');
      expect(topEntry.date).toBe('2026-12-02');
      expect(topEntry.title.trim().length).toBeGreaterThan(0);

      const usageChange = topEntry.changes.find(
        (change) =>
          change.type === 'improvement' &&
          /usage totals/i.test(change.description) &&
          /cancelled/i.test(change.description) &&
          /failed/i.test(change.description),
      );

      expect(usageChange).toBeDefined();
      const description = usageChange!.description;

      expect(description).toMatch(/model calls/i);
      expect(description).toMatch(/cancelled/i);
      expect(description).toMatch(/failed/i);
      expect(description).toMatch(/may rise slightly/i);

      // NFR security: no spend figures, percentages, or account numbers
      for (const change of topEntry.changes) {
        expect(change.description).not.toMatch(/[$€£¥]/);
        expect(change.description).not.toMatch(/\b\d+(?:\.\d+)?\s*(?:%|percent|usd|dollars?)\b/i);
        expect(change.description).not.toMatch(/\baccount(?:\s*(?:id|number|#))?\s*[:#]?\s*[a-z0-9_-]*\d/i);
        expect(change.description).not.toMatch(/\b\d{4,}\b/);
        // NFR accessibility: plain text readable by screen readers (no HTML or markdown formatting)
        expect(change.description).not.toMatch(/<\/?[a-z][^>]*>/i);
        expect(change.description).not.toMatch(/[*_`~#[\]]/);
      }
    });

    it('includes the matching changelog-sync SQL migration for 1.44.1', () => {
      const migrationPath = path.resolve(
        process.cwd(),
        'migrations',
        '20261202155300_sync-changelog-version-1.44.1.sql',
      );
      expect(fs.existsSync(migrationPath)).toBe(true);

      const sql = fs.readFileSync(migrationPath, 'utf8');
      expect(sql).toContain("'current_changelog_version'");
      expect(sql).toContain("'1.44.1'");
      expect(sql).toContain("'1.44.0'");
    });
  });
});
