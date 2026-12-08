/**
 * Unit tests for homeStandupCalendarService.
 */

jest.mock('../db/drizzle', () => {
  const results: unknown[] = [];
  function chain() {
    const builder: Record<string, unknown> = {};
    const self = () => builder;
    Object.assign(builder, {
      from: self,
      where: self,
      orderBy: self,
      limit: self,
      values: self,
      set: self,
      returning: jest
        .fn()
        .mockImplementation(() => Promise.resolve(results.shift() ?? [])),
      then: (
        resolve: (v: unknown) => unknown,
        reject: (e: unknown) => unknown
      ) => Promise.resolve(results.shift() ?? []).then(resolve, reject),
    });
    return builder;
  }
  return {
    db: {
      select: () => chain(),
      insert: () => chain(),
      update: () => chain(),
      delete: () => chain(),
    },
    __pushResult: (rows: unknown[]) => {
      results.push(rows);
    },
  };
});

import {
  createEvent,
  deleteEvent,
  getEventForUser,
  HomeStandupCalendarError,
  listEvents,
  normalizeTitle,
  updateEvent,
} from '../services/homeStandupCalendarService';

const drizzleMock = jest.requireMock('../db/drizzle') as {
  __pushResult: (rows: unknown[]) => void;
};

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'evt-1',
  ownerUserId: 'user-a',
  title: 'Demo',
  eventDate: '2026-12-08',
  eventTime: null,
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
  ...overrides,
});

describe('homeStandupCalendarService', () => {
  describe('normalizeTitle', () => {
    it('trims whitespace', () => {
      expect(normalizeTitle('  ok  ')).toBe('ok');
    });

    it('rejects empty title', () => {
      expect(() => normalizeTitle('   ')).toThrow(HomeStandupCalendarError);
    });

    it('rejects oversized title', () => {
      expect(() => normalizeTitle('a'.repeat(501))).toThrow(
        HomeStandupCalendarError
      );
    });
  });

  describe('listEvents', () => {
    it('returns mapped events for the owner query', async () => {
      drizzleMock.__pushResult([
        row({ id: 'a' }),
        row({ id: 'b', ownerUserId: 'user-a' }),
      ]);
      const events = await listEvents('user-a');
      expect(events).toHaveLength(2);
      expect(events[0].id).toBe('a');
    });
  });

  describe('createEvent', () => {
    it('creates with trimmed title and null time when omitted', async () => {
      drizzleMock.__pushResult([row({ title: 'ok', eventTime: null })]);
      const created = await createEvent('user-a', {
        title: '  ok  ',
        eventDate: '2026-12-08',
      });
      expect(created.title).toBe('ok');
      expect(created.eventTime).toBeNull();
    });

    it('rejects invalid date', async () => {
      await expect(
        createEvent('user-a', { title: 'x', eventDate: '2026-13-40' })
      ).rejects.toThrow(HomeStandupCalendarError);
    });
  });

  describe('getEventForUser', () => {
    it('returns null when the row belongs to another user', async () => {
      drizzleMock.__pushResult([]);
      const found = await getEventForUser('evt-1', 'user-a');
      expect(found).toBeNull();
    });

    it('returns the event when owned', async () => {
      drizzleMock.__pushResult([row()]);
      const found = await getEventForUser('evt-1', 'user-a');
      expect(found?.title).toBe('Demo');
    });
  });

  describe('updateEvent', () => {
    it('throws NOT_FOUND when the id is not owned', async () => {
      drizzleMock.__pushResult([]);
      await expect(
        updateEvent('user-a', 'missing', { title: 'nope' })
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  describe('deleteEvent', () => {
    it('throws NOT_FOUND when delete affects zero rows', async () => {
      drizzleMock.__pushResult([]);
      await expect(deleteEvent('user-a', 'missing')).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });
  });
});
