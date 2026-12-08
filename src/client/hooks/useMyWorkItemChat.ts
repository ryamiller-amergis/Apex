import { useQuery } from '@tanstack/react-query';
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
