import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  MyWorkItemChatRef,
  MyWorkItemChatThreadResponse,
} from '../../shared/types/devWorkbench';

function refKey(ref: MyWorkItemChatRef): string {
  return ref.kind === 'ado'
    ? `ado:${ref.workItemId}`
    : `apex-feature:${ref.prdId}:${ref.featureId}`;
}

/**
 * Opens or reuses the My Work chat thread for one row. Thread creation is
 * idempotent on the server, so the result is cached for the session.
 */
export function useMyWorkItemChatThread(
  project: string,
  ref: MyWorkItemChatRef,
  enabled: boolean,
) {
  return useQuery<MyWorkItemChatThreadResponse, Error>({
    queryKey: ['dev-workbench', 'work-item-chat-thread', project, refKey(ref)],
    queryFn: async () => {
      const res = await fetch('/api/dev-workbench/work-item-chat/thread', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project, ref }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
      }
      return res.json() as Promise<MyWorkItemChatThreadResponse>;
    },
    enabled,
    staleTime: Infinity,
    retry: false,
  });
}

/**
 * Permanently deletes the chat thread for one row, then drops the cached thread
 * so the next open creates a fresh chat. Uses the same delete route as other
 * chat threads, which removes the thread from memory, workspace, and database.
 */
export function useClearMyWorkItemChat(project: string, ref: MyWorkItemChatRef) {
  const queryClient = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: async (threadId) => {
      const res = await fetch(`/api/chat/threads/${threadId}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['dev-workbench', 'work-item-chat-thread', project, refKey(ref)],
      });
    },
  });
}
