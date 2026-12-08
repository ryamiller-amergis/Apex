jest.mock('../db/drizzle', () => ({
  db: {
    select: jest.fn(),
    insert: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
}));

import {
  createHomePersonalEventSchema,
  updateHomePersonalEventSchema,
} from '../../shared/types/homePersonalEvent';
import {
  createHomePersonalEvent,
  deleteHomePersonalEvent,
  listHomePersonalEvents,
  updateHomePersonalEvent,
} from '../services/homePersonalEventService';

const { db: mockDb } = jest.requireMock('../db/drizzle') as { db: Record<string, jest.Mock> };

const sampleRow = {
  id: 'evt-1',
  userId: 'user-1',
  project: 'proj-alpha',
  title: 'Standup prep',
  description: null,
  startsAt: '2026-12-01T10:00:00.000Z',
  endsAt: '2026-12-01T11:00:00.000Z',
  createdAt: '2026-11-30T00:00:00.000Z',
  updatedAt: '2026-11-30T00:00:00.000Z',
};

describe('homePersonalEvent zod schemas', () => {
  it('rejects an empty title and inverted dates on create', () => {
    expect(() =>
      createHomePersonalEventSchema.parse({
        project: 'proj-alpha',
        title: '   ',
        startsAt: '2026-12-02T10:00:00.000Z',
        endsAt: '2026-12-02T09:00:00.000Z',
      }),
    ).toThrow();
  });

  it('accepts a valid create payload', () => {
    const parsed = createHomePersonalEventSchema.parse({
      project: 'proj-alpha',
      title: 'Demo',
      startsAt: '2026-12-02T10:00:00.000Z',
      endsAt: '2026-12-02T11:00:00.000Z',
    });
    expect(parsed.title).toBe('Demo');
  });

  it('rejects PATCH ranges where endsAt precedes startsAt', () => {
    expect(() =>
      updateHomePersonalEventSchema.parse({
        project: 'proj-alpha',
        startsAt: '2026-12-02T12:00:00.000Z',
        endsAt: '2026-12-02T11:00:00.000Z',
      }),
    ).toThrow();
  });
});

describe('homePersonalEventService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('lists only rows for the requested user and project in range', async () => {
    const orderBy = jest.fn().mockResolvedValue([sampleRow]);
    const where = jest.fn().mockReturnValue({ orderBy });
    const from = jest.fn().mockReturnValue({ where });
    mockDb.select.mockReturnValue({ from });

    const events = await listHomePersonalEvents('user-1', 'proj-alpha', {
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59.999Z',
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: 'evt-1', title: 'Standup prep', project: 'proj-alpha' });
    expect(where).toHaveBeenCalledTimes(1);
  });

  it('creates an event with trimmed title', async () => {
    const returning = jest.fn().mockResolvedValue([{ ...sampleRow, title: 'Trimmed' }]);
    const values = jest.fn().mockReturnValue({ returning });
    mockDb.insert.mockReturnValue({ values });

    const created = await createHomePersonalEvent('user-1', {
      project: 'proj-alpha',
      title: '  Trimmed  ',
      startsAt: sampleRow.startsAt,
      endsAt: sampleRow.endsAt,
    });

    expect(created.title).toBe('Trimmed');
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', project: 'proj-alpha', title: 'Trimmed' }),
    );
  });

  it('returns null when updating another users event id', async () => {
    const limit = jest.fn().mockResolvedValue([]);
    const whereSelect = jest.fn().mockReturnValue({ limit });
    const fromSelect = jest.fn().mockReturnValue({ where: whereSelect });
    mockDb.select.mockReturnValue({ from: fromSelect });

    const result = await updateHomePersonalEvent('user-2', 'evt-1', 'proj-alpha', {
      project: 'proj-alpha',
      title: 'Hijack',
    });

    expect(result).toBeNull();
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it('deletes only owned rows', async () => {
    const returning = jest.fn().mockResolvedValue([]);
    const where = jest.fn().mockReturnValue({ returning });
    mockDb.delete.mockReturnValue({ where });

    const removed = await deleteHomePersonalEvent('user-2', 'evt-1', 'proj-alpha');
    expect(removed).toBe(false);
  });
});