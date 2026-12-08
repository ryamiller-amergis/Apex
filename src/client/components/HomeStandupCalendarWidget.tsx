import React, { useMemo, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  addMonths,
  format,
  isSameMonth,
  parseISO,
  startOfMonth,
} from 'date-fns';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { HOME_STANDUP_EVENT_TITLE_MAX_LENGTH } from '../../shared/types/homeStandupCalendar';
import { useHomeStandupCalendar } from '../hooks/useHomeStandupCalendar';
import styles from './HomeStandupCalendarWidget.module.css';

const eventFormSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Title is required')
    .max(HOME_STANDUP_EVENT_TITLE_MAX_LENGTH, 'Title is too long'),
  eventDate: z.string().min(1, 'Date is required'),
  eventTime: z.string().optional(),
});

type EventFormValues = z.infer<typeof eventFormSchema>;

function formatEventWhen(eventDate: string, eventTime: string | null): string {
  const day = format(parseISO(eventDate), 'MMM d, yyyy');
  if (!eventTime) return `${day} · All day`;
  const shortTime = eventTime.length >= 5 ? eventTime.slice(0, 5) : eventTime;
  return `${day} · ${shortTime}`;
}

export const HomeStandupCalendarWidget: React.FC = () => {
  const {
    events,
    isLoading,
    isError,
    error,
    createEvent,
    isCreating,
    createError,
    updateEvent,
    isUpdating,
    deleteEvent,
    isDeleting,
  } = useHomeStandupCalendar();

  const [visibleMonth, setVisibleMonth] = useState(() =>
    startOfMonth(new Date())
  );
  const [editingId, setEditingId] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    formState: { errors },
  } = useForm<EventFormValues>({
    resolver: zodResolver(eventFormSchema),
    defaultValues: {
      title: '',
      eventDate: format(new Date(), 'yyyy-MM-dd'),
      eventTime: '',
    },
  });

  const monthEvents = useMemo(
    () =>
      events
        .filter((evt) => isSameMonth(parseISO(evt.eventDate), visibleMonth))
        .sort((a, b) => {
          const byDate = a.eventDate.localeCompare(b.eventDate);
          if (byDate !== 0) return byDate;
          return (a.eventTime ?? '').localeCompare(b.eventTime ?? '');
        }),
    [events, visibleMonth]
  );

  const onSubmit = handleSubmit(async (values) => {
    const payload = {
      title: values.title.trim(),
      eventDate: values.eventDate,
      eventTime: values.eventTime?.trim() ? values.eventTime.trim() : null,
    };
    if (editingId) {
      await updateEvent({ id: editingId, ...payload });
      setEditingId(null);
    } else {
      await createEvent(payload);
    }
    reset({
      title: '',
      eventDate: format(new Date(), 'yyyy-MM-dd'),
      eventTime: '',
    });
  });

  const startEdit = (id: string) => {
    const evt = events.find((e) => e.id === id);
    if (!evt) return;
    setEditingId(id);
    setValue('title', evt.title);
    setValue('eventDate', evt.eventDate);
    setValue('eventTime', evt.eventTime ?? '');
  };

  const cancelEdit = () => {
    setEditingId(null);
    reset({
      title: '',
      eventDate: format(new Date(), 'yyyy-MM-dd'),
      eventTime: '',
    });
  };

  const busy = isCreating || isUpdating || isDeleting;

  return (
    <section
      className={styles.widget}
      aria-label="Standup planning calendar"
      data-testid="home-standup-calendar"
    >
      <div className={styles.header}>
        <h2 className={styles.title}>Standup calendar</h2>
        <div className={styles.monthNav}>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label="Previous month"
            data-testid="home-standup-calendar-prev-month"
            onClick={() => setVisibleMonth((m) => addMonths(m, -1))}
          >
            ‹
          </button>
          <span className={styles.monthLabel}>
            {format(visibleMonth, 'MMMM yyyy')}
          </span>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label="Next month"
            data-testid="home-standup-calendar-next-month"
            onClick={() => setVisibleMonth((m) => addMonths(m, 1))}
          >
            ›
          </button>
        </div>
      </div>

      {isError && (
        <div
          className={styles.errorBanner}
          data-testid="home-standup-calendar-error"
        >
          {error?.message ?? 'Could not load events'}
        </div>
      )}

      {!isLoading && !isError && monthEvents.length === 0 && (
        <p
          className={styles.emptyState}
          data-testid="home-standup-calendar-empty"
        >
          No standup topics yet. Add something you plan to mention below.
        </p>
      )}

      {monthEvents.length > 0 && (
        <ul
          className={styles.eventList}
          data-testid="home-standup-calendar-list"
        >
          {monthEvents.map((evt) => (
            <li key={evt.id} className={styles.eventRow}>
              <div className={styles.eventMeta}>
                <div className={styles.eventDate}>
                  {formatEventWhen(evt.eventDate, evt.eventTime)}
                </div>
                <p className={styles.eventTitle}>{evt.title}</p>
              </div>
              <div className={styles.eventActions}>
                <button
                  type="button"
                  className={styles.ghostBtn}
                  data-testid={`home-standup-calendar-edit-${evt.id}`}
                  disabled={busy}
                  onClick={() => startEdit(evt.id)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className={`${styles.ghostBtn} ${styles.ghostBtnDanger}`}
                  data-testid={`home-standup-calendar-delete-${evt.id}`}
                  disabled={busy}
                  onClick={() => {
                    void deleteEvent(evt.id);
                  }}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <form
        className={styles.form}
        onSubmit={(e) => {
          void onSubmit(e);
        }}
        data-testid="home-standup-calendar-form"
      >
        <label className={`${styles.label} ${styles.formTitle}`}>
          Title
          <input
            className={styles.input}
            type="text"
            data-testid="home-standup-calendar-title"
            {...register('title')}
          />
        </label>
        <label className={styles.label}>
          Date
          <input
            className={styles.input}
            type="date"
            data-testid="home-standup-calendar-date"
            {...register('eventDate')}
          />
        </label>
        <label className={styles.label}>
          Time (optional)
          <input
            className={styles.input}
            type="time"
            data-testid="home-standup-calendar-time"
            {...register('eventTime')}
          />
        </label>
        {(errors.title || errors.eventDate) && (
          <p className={styles.fieldError}>
            {errors.title?.message ?? errors.eventDate?.message}
          </p>
        )}
        {createError && (
          <p className={styles.fieldError}>{createError.message}</p>
        )}
        <button
          type="submit"
          className={styles.submitBtn}
          disabled={busy}
          data-testid="home-standup-calendar-submit"
        >
          {editingId ? 'Save changes' : 'Add event'}
        </button>
        {editingId && (
          <button
            type="button"
            className={styles.ghostBtn}
            onClick={cancelEdit}
            data-testid="home-standup-calendar-cancel-edit"
          >
            Cancel edit
          </button>
        )}
      </form>
    </section>
  );
};
