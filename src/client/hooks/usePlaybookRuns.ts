/**
 * Data path for the Playbook status view.
 *
 * Polled rather than streamed, deliberately. The PRD reserves stream-as-invalidation-hint for the
 * Phase 4 canvas and warns against treating a stream event as sufficient on its own — a quiet
 * WebSocket leaves a step showing stale state with nothing to correct it, and in Phase 0 the thing
 * being demonstrated is precisely that the status is right.
 *
 * Polling stops once every step is terminal. A view left open on a finished run should not keep
 * asking, and "is anything still moving" is a question the data already answers.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PLAYBOOK_STEP_RUN_OPEN_STATUSES } from '../../shared/types/playbook';
import type {
  PlaybookRunDetail,
  PlaybookRunListResult,
  PlaybookRunStatus,
  PlaybookStepRunStatus,
  CancelPlaybookRunResponse,
  RetryPlaybookStepResponse,
  PlaybookGateDetail,
  PlaybookGateItemDecisionInput,
  PlaybookGateItemReviewRecord,
  PlaybookRunFilter,
  PlaybookStepActivity,
  StartRunResult,
} from '../../shared/types/playbook';

/** How often a live run is re-read. Frequent enough to watch, slow enough not to be a load test. */
const POLL_INTERVAL_MS = 5_000;

/**
 * A run is live while it is running or parked. Everything else is over.
 *
 * Expressed as the live set rather than the terminal set so that a status added later polls by
 * default only if it is genuinely one of these two — anything new reads as finished, and a view
 * that stops polling too early is recoverable by reloading, while one that never stops is not.
 */
const LIVE_RUN_STATUSES: ReadonlySet<PlaybookRunStatus> = new Set(['running', 'suspended']);

/**
 * Derived from the shared constant rather than re-listed here. `PLAYBOOK_STEP_RUN_OPEN_STATUSES` is
 * the same set the reconciliation sweep's partial index is built over, so the view and the sweep
 * cannot disagree about which steps are still waiting.
 */
const OPEN_STEP_STATUSES: ReadonlySet<PlaybookStepRunStatus> = new Set(
  PLAYBOOK_STEP_RUN_OPEN_STATUSES
);

export class PlaybookRunApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'PlaybookRunApiError';
  }
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: 'include', ...init });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new PlaybookRunApiError(
      (body as { error?: string }).error ?? `Request failed: ${response.status}`,
      response.status
    );
  }
  return response.json() as Promise<T>;
}

export function isRunLive(status: PlaybookRunStatus): boolean {
  return LIVE_RUN_STATUSES.has(status);
}

export function hasLiveStep(run: PlaybookRunDetail | undefined): boolean {
  if (!run) return false;
  // The run's own status is not enough: a run can read `running` while its steps are all done, in
  // the moment between the last step finishing and the run being closed out.
  return isRunLive(run.status) || run.steps.some((s) => OPEN_STEP_STATUSES.has(s.status));
}

/** Runs in a project, most recent first. Polls while any of them is still going. */
export function usePlaybookRuns(
  project: string | undefined,
  filter?: PlaybookRunFilter,
) {
  return useQuery<PlaybookRunListResult>({
    queryKey: ['playbook-runs', project, filter],
    queryFn: () =>
      apiFetch<PlaybookRunListResult>(
        `/api/playbooks/runs?project=${encodeURIComponent(project!)}${filter ? `&filter=${filter}` : ''}`
      ),
    enabled: !!project,
    staleTime: 0,
    refetchInterval: (result) =>
      result.state.data?.runs.some((run) => isRunLive(run.status)) ? POLL_INTERVAL_MS : false,
  });
}

