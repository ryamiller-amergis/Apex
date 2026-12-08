import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { homeStandupCalendarEvents } from '../db/schema';
import {
  HOME_STANDUP_EVENT_TITLE_MAX_LENGTH,
  type CreateHomeStandupEventInput,
  type HomeStandupEvent,
  type UpdateHomeStandupEventInput,
} from '../../shared/types/homeStandupCalendar';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const EVENT_TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

type Row = typeof homeStandupCalendarEvents.$inferSelect;

export class HomeStandupCalendarError extends Error {
  constructor(
    message: string,
    readonly code: 'VALIDATION' | 'NOT_FOUND' = 'VALIDATION'
  ) {
    super(message);
    this.name = 'HomeStandupCalendarError';
  }
}

function toDto(row: Row): HomeStandupEvent {
  return {
    id: row.id,
    title: row.title,
    eventDate: row.eventDate,
    eventTime: row.eventTime ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function parseCalendarDate(value: string, label = 'eventDate'): string {
  if (typeof value !== 'string' || !ISO_DATE.test(value.trim())) {
    throw new HomeStandupCalendarError(`${label} must be YYYY-MM-DD`);
  }
  const trimmed = value.trim();
  const parsed = new Date(`${trimmed}T12:00:00`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== trimmed
  ) {
    throw new HomeStandupCalendarError(`${label} is not a valid calendar date`);
  }
  return trimmed;
}

function parseOptionalTime(
  value: string | null | undefined,
  clear?: boolean
): string | null {
  if (clear && value === null) return null;
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !EVENT_TIME.test(value.trim())) {
    throw new HomeStandupCalendarError('eventTime must be HH:mm or HH:mm:ss');
  }
  return value.trim();
}

export function normalizeTitle(title: unknown): string {
  if (typeof title !== 'string') {
    throw new HomeStandupCalendarError('title is required');
  }
  const trimmed = title.trim();
  if (!trimmed) {
    throw new HomeStandupCalendarError('title is required');
  }
  if (trimmed.length > HOME_STANDUP_EVENT_TITLE_MAX_LENGTH) {
    throw new HomeStandupCalendarError(
      `title must be at most ${HOME_STANDUP_EVENT_TITLE_MAX_LENGTH} characters`
    );
  }
  return trimmed;
}

export async function listEvents(
  ownerUserId: string
): Promise<HomeStandupEvent[]> {
  const rows = await db
    .select()
    .from(homeStandupCalendarEvents)
    .where(eq(homeStandupCalendarEvents.ownerUserId, ownerUserId))
    .orderBy(
      asc(homeStandupCalendarEvents.eventDate),
      asc(homeStandupCalendarEvents.eventTime)
    );
  return rows.map(toDto);
}

export async function createEvent(
  ownerUserId: string,
  input: CreateHomeStandupEventInput
): Promise<HomeStandupEvent> {
  const title = normalizeTitle(input.title);
  const eventDate = parseCalendarDate(input.eventDate);
  const eventTime = parseOptionalTime(input.eventTime);
  const [row] = await db
    .insert(homeStandupCalendarEvents)
    .values({
      ownerUserId,
      title,
      eventDate,
      eventTime,
    })
    .returning();
  if (!row) throw new HomeStandupCalendarError('Failed to create event');
  return toDto(row);
}

export async function getEventForUser(
  id: string,
  ownerUserId: string
): Promise<HomeStandupEvent | null> {
  const [row] = await db
    .select()
    .from(homeStandupCalendarEvents)
    .where(
      and(
        eq(homeStandupCalendarEvents.id, id),
        eq(homeStandupCalendarEvents.ownerUserId, ownerUserId)
      )
    )
    .limit(1);
  return row ? toDto(row) : null;
}

export async function updateEvent(
  ownerUserId: string,
  id: string,
  input: UpdateHomeStandupEventInput
): Promise<HomeStandupEvent> {
  const patch: Partial<typeof homeStandupCalendarEvents.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  };
  if (input.title !== undefined) patch.title = normalizeTitle(input.title);
  if (input.eventDate !== undefined)
    patch.eventDate = parseCalendarDate(input.eventDate);
  if (input.eventTime !== undefined) {
    patch.eventTime = parseOptionalTime(input.eventTime, true);
  }
  if (Object.keys(patch).length === 1) {
    throw new HomeStandupCalendarError('No fields to update');
  }
  const [row] = await db
    .update(homeStandupCalendarEvents)
    .set(patch)
    .where(
      and(
        eq(homeStandupCalendarEvents.id, id),
        eq(homeStandupCalendarEvents.ownerUserId, ownerUserId)
      )
    )
    .returning();
  if (!row) throw new HomeStandupCalendarError('Event not found', 'NOT_FOUND');
  return toDto(row);
}

export async function deleteEvent(
  ownerUserId: string,
  id: string
): Promise<void> {
  const [row] = await db
    .delete(homeStandupCalendarEvents)
    .where(
      and(
        eq(homeStandupCalendarEvents.id, id),
        eq(homeStandupCalendarEvents.ownerUserId, ownerUserId)
      )
    )
    .returning({ id: homeStandupCalendarEvents.id });
  if (!row) throw new HomeStandupCalendarError('Event not found', 'NOT_FOUND');
}
