import express from 'express';
import request from 'supertest';
import homeStandupCalendarRouter from '../routes/homeStandupCalendar';

const getUserId = jest.fn();

jest.mock('../utils/requestUser', () => ({
  getUserId: (...args: unknown[]) => getUserId(...args),
}));

jest.mock('../services/homeStandupCalendarService', () => ({
  listEvents: jest.fn(),
  createEvent: jest.fn(),
  getEventForUser: jest.fn(),
  updateEvent: jest.fn(),
  deleteEvent: jest.fn(),
  HomeStandupCalendarError: class HomeStandupCalendarError extends Error {
    code: string;
    constructor(message: string, code = 'VALIDATION') {
      super(message);
      this.code = code;
    }
  },
}));

const service = jest.requireMock('../services/homeStandupCalendarService') as {
  listEvents: jest.Mock;
  createEvent: jest.Mock;
  getEventForUser: jest.Mock;
  updateEvent: jest.Mock;
  deleteEvent: jest.Mock;
};

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/home-standup-calendar', homeStandupCalendarRouter);
  return app;
}

describe('homeStandupCalendar routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getUserId.mockReturnValue('user-a');
  });

  it('GET / returns events for the authenticated user', async () => {
    service.listEvents.mockResolvedValue([{ id: '1', title: 'Topic' }]);
    const res = await request(buildApp()).get('/api/home-standup-calendar');
    expect(res.status).toBe(200);
    expect(service.listEvents).toHaveBeenCalledWith('user-a');
  });

  it('POST / creates an event', async () => {
    service.createEvent.mockResolvedValue({
      id: '1',
      title: 'Topic',
      eventDate: '2026-12-08',
    });
    const res = await request(buildApp())
      .post('/api/home-standup-calendar')
      .send({ title: 'Topic', eventDate: '2026-12-08' });
    expect(res.status).toBe(201);
    expect(service.createEvent).toHaveBeenCalledWith(
      'user-a',
      expect.objectContaining({ title: 'Topic' })
    );
  });

  it('POST / returns 400 when eventDate is missing', async () => {
    const res = await request(buildApp())
      .post('/api/home-standup-calendar')
      .send({ title: 'Topic' });
    expect(res.status).toBe(400);
    expect(service.createEvent).not.toHaveBeenCalled();
  });

  it('PATCH /:id updates owned event', async () => {
    service.getEventForUser.mockResolvedValue({ id: 'evt-1' });
    service.updateEvent.mockResolvedValue({ id: 'evt-1', title: 'Updated' });
    const res = await request(buildApp())
      .patch('/api/home-standup-calendar/evt-1')
      .send({ title: 'Updated' });
    expect(res.status).toBe(200);
    expect(res.body.title).toBe('Updated');
  });

  it('PATCH /:id returns 404 for another user event', async () => {
    service.getEventForUser.mockResolvedValue(null);
    const res = await request(buildApp())
      .patch('/api/home-standup-calendar/evt-other')
      .send({ title: 'Updated' });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Event not found' });
    expect(service.updateEvent).not.toHaveBeenCalled();
  });

  it('DELETE /:id returns 204 for owned event', async () => {
    service.getEventForUser.mockResolvedValue({ id: 'evt-1' });
    service.deleteEvent.mockResolvedValue(undefined);
    const res = await request(buildApp()).delete(
      '/api/home-standup-calendar/evt-1'
    );
    expect(res.status).toBe(204);
  });

  it('DELETE /:id returns 404 for another user event', async () => {
    service.getEventForUser.mockResolvedValue(null);
    const res = await request(buildApp()).delete(
      '/api/home-standup-calendar/evt-other'
    );
    expect(res.status).toBe(404);
    expect(service.deleteEvent).not.toHaveBeenCalled();
  });

  it('returns 401 when user id is anonymous', async () => {
    getUserId.mockReturnValue('anonymous');
    const res = await request(buildApp()).get('/api/home-standup-calendar');
    expect(res.status).toBe(401);
    expect(service.listEvents).not.toHaveBeenCalled();
  });
});