export function usePlaybookGate(
  project: string | undefined,
  runId: string | null,
  stepRunId: string | null,
) {
  return useQuery<PlaybookGateDetail>({
    queryKey: ['playbook-gate', project, runId, stepRunId],
    queryFn: () => apiFetch(
      `/api/playbooks/runs/${encodeURIComponent(runId!)}/steps/${encodeURIComponent(stepRunId!)}`
        + `/gate?project=${encodeURIComponent(project!)}`,
    ),
    enabled: Boolean(project && runId && stepRunId),
    retry: false,
  });
}

export function useInteractiveAgentTurn(project: string, runId: string, stepRunId: string) {
  const queryClient = useQueryClient();
  return useMutation<unknown, PlaybookRunApiError, string>({
    mutationFn: (message) => apiFetch(
      `/api/playbooks/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepRunId)}/interactive-turn?project=${encodeURIComponent(project)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      },
    ),
    onSuccess: () => invalidateRunQueries(queryClient, project, runId),
  });
}

export function useInteractiveAgentDecision(project: string, runId: string, stepRunId: string) {
  const queryClient = useQueryClient();
  return useMutation<unknown, PlaybookRunApiError, { decision: 'approved' | 'rejected'; feedback?: string }>({
    mutationFn: ({ decision, feedback }) => apiFetch(
      `/api/playbooks/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepRunId)}/interactive-decision?project=${encodeURIComponent(project)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, ...(feedback !== undefined ? { feedback } : {}) }),
      },
    ),
    onSuccess: () => invalidateRunQueries(queryClient, project, runId),
  });
}

export function usePlaybookGateItems(
  project: string | undefined,
  runId: string | null,
  stepRunId: string | null,
  enabled = true,
) {
  return useQuery<{ reviewItems: PlaybookGateItemReviewRecord[] }>({
    queryKey: ['playbook-gate-items', project, runId, stepRunId],
    queryFn: () => apiFetch(
      `/api/playbooks/runs/${encodeURIComponent(runId!)}/steps/${encodeURIComponent(stepRunId!)}`
        + `/gate/items?project=${encodeURIComponent(project!)}`,
    ),
    enabled: Boolean(project && runId && stepRunId && enabled),
    retry: false,
  });
}

export function usePlaybookGateDecision(project: string, runId: string, stepRunId: string) {
  const queryClient = useQueryClient();
  return useMutation<unknown, PlaybookRunApiError, {
    decision: 'approved' | 'rejected';
    comment?: string;
    itemReviews?: PlaybookGateItemDecisionInput[];
  }>({
    mutationFn: (decision) => apiFetch(
      `/api/playbooks/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepRunId)}/decision`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project, ...decision }),
      },
    ),
    onSuccess: async () => {
      await Promise.all([
        invalidateRunQueries(queryClient, project, runId),
        queryClient.invalidateQueries({ queryKey: ['playbook-gate', project, runId, stepRunId] }),
        queryClient.invalidateQueries({ queryKey: ['playbook-gate-items', project, runId, stepRunId] }),
        queryClient.invalidateQueries({ queryKey: ['home-dashboard', project] }),
      ]);
    },
  });
}

/** One run with its steps. Polls while any step is non-terminal, then stops. */
export function usePlaybookRun(project: string | undefined, runId: string | null) {
  return useQuery<PlaybookRunDetail>({
    queryKey: ['playbook-run', project, runId],
    queryFn: () =>
      apiFetch<PlaybookRunDetail>(
        `/api/playbooks/runs/${encodeURIComponent(runId!)}?project=${encodeURIComponent(project!)}`
      ),
    enabled: !!project && !!runId,
    staleTime: 0,
    refetchInterval: (result) => (hasLiveStep(result.state.data) ? POLL_INTERVAL_MS : false),
  });
}

export function usePlaybookStepOutput(
  project: string | undefined,
  runId: string | null,
  stepRunId: string | null,
  enabled: boolean
) {
  return useQuery<Record<string, unknown>>({
    queryKey: ['playbook-step-output', project, runId, stepRunId],
    queryFn: () =>
      apiFetch<Record<string, unknown>>(
        `/api/playbooks/runs/${encodeURIComponent(runId!)}`
          + `/steps/${encodeURIComponent(stepRunId!)}`
          + `/output?project=${encodeURIComponent(project!)}&part=full`
      ),
    enabled: Boolean(project && runId && stepRunId && enabled),
    retry: false,
  });
}

