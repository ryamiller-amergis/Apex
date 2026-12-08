import { type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HomeStandupCalendarWidget } from '../HomeStandupCalendarWidget';

const mockHook = {
  events: [] as Array<{
    id: string;
    title: string;
    eventDate: string;
    eventTime: string | null;
    createdAt: string;
    updatedAt: string;
  }>,
  isLoading: false,
  isError: false,
  error: null as Error | null,
  refetch: jest.fn(),
  createEvent: jest.fn(),
  isCreating: false,
  createError: null as Error | null,
  updateEvent: jest.fn(),
  isUpdating: false,
  deleteEvent: jest.fn(),
  isDeleting: false,
};

jest.mock('../../hooks/useHomeStandupCalendar', () => ({
  useHomeStandupCalendar: () => mockHook,
}));

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    {children}
  </QueryClientProvider>
);

describe('HomeStandupCalendarWidget', () => {
  beforeEach(() => {
    mockHook.events = [];
    mockHook.isLoading = false;
    mockHook.isError = false;
    mockHook.error = null;
    mockHook.createError = null;
    mockHook.createEvent.mockReset().mockResolvedValue(undefined);
    mockHook.updateEvent.mockReset().mockResolvedValue(undefined);
    mockHook.deleteEvent.mockReset().mockResolvedValue(undefined);
  });

  it('shows empty state when there are no events', () => {
    render(<HomeStandupCalendarWidget />, { wrapper });
    expect(
      screen.getByTestId('home-standup-calendar-empty')
    ).toBeInTheDocument();
  });

  it('creates an event and shows it in the list', async () => {
    render(<HomeStandupCalendarWidget />, { wrapper });
    fireEvent.change(screen.getByTestId('home-standup-calendar-title'), {
      target: { value: 'Standup topic' },
    });
    fireEvent.change(screen.getByTestId('home-standup-calendar-date'), {
      target: { value: '2026-12-10' },
    });
    fireEvent.click(screen.getByTestId('home-standup-calendar-submit'));

    await waitFor(() => {
      expect(mockHook.createEvent).toHaveBeenCalledWith({
        title: 'Standup topic',
        eventDate: '2026-12-10',
        eventTime: null,
      });
    });
  });

  it('lists an event for the visible month', () => {
    mockHook.events = [
      {
        id: 'evt-1',
        title: 'Standup topic',
        eventDate: '2026-12-10',
        eventTime: null,
        createdAt: '2026-12-10T00:00:00.000Z',
        updatedAt: '2026-12-10T00:00:00.000Z',
      },
    ];
    render(<HomeStandupCalendarWidget />, { wrapper });
    expect(screen.getByText('Standup topic')).toBeInTheDocument();
    expect(
      screen.queryByTestId('home-standup-calendar-empty')
    ).not.toBeInTheDocument();
  });

  it('updates an event from edit mode', async () => {
    mockHook.events = [
      {
        id: 'evt-1',
        title: 'Old title',
        eventDate: '2026-12-10',
        eventTime: null,
        createdAt: '2026-12-10T00:00:00.000Z',
        updatedAt: '2026-12-10T00:00:00.000Z',
      },
    ];
    render(<HomeStandupCalendarWidget />, { wrapper });
    fireEvent.click(screen.getByTestId('home-standup-calendar-edit-evt-1'));
    fireEvent.change(screen.getByTestId('home-standup-calendar-title'), {
      target: { value: 'New title' },
    });
    fireEvent.click(screen.getByTestId('home-standup-calendar-submit'));

    await waitFor(() => {
      expect(mockHook.updateEvent).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'evt-1', title: 'New title' })
      );
    });
  });

  it('deletes an event', async () => {
    mockHook.events = [
      {
        id: 'evt-1',
        title: 'Remove me',
        eventDate: '2026-12-10',
        eventTime: null,
        createdAt: '2026-12-10T00:00:00.000Z',
        updatedAt: '2026-12-10T00:00:00.000Z',
      },
    ];
    render(<HomeStandupCalendarWidget />, { wrapper });
    fireEvent.click(screen.getByTestId('home-standup-calendar-delete-evt-1'));
    await waitFor(() => {
      expect(mockHook.deleteEvent).toHaveBeenCalledWith('evt-1');
    });
  });

  it('shows error banner when the list query fails', () => {
    mockHook.isError = true;
    mockHook.error = new Error('Network failed');
    render(<HomeStandupCalendarWidget />, { wrapper });
    expect(screen.getByTestId('home-standup-calendar-error')).toHaveTextContent(
      'Network failed'
    );
  });
});
