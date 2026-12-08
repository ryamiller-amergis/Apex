import { z } from 'zod';

const TITLE_MAX = 200;
const DESCRIPTION_MAX = 5000;

function isIsoDateTime(value: string): boolean {
  const ms = Date.parse(value);
  return Number.isFinite(ms);
}

export interface HomePersonalEvent {
  id: string;
  project: string;
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string;
  createdAt: string;
  updatedAt: string;
}

export const createHomePersonalEventSchema = z
  .object({
    project: z.string().trim().min(1, 'project is required'),
    title: z.string().trim().min(1, 'title is required').max(TITLE_MAX),
    description: z.string().trim().max(DESCRIPTION_MAX).optional().nullable(),
    startsAt: z.string().refine(isIsoDateTime, 'startsAt must be a valid ISO datetime'),
    endsAt: z.string().refine(isIsoDateTime, 'endsAt must be a valid ISO datetime'),
  })
  .refine((data) => new Date(data.endsAt).getTime() >= new Date(data.startsAt).getTime(), {
    message: 'endsAt must be on or after startsAt',
    path: ['endsAt'],
  });

export type CreateHomePersonalEventInput = z.infer<typeof createHomePersonalEventSchema>;

export const updateHomePersonalEventSchema = z
  .object({
    project: z.string().trim().min(1, 'project is required'),
    title: z.string().trim().min(1).max(TITLE_MAX).optional(),
    description: z.string().trim().max(DESCRIPTION_MAX).optional().nullable(),
    startsAt: z.string().refine(isIsoDateTime, 'startsAt must be a valid ISO datetime').optional(),
    endsAt: z.string().refine(isIsoDateTime, 'endsAt must be a valid ISO datetime').optional(),
  })
  .refine(
    (data) => {
      if (data.startsAt && data.endsAt) {
        return new Date(data.endsAt).getTime() >= new Date(data.startsAt).getTime();
      }
      return true;
    },
    { message: 'endsAt must be on or after startsAt', path: ['endsAt'] },
  );

export type UpdateHomePersonalEventInput = z.infer<typeof updateHomePersonalEventSchema>;

export const homePersonalEventListQuerySchema = z.object({
  project: z.string().trim().min(1),
  from: z.string().refine(isIsoDateTime).optional(),
  to: z.string().refine(isIsoDateTime).optional(),
});