/** A step's live log. Polls while the step is still working. */
export function usePlaybookStepActivity(
  project: string | undefined,
  runId: string | null,
  stepRunId: string | null,
  live: boolean,
) {
  return useQuery<PlaybookStepActivity>({
    queryKey: ['playbook-step-activity', project, runId, stepRunId],
    queryFn: () =>
      apiFetch<PlaybookStepActivity>(
        `/api/playbooks/runs/${encodeURIComponent(runId!)}`
          + `/steps/${encodeURIComponent(stepRunId!)}`
          + `/activity?project=${encodeURIComponent(project!)}`
      ),
    enabled: Boolean(project && runId && stepRunId),
    refetchInterval: live ? 3000 : false,
    retry: false,
  });
}

async function invalidateRunQueries(
  queryClient: ReturnType<typeof useQueryClient>,
  project: string,
  runId: string
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['playbook-runs', project] }),
    queryClient.invalidateQueries({ queryKey: ['playbook-run', project, runId] }),
  ]);
}

export interface StagedPlaybookIntakeFileResponse {
  path: string;
  label: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

export interface UploadPlaybookIntakeFilesResponse {
  uploadBatchId: string;
  files: StagedPlaybookIntakeFileResponse[];
}

/** Uploads solicitation or source files so a manual Playbook run can pass them as `${input.files}`. */
export function useUploadPlaybookIntakeFiles(project: string) {
  return useMutation<UploadPlaybookIntakeFilesResponse, PlaybookRunApiError, File[]>({
    mutationFn: async (files) => {
      const form = new FormData();
      for (const file of files) {
        form.append('files', file);
      }
      return apiFetch<UploadPlaybookIntakeFilesResponse>(
        `/api/playbooks/intake-files?project=${encodeURIComponent(project)}`,
        {
          method: 'POST',
          body: form,
        },
      );
    },
  });
}

/** Starts a run on the definition's current published version. */
export function useStartPlaybookRun(project: string, definitionId: string) {
  const queryClient = useQueryClient();
  return useMutation<
    StartRunResult,
    PlaybookRunApiError,
    { runInput?: Record<string, unknown> } | void
  >({
    mutationFn: (payload) =>
      apiFetch('/api/playbooks/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project,
          definitionId,
          ...(payload && payload.runInput ? { runInput: payload.runInput } : {}),
        }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['playbook-runs', project] }),
  });
}

export function useCancelPlaybookRun(project: string, runId: string) {
  const queryClient = useQueryClient();
  return useMutation<
    CancelPlaybookRunResponse,
    PlaybookRunApiError,
    { reason?: string }
  >({
    mutationFn: ({ reason }) =>
      apiFetch(`/api/playbooks/runs/${encodeURIComponent(runId)}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project, ...(reason ? { reason } : {}) }),
      }),
    onSuccess: () => invalidateRunQueries(queryClient, project, runId),
    onError: (error) => {
      if (error.status === 403) void invalidateRunQueries(queryClient, project, runId);
    },
  });
}

export function useRetryPlaybookStep(project: string, runId: string) {
  const queryClient = useQueryClient();
  return useMutation<
    RetryPlaybookStepResponse,
    PlaybookRunApiError,
    { stepRunId: string }
  >({
    mutationFn: ({ stepRunId }) =>
      apiFetch(
        `/api/playbooks/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepRunId)}/retry`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ project }),
        }
      ),
    onSuccess: () => invalidateRunQueries(queryClient, project, runId),
    onError: (error) => {
      if (error.status === 403) void invalidateRunQueries(queryClient, project, runId);
    },
  });
}
