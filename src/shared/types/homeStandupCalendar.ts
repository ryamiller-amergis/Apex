export const HOME_STANDUP_EVENT_TITLE_MAX_LENGTH = 500;

/** Calendar day the user picked (YYYY-MM-DD), not shifted to UTC. */
export interface HomeStandupEvent {
  id: string;
  title: string;
  eventDate: string;
  /** Wall-clock time (HH:mm or HH:mm:ss) when set; null means all-day. */
  eventTime: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateHomeStandupEventInput {
  title: string;
  eventDate: string;
  eventTime?: string | null;
}

export interface UpdateHomeStandupEventInput {
  title?: string;
  eventDate?: string;
  eventTime?: string | null;
}
