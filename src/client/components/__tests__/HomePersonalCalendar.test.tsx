import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HomePersonalEvent } from '../../../shared/types/homePersonalEvent';
import { HomePersonalCalendar } from '../HomePersonalCalendar';

jest.mock('react-big-calendar', () => ({
  dateFnsLocalizer: () => ({}),
  Calendar: ({
    events,
    onSelectEvent,
  }: {
    events: Array<{ id: string; title: string; resource: HomePersonalEvent }>;
    onSelectEvent?: (event: { resource: HomePersonalEvent }) => void;
  }) => (
    <div data-testid="mock-month-calendar">
      {events.map((event) => (
        <button
          key={event.id}
          type="button"
          onClick={() => onSelectEvent?.(event)}
        >
          {event.title}
        </button>
      ))}
    </div>
  ),
}));

const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockDelete = jest.fn();

let mockEvents: HomePersonalEvent[] = [];
let mockProjectFetch = 'proj-alpha';

jest.mock('../../hooks/useHomePersonalEvents', () => ({
  useHomePersonalEvents: (project: string) => ({
    data: mockEvents,
    isLoading: false,
    isSaving: false,
    createEvent: mockCreate,
    updateEvent: mockUpdate,
    deleteEvent: mockDelete,
    // surface project for assertions via closure
    project,
  }),
}));

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const sampleEvent: HomePersonalEvent = {
  id: 'evt-1',
  project: 'proj-alpha',
  title: 'Sprint planning',
  description: null,
  startsAt: '2026-12-08T14:00:00.000Z',
  endsAt: '2026-12-08T15:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

describe('HomePersonalCalendar', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockEvents = [sampleEvent];
    mockProjectFetch = 'proj-alpha';
    mockCreate.mockResolvedValue(sampleEvent);
    mockUpdate.mockResolvedValue({ ...sampleEvent, title: 'Updated title' });
    mockDelete.mockResolvedValue(undefined);
  });

  it('renders the month grid with event titles for the project', () => {
    render(<HomePersonalCalendar project={mockProjectFetch} />, { wrapper });

    expect(screen.getByTestId('home-personal-calendar')).toBeInTheDocument();
    expect(screen.getByText('Sprint planning')).toBeInTheDocument();
    expect(screen.getByText('Personal calendar')).toBeInTheDocument();
  });

  it('submits create with title and timestamps', async () => {
    const user = userEvent.setup();
    render(<HomePersonalCalendar project="proj-alpha" />, { wrapper });

    fireEvent.click(screen.getByTestId('home-personal-calendar-add'));
    await user.type(screen.getByTestId('home-personal-calendar-title'), 'New milestone');
    fireEvent.click(screen.getByTestId('home-personal-calendar-save'));

    await waitFor(() => {
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'New milestone',
          startsAt: expect.any(String),
          endsAt: expect.any(String),
        }),
      );
    });
  });

  it('refetches via hook when project changes', () => {
    const { rerender } = render(<HomePersonalCalendar project="proj-alpha" />, { wrapper });
    expect(screen.getByText('Sprint planning')).toBeInTheDocument();

    mockEvents = [{ ...sampleEvent, id: 'evt-2', title: 'Beta only', project: 'proj-beta' }];
    rerender(<HomePersonalCalendar project="proj-beta" />);

    expect(screen.getByText('Beta only')).toBeInTheDocument();
    expect(screen.queryByText('Sprint planning')).not.toBeInTheDocument();
  });

  it('calls PATCH and DELETE from the edit modal', async () => {
    const user = userEvent.setup();
    render(<HomePersonalCalendar project="proj-alpha" />, { wrapper });

    fireEvent.click(screen.getByText('Sprint planning'));
    const titleInput = screen.getByTestId('home-personal-calendar-title');
    await user.clear(titleInput);
    await user.type(titleInput, 'Updated title');
    fireEvent.click(screen.getByTestId('home-personal-calendar-save'));

    await waitFor(() => {
      expect(mockUpdate).toHaveBeenCalledWith({
        id: 'evt-1',
        patch: expect.objectContaining({ title: 'Updated title' }),
      });
    });

    fireEvent.click(screen.getByText('Sprint planning'));
    fireEvent.click(screen.getByTestId('home-personal-calendar-delete'));

    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith('evt-1');
    });
  });
});