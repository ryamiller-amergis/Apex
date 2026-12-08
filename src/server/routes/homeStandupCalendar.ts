import { Router } from 'express';
import { getUserId } from '../utils/requestUser';
import {
  createEvent,
  deleteEvent,
  getEventForUser,
  HomeStandupCalendarError,
  listEvents,
  updateEvent,
} from '../services/homeStandupCalendarService';
import type {
  CreateHomeStandupEventInput,
  UpdateHomeStandupEventInput,
} from '../../shared/types/homeStandupCalendar';

const router = Router();

function resolveOwnerUserId(
  req: Parameters<typeof getUserId>[0],
  res: { status: (code: number) => { json: (body: unknown) => void } }
): string | null {
  const userId = getUserId(req);
  if (!userId || userId === 'anonymous') {
    res.status(401).json({ error: 'Unauthorized' });
    return null;
  }
  return userId;
}

router.get('/', async (req, res, next) => {
  try {
    const userId = resolveOwnerUserId(req, res);
    if (!userId) return;
    const items = await listEvents(userId);
    res.json(items);
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const userId = resolveOwnerUserId(req, res);
    if (!userId) return;
    const body = req.body as CreateHomeStandupEventInput;
    if (!body?.eventDate) {
      return res.status(400).json({ error: 'eventDate is required' });
    }
    const created = await createEvent(userId, body);
    return res.status(201).json(created);
  } catch (err) {
    if (err instanceof HomeStandupCalendarError && err.code === 'VALIDATION') {
      return res.status(400).json({ error: err.message });
    }
    return next(err);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const userId = resolveOwnerUserId(req, res);
    if (!userId) return;
    const existing = await getEventForUser(req.params.id, userId);
    if (!existing) {
      return res.status(404).json({ error: 'Event not found' });
    }
    const body = req.body as UpdateHomeStandupEventInput;
    const updated = await updateEvent(userId, req.params.id, body);
    return res.json(updated);
  } catch (err) {
    if (err instanceof HomeStandupCalendarError && err.code === 'VALIDATION') {
      return res.status(400).json({ error: err.message });
    }
    return next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const userId = resolveOwnerUserId(req, res);
    if (!userId) return;
    const existing = await getEventForUser(req.params.id, userId);
    if (!existing) {
      return res.status(404).json({ error: 'Event not found' });
    }
    await deleteEvent(userId, req.params.id);
    return res.sendStatus(204);
  } catch (err) {
    return next(err);
  }
});

export default router;
