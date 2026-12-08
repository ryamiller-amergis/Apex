import { Router, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import { requirePermission, requireProjectAccess, resolveRequestProject } from '../middleware/rbac';
import { getUserId } from '../utils/requestUser';
import {
  createHomePersonalEventSchema,
  updateHomePersonalEventSchema,
} from '../../shared/types/homePersonalEvent';
import {
  createHomePersonalEvent,
  deleteHomePersonalEvent,
  HomePersonalEventValidationError,
  listHomePersonalEvents,
  updateHomePersonalEvent,
} from '../services/homePersonalEventService';

const router = Router();

function badRequest(res: Response, message: string): void {
  res.status(400).json({ error: message });
}

function parseZodError(err: ZodError): string {
  const first = err.issues[0];
  return first?.message ?? 'Invalid request';
}

function resolveProject(req: Request, res: Response): string | null {
  const project = resolveRequestProject(req);
  if (!project || project === 'all') {
    badRequest(res, 'project is required');
    return null;
  }
  return project;
}

router.get(
  '/',
  requirePermission('home:view'),
  requireProjectAccess(resolveRequestProject),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveProject(req, res);
    if (!project) return;
    const from = typeof req.query.from === 'string' ? req.query.from : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to : undefined;
    try {
      const events = await listHomePersonalEvents(getUserId(req), project, { from, to });
      res.json({ events });
    } catch (err) {
      console.error('[home-personal-events] GET / error:', err);
      res.status(500).json({ error: 'Failed to list personal events' });
    }
  },
);

router.post(
  '/',
  requirePermission('home:view'),
  requireProjectAccess(resolveRequestProject),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const body = createHomePersonalEventSchema.parse(req.body);
      const project = resolveProject(req, res);
      if (!project) return;
      if (body.project !== project) {
        badRequest(res, 'project mismatch');
        return;
      }
      const created = await createHomePersonalEvent(getUserId(req), body);
      res.status(201).json(created);
    } catch (err) {
      if (err instanceof ZodError) {
        badRequest(res, parseZodError(err));
        return;
      }
      console.error('[home-personal-events] POST / error:', err);
      res.status(500).json({ error: 'Failed to create personal event' });
    }
  },
);

router.patch(
  '/:id',
  requirePermission('home:view'),
  requireProjectAccess(resolveRequestProject),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveProject(req, res);
    if (!project) return;
    const queryProject = (req.query.project as string | undefined)?.trim() ?? project;
    if (queryProject !== project) {
      badRequest(res, 'project mismatch');
      return;
    }
    try {
      const body = updateHomePersonalEventSchema.parse({
        ...req.body,
        project: queryProject,
      });
      const updated = await updateHomePersonalEvent(getUserId(req), req.params.id, project, body);
      if (!updated) {
        res.status(404).json({ error: 'Event not found' });
        return;
      }
      res.json(updated);
    } catch (err) {
      if (err instanceof ZodError) {
        badRequest(res, parseZodError(err));
        return;
      }
      if (err instanceof HomePersonalEventValidationError) {
        badRequest(res, err.message);
        return;
      }
      console.error('[home-personal-events] PATCH /:id error:', err);
      res.status(500).json({ error: 'Failed to update personal event' });
    }
  },
);

router.delete(
  '/:id',
  requirePermission('home:view'),
  requireProjectAccess(resolveRequestProject),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveProject(req, res);
    if (!project) return;
    const queryProject = (req.query.project as string | undefined)?.trim();
    if (!queryProject || queryProject !== project) {
      badRequest(res, 'project query parameter is required');
      return;
    }
    try {
      const removed = await deleteHomePersonalEvent(getUserId(req), req.params.id, project);
      if (!removed) {
        res.status(404).json({ error: 'Event not found' });
        return;
      }
      res.status(204).send();
    } catch (err) {
      console.error('[home-personal-events] DELETE /:id error:', err);
      res.status(500).json({ error: 'Failed to delete personal event' });
    }
  },
);

export default router;