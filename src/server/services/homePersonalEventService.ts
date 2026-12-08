import { and, asc, eq, gte, lte } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { homePersonalEvents } from '../db/schema';
import type {
  CreateHomePersonalEventInput,
  HomePersonalEvent,
  UpdateHomePersonalEventInput,
} from '../../shared/types/homePersonalEvent';

type HomePersonalEventRow = typeof homePersonalEvents.$inferSelect;

function toDto(row: HomePersonalEventRow): HomePersonalEvent {
  return {
    id: row.id,
    project: row.project,
    title: row.title,
    description: row.description,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function ownedBy(userId: string, project: string) {
  return and(eq(homePersonalEvents.userId, userId), eq(homePersonalEvents.project, project));
}

export async function listHomePersonalEvents(
  userId: string,
  project: string,
  range?: { from?: string; to?: string },
): Promise<HomePersonalEvent[]> {
  const filters = [ownedBy(userId, project)];
  if (range?.from && range?.to) {
    filters.push(lte(homePersonalEvents.startsAt, range.to));
    filters.push(gte(homePersonalEvents.endsAt, range.from));
  }
  const rows = await db
    .select()
    .from(homePersonalEvents)
    .where(and(...filters))
    .orderBy(asc(homePersonalEvents.startsAt));
  return rows.map(toDto);
}

export async function createHomePersonalEvent(
  userId: string,
  input: CreateHomePersonalEventInput,
): Promise<HomePersonalEvent> {
  const now = new Date().toISOString();
  const [row] = await db
    .insert(homePersonalEvents)
    .values({
      userId,
      project: input.project.trim(),
      title: input.title.trim(),
      description: input.description?.trim() ? input.description.trim() : null,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return toDto(row);
}

export async function updateHomePersonalEvent(
  userId: string,
  id: string,
  project: string,
  input: UpdateHomePersonalEventInput,
): Promise<HomePersonalEvent | null> {
  const existing = await db
    .select()
    .from(homePersonalEvents)
    .where(and(eq(homePersonalEvents.id, id), ownedBy(userId, project)))
    .limit(1);
  if (!existing[0]) return null;

  const nextStarts = input.startsAt ?? existing[0].startsAt;
  const nextEnds = input.endsAt ?? existing[0].endsAt;
  if (new Date(nextEnds).getTime() < new Date(nextStarts).getTime()) {
    throw new HomePersonalEventValidationError('endsAt must be on or after startsAt');
  }

  const patch: Partial<typeof homePersonalEvents.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  };
  if (input.title !== undefined) patch.title = input.title.trim();
  if (input.description !== undefined) {
    patch.description = input.description?.trim() ? input.description.trim() : null;
  }
  if (input.startsAt !== undefined) patch.startsAt = input.startsAt;
  if (input.endsAt !== undefined) patch.endsAt = input.endsAt;

  const [row] = await db
    .update(homePersonalEvents)
    .set(patch)
    .where(and(eq(homePersonalEvents.id, id), ownedBy(userId, project)))
    .returning();
  return row ? toDto(row) : null;
}

export async function deleteHomePersonalEvent(
  userId: string,
  id: string,
  project: string,
): Promise<boolean> {
  const deleted = await db
    .delete(homePersonalEvents)
    .where(and(eq(homePersonalEvents.id, id), ownedBy(userId, project)))
    .returning({ id: homePersonalEvents.id });
  return deleted.length > 0;
}

export class HomePersonalEventValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HomePersonalEventValidationError';
  }
}