import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateHomeStandupEventInput,
  HomeStandupEvent,
  UpdateHomeStandupEventInput,
} from '../../shared/types/homeStandupCalendar';

const QUERY_KEY = ['home-standup-calendar'] as const;

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'include', ...init });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      (body as { error?: string }).error ?? `Request failed: ${res.status}`
    );
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

export function useHomeStandupCalendar() {
  const queryClient = useQueryClient();

  const listQuery = useQuery<HomeStandupEvent[]>({
    queryKey: QUERY_KEY,
    queryFn: () => apiFetch('/api/home-standup-calendar'),
    staleTime: 30_000,
  });

  const createMutation = useMutation<
    HomeStandupEvent,
    Error,
    CreateHomeStandupEventInput
  >({
    mutationFn: (body) =>
      apiFetch('/api/home-standup-calendar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });

  const updateMutation = useMutation<
    HomeStandupEvent,
    Error,
    { id: string } & UpdateHomeStandupEventInput
  >({
    mutationFn: ({ id, ...body }) =>
      apiFetch(`/api/home-standup-calendar/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });

  const deleteMutation = useMutation<void, Error, string>({
    mutationFn: (id) =>
      apiFetch(`/api/home-standup-calendar/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });

  return {
    events: listQuery.data ?? [],
    isLoading: listQuery.isLoading,
    isError: listQuery.isError,
    error: listQuery.error,
    refetch: listQuery.refetch,
    createEvent: createMutation.mutateAsync,
    isCreating: createMutation.isPending,
    createError: createMutation.error,
    updateEvent: updateMutation.mutateAsync,
    isUpdating: updateMutation.isPending,
    deleteEvent: deleteMutation.mutateAsync,
    isDeleting: deleteMutation.isPending,
  };
}
