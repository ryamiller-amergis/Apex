import React, { useCallback, useMemo, useState } from 'react';
import { Calendar, dateFnsLocalizer, type View } from 'react-big-calendar';
import { format, parse, startOfWeek, getDay, startOfMonth, endOfMonth, addMonths } from 'date-fns';
import enUSLocale from 'date-fns/locale/en-US';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import type { HomePersonalEvent } from '../../shared/types/homePersonalEvent';
import { useHomePersonalEvents } from '../hooks/useHomePersonalEvents';
import 'react-big-calendar/lib/css/react-big-calendar.css';
import styles from './HomePersonalCalendar.module.css';

const localizer = dateFnsLocalizer({
  format,
  parse,
  startOfWeek,
  getDay,
  locales: { 'en-US': enUSLocale },
});

const eventFormSchema = z
  .object({
    title: z.string().trim().min(1, 'Title is required'),
    description: z.string().optional(),
    startsAtLocal: z.string().min(1, 'Start is required'),
    endsAtLocal: z.string().min(1, 'End is required'),
  })
  .refine(
    (data) => new Date(data.endsAtLocal).getTime() >= new Date(data.startsAtLocal).getTime(),
    { message: 'End must be on or after start', path: ['endsAtLocal'] },
  );

type EventFormValues = z.infer<typeof eventFormSchema>;

interface CalendarEvent {
  id: string;
  title: string;
  start: Date;
  end: Date;
  resource: HomePersonalEvent;
}

interface HomePersonalCalendarProps {
  project: string;
}

