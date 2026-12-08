import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateHomePersonalEventInput,
  HomePersonalEvent,
  UpdateHomePersonalEventInput,
} from '../../shared/types/homePersonalEvent';

function buildListUrl(project: string, from: string, to: string): string {
  const params = new URLSearchParams({
    project,
    from,
    to,
  });
  return `/api/home-personal-events?${params.toString()}`;
}

async function fetchHomePersonalEvents(
  project: string,
  from: string,
  to: string,
): Promise<HomePersonalEvent[]> {
  const response = await fetch(buildListUrl(project, from, to), { credentials: 'include' });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error ?? `Personal events request failed: ${response.status}`);
  }
  const json = await response.json() as { events: HomePersonalEvent[] };
  return json.events;
}

export function useHomePersonalEvents(
  project: string,
  range: { from: string; to: string },
) {
  const queryClient = useQueryClient();
  const queryKey = ['home-personal-events', project, range.from, range.to] as const;

  const listQuery = useQuery({
    queryKey,
    queryFn: () => fetchHomePersonalEvents(project, range.from, range.to),
    enabled: Boolean(project),
    retry: 1,
    staleTime: 30_000,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['home-personal-events', project] });
  };

  const createMutation = useMutation({
    mutationFn: async (input: Omit<CreateHomePersonalEventInput, 'project'>) => {
      const response = await fetch(`/api/home-personal-events?project=${encodeURIComponent(project)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, project }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? 'Failed to create event');
      }
      return response.json() as Promise<HomePersonalEvent>;
    },
    onSuccess: invalidate,
  });

  const updateMutation = useMutation({
    mutationFn: async ({
      id,
      patch,
    }: {
      id: string;
      patch: Omit<UpdateHomePersonalEventInput, 'project'>;
    }) => {
      const response = await fetch(
        `/api/home-personal-events/${encodeURIComponent(id)}?project=${encodeURIComponent(project)}`,
        {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...patch, project }),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? 'Failed to update event');
      }
      return response.json() as Promise<HomePersonalEvent>;
    },
    onSuccess: invalidate,
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const response = await fetch(
        `/api/home-personal-events/${encodeURIComponent(id)}?project=${encodeURIComponent(project)}`,
        { method: 'DELETE', credentials: 'include' },
      );
      if (!response.ok && response.status !== 204) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? 'Failed to delete event');
      }
    },
    onSuccess: invalidate,
  });

  return {
    ...listQuery,
    createEvent: createMutation.mutateAsync,
    updateEvent: updateMutation.mutateAsync,
    deleteEvent: deleteMutation.mutateAsync,
    isSaving:
      createMutation.isPending || updateMutation.isPending || deleteMutation.isPending,
  };
}