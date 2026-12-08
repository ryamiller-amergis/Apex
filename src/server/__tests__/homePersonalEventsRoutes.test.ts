import request from 'supertest';
import express from 'express';
import homePersonalEventsRouter from '../routes/homePersonalEvents';

jest.mock('../services/homePersonalEventService', () => ({
  listHomePersonalEvents: jest.fn(),
  createHomePersonalEvent: jest.fn(),
  updateHomePersonalEvent: jest.fn(),
  deleteHomePersonalEvent: jest.fn(),
  HomePersonalEventValidationError: class HomePersonalEventValidationError extends Error {},
}));

jest.mock('../services/rbacService', () => ({
  getUserPermissions: jest.fn(),
}));

jest.mock('../services/userProjectAssignmentService', () => ({
  getAssignmentsForUser: jest.fn(),
}));

jest.mock('../services/groupService', () => ({
  getUserGroupNames: jest.fn().mockResolvedValue([]),
}));

const {
  listHomePersonalEvents: mockList,
  createHomePersonalEvent: mockCreate,
  updateHomePersonalEvent: mockUpdate,
  deleteHomePersonalEvent: mockDelete,
} = jest.requireMock('../services/homePersonalEventService') as {
  listHomePersonalEvents: jest.Mock;
  createHomePersonalEvent: jest.Mock;
  updateHomePersonalEvent: jest.Mock;
  deleteHomePersonalEvent: jest.Mock;
};

const { getUserPermissions: mockGetUserPermissions } = jest.requireMock(
  '../services/rbacService',
) as { getUserPermissions: jest.Mock };

const { getAssignmentsForUser: mockGetAssignmentsForUser } = jest.requireMock(
  '../services/userProjectAssignmentService',
) as { getAssignmentsForUser: jest.Mock };

function buildApp(oid = 'user-1') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: unknown }).user = {
      profile: { oid, upn: 'dev@example.com' },
    };
    next();
  });
  app.use('/api/home-personal-events', homePersonalEventsRouter);
  return app;
}

const eventDto = {
  id: 'evt-1',
  project: 'proj-alpha',
  title: 'Private',
  description: null,
  startsAt: '2026-12-01T10:00:00.000Z',
  endsAt: '2026-12-01T11:00:00.000Z',
  createdAt: '2026-11-30T00:00:00.000Z',
  updatedAt: '2026-11-30T00:00:00.000Z',
};

describe('home personal events routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetUserPermissions.mockResolvedValue(new Set(['home:view']));
    mockGetAssignmentsForUser.mockResolvedValue(['proj-alpha']);
    mockList.mockResolvedValue([eventDto]);
    mockCreate.mockResolvedValue(eventDto);
    mockUpdate.mockResolvedValue(eventDto);
    mockDelete.mockResolvedValue(true);
  });

  it('lists events for the authenticated user and project', async () => {
    const res = await request(buildApp())
      .get('/api/home-personal-events?project=proj-alpha&from=2026-12-01T00:00:00.000Z&to=2026-12-31T23:59:59.999Z');

    expect(res.status).toBe(200);
    expect(res.body.events).toEqual([eventDto]);
    expect(mockList).toHaveBeenCalledWith(
      'user-1',
      'proj-alpha',
      expect.objectContaining({ from: expect.any(String), to: expect.any(String) }),
    );
  });

  it('returns an empty list for a second user without calling into user-1 rows', async () => {
    mockList.mockResolvedValueOnce([]);

    const res = await request(buildApp('user-2'))
      .get('/api/home-personal-events?project=proj-alpha');

    expect(res.status).toBe(200);
    expect(res.body.events).toEqual([]);
    expect(mockList).toHaveBeenCalledWith('user-2', 'proj-alpha', expect.any(Object));
  });

  it('returns 403 without home:view', async () => {
    mockGetUserPermissions.mockResolvedValue(new Set(['calendar:view']));

    const res = await request(buildApp()).get('/api/home-personal-events?project=proj-alpha');

    expect(res.status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
  });

  it('returns 403 when the caller is not assigned to the project', async () => {
    mockGetAssignmentsForUser.mockResolvedValue(['proj-beta']);

    const res = await request(buildApp()).get('/api/home-personal-events?project=proj-alpha');

    expect(res.status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
  });

  it('creates an event using the server user id', async () => {
    const res = await request(buildApp())
      .post('/api/home-personal-events?project=proj-alpha')
      .send({
        project: 'proj-alpha',
        title: 'New event',
        startsAt: '2026-12-05T09:00:00.000Z',
        endsAt: '2026-12-05T10:00:00.000Z',
      });

    expect(res.status).toBe(201);
    expect(mockCreate).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ title: 'New event', project: 'proj-alpha' }),
    );
  });

  it('returns 404 when user-2 patches user-1 event', async () => {
    mockUpdate.mockResolvedValueOnce(null);

    const res = await request(buildApp('user-2'))
      .patch('/api/home-personal-events/evt-1?project=proj-alpha')
      .send({ title: 'Nope' });

    expect(res.status).toBe(404);
    expect(mockUpdate).toHaveBeenCalledWith(
      'user-2',
      'evt-1',
      'proj-alpha',
      expect.objectContaining({ project: 'proj-alpha', title: 'Nope' }),
    );
  });

  it('returns 404 when user-2 deletes user-1 event', async () => {
    mockDelete.mockResolvedValueOnce(false);

    const res = await request(buildApp('user-2'))
      .delete('/api/home-personal-events/evt-1?project=proj-alpha');

    expect(res.status).toBe(404);
    expect(mockDelete).toHaveBeenCalledWith('user-2', 'evt-1', 'proj-alpha');
  });
});