function toDatetimeLocalValue(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function defaultRangeForDay(day: Date): { start: string; end: string } {
  const start = new Date(day);
  start.setHours(9, 0, 0, 0);
  const end = new Date(day);
  end.setHours(10, 0, 0, 0);
  return { start: toDatetimeLocalValue(start.toISOString()), end: toDatetimeLocalValue(end.toISOString()) };
}

export const HomePersonalCalendar: React.FC<HomePersonalCalendarProps> = ({ project }) => {
  const [currentDate, setCurrentDate] = useState(() => new Date());
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
  const [activeEvent, setActiveEvent] = useState<HomePersonalEvent | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const range = useMemo(
    () => ({
      from: startOfMonth(currentDate).toISOString(),
      to: endOfMonth(currentDate).toISOString(),
    }),
    [currentDate],
  );

  const {
    data: events = [],
    isLoading,
    isSaving,
    createEvent,
    updateEvent,
    deleteEvent,
  } = useHomePersonalEvents(project, range);

  const calendarEvents = useMemo<CalendarEvent[]>(
    () => events.map((event) => ({
      id: event.id,
      title: event.title,
      start: new Date(event.startsAt),
      end: new Date(event.endsAt),
      resource: event,
    })),
    [events],
  );

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<EventFormValues>({
    resolver: zodResolver(eventFormSchema),
    defaultValues: {
      title: '',
      description: '',
      startsAtLocal: '',
      endsAtLocal: '',
    },
  });

  const openCreate = useCallback((day?: Date) => {
    const defaults = defaultRangeForDay(day ?? currentDate);
    setActiveEvent(null);
    setFormError(null);
    reset({
      title: '',
      description: '',
      startsAtLocal: defaults.start,
      endsAtLocal: defaults.end,
    });
    setModalMode('create');
  }, [currentDate, reset]);

  const openEdit = useCallback((event: HomePersonalEvent) => {
    setActiveEvent(event);
    setFormError(null);
    reset({
      title: event.title,
      description: event.description ?? '',
      startsAtLocal: toDatetimeLocalValue(event.startsAt),
      endsAtLocal: toDatetimeLocalValue(event.endsAt),
    });
    setModalMode('edit');
  }, [reset]);

  const closeModal = () => {
    setModalMode(null);
    setActiveEvent(null);
    setFormError(null);
  };

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    const payload = {
      title: values.title,
      description: values.description?.trim() ? values.description.trim() : null,
      startsAt: new Date(values.startsAtLocal).toISOString(),
      endsAt: new Date(values.endsAtLocal).toISOString(),
    };
    try {
      if (modalMode === 'edit' && activeEvent) {
        await updateEvent({ id: activeEvent.id, patch: payload });
      } else {
        await createEvent(payload);
      }
      closeModal();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Save failed');
    }
  });

  const handleDelete = async () => {
    if (!activeEvent) return;
    setFormError(null);
    try {
      await deleteEvent(activeEvent.id);
      closeModal();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const monthLabel = format(currentDate, 'MMMM yyyy');

  if (isLoading) return null;

  return (
    <section className={styles.section} data-testid="home-personal-calendar">
      <div className={styles.headerRow}>
        <h2 className={styles.title}>Personal calendar</h2>
        <div className={styles.toolbar}>
          <button
            type="button"
            className={styles.navBtn}
            onClick={() => setCurrentDate((d) => addMonths(d, -1))}
            data-testid="home-personal-calendar-prev-month"
          >
            Previous
          </button>
          <span className={styles.monthLabel}>{monthLabel}</span>
          <button
            type="button"
            className={styles.navBtn}
            onClick={() => setCurrentDate((d) => addMonths(d, 1))}
            data-testid="home-personal-calendar-next-month"
          >
            Next
          </button>
          <button
            type="button"
            className={styles.addBtn}
            onClick={() => openCreate()}
            data-testid="home-personal-calendar-add"
          >
            Add event
          </button>
        </div>
      </div>

      <div className={styles.calendarWrap}>
        <Calendar
          localizer={localizer}
          events={calendarEvents}
          view="month"
          views={['month'] as View[]}
          date={currentDate}
          onNavigate={setCurrentDate}
          toolbar={false}
          selectable
          onSelectSlot={(slot) => openCreate(slot.start)}
          onSelectEvent={(calEvent) => openEdit(calEvent.resource)}
          style={{ height: 360 }}
        />
      </div>

      {events.length === 0 && (
        <p className={styles.emptyState} data-testid="home-personal-calendar-empty">
          No personal events this month. Add one to keep track on Agent Home.
        </p>
      )}

      {modalMode && (
        <div
          className={styles.modalBackdrop}
          role="presentation"
          onClick={closeModal}
          data-testid="home-personal-calendar-modal-backdrop"
        >
          <div
            className={styles.modal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="home-personal-event-modal-title"
            onClick={(e) => e.stopPropagation()}
            data-testid="home-personal-calendar-modal"
          >
            <h3 className={styles.modalTitle} id="home-personal-event-modal-title">
              {modalMode === 'edit' ? 'Edit event' : 'Add event'}
            </h3>
            <form
              onSubmit={(e) => { void onSubmit(e); }}
              data-testid="home-personal-calendar-form"
            >
              <div className={styles.field}>
                <label className={styles.label} htmlFor="home-personal-event-title-input">Title</label>
                <input
                  id="home-personal-event-title-input"
                  className={styles.input}
                  {...register('title')}
                  data-testid="home-personal-calendar-title"
                />
                {errors.title?.message && (
                  <span className={styles.errorText}>{errors.title.message}</span>
                )}
              </div>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="home-personal-event-start">Start</label>
                <input
                  id="home-personal-event-start"
                  type="datetime-local"
                  className={styles.input}
                  {...register('startsAtLocal')}
                  data-testid="home-personal-calendar-start"
                />
              </div>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="home-personal-event-end">End</label>
                <input
                  id="home-personal-event-end"
                  type="datetime-local"
                  className={styles.input}
                  {...register('endsAtLocal')}
                  data-testid="home-personal-calendar-end"
                />
                {errors.endsAtLocal?.message && (
                  <span className={styles.errorText}>{errors.endsAtLocal.message}</span>
                )}
              </div>
              <div className={styles.field}>
                <label className={styles.label} htmlFor="home-personal-event-description">Description</label>
                <textarea
                  id="home-personal-event-description"
                  className={styles.textarea}
                  {...register('description')}
                  data-testid="home-personal-calendar-description"
                />
              </div>
              {formError && <p className={styles.errorText}>{formError}</p>}
              <div className={styles.modalActions}>
                {modalMode === 'edit' && (
                  <button
                    type="button"
                    className={styles.dangerBtn}
                    onClick={() => { void handleDelete(); }}
                    disabled={isSaving}
                    data-testid="home-personal-calendar-delete"
                  >
                    Delete
                  </button>
                )}
                <button
                  type="button"
                  className={styles.navBtn}
                  onClick={closeModal}
                  data-testid="home-personal-calendar-cancel"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={styles.primaryBtn}
                  disabled={isSaving}
                  data-testid="home-personal-calendar-save"
                >
